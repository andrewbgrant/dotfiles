import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, SettingsManager, type Theme } from "@earendil-works/pi-coding-agent";
import { type Color, okhslColor, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const mapColumns = 16;
const mapRows = 16;
const charactersPerToken = 4;
const tokensPerImage = 1200;
const compactLimitEntry = "autocompact-limit";

type Chunk = { title: string; text: string; tokens: number };

type Category = {
	label: string;
	/** Set when the category is listed; tool-output children have none and draw muted. */
	color?: Color;
	chunks: Chunk[];
	tokens: number;
	/** Tool output is listed again per tool, below its category. */
	child?: boolean;
};

function estimate(text: string): number {
	return Math.ceil(text.length / charactersPerToken);
}

function formatTokens(tokens: number): string {
	if (tokens < 1000) return String(Math.round(tokens));
	if (tokens < 1_000_000) return `${+(tokens / 1000).toFixed(1)}k`;
	return `${+(tokens / 1_000_000).toFixed(1)}M`;
}

function formatPercent(tokens: number, contextWindow: number): string {
	const percent = (tokens / contextWindow) * 100;
	return percent < 0.05 ? "0%" : `${+percent.toFixed(1)}%`;
}

/**
 * /context: what fills the context window, by category, with each category's text a keypress away.
 * Counts are estimates (characters / 4), measured from the system prompt, the active tool
 * definitions and the messages the next request will carry.
 */
export default function contextExtension(pi: ExtensionAPI): void {
	// Between runs Pi reports its base prompt, without sections extensions add for each run
	// (such as memory), so keep the prompt the last turn actually sent.
	let lastSentSystemPrompt: string | undefined;
	pi.on("session_start", (_event, ctx) => {
		lastSentSystemPrompt = undefined;
		for (const entry of ctx.sessionManager.getEntries()) {
			if (entry.type === "custom" && entry.customType === compactLimitEntry) sessionCompactLimit = (entry.data as { tokens?: number }).tokens;
		}
	});

	// Pi has no per-session compaction setting, so this patches the method it asks before compacting.
	// It is undone at shutdown. A model whose window is within the limit keeps its own setting.
	let sessionCompactLimit: number | undefined;
	const settingsPrototype = SettingsManager.prototype;
	const savedReserveTokens = settingsPrototype.getCompactionReserveTokens;
	settingsPrototype.getCompactionReserveTokens = function (model) {
		const contextWindow = (model as ExtensionContext["model"])?.contextWindow ?? 0;
		if (sessionCompactLimit !== undefined && sessionCompactLimit < contextWindow) return contextWindow - sessionCompactLimit;
		return savedReserveTokens.call(this, model);
	};
	pi.on("session_shutdown", () => {
		settingsPrototype.getCompactionReserveTokens = savedReserveTokens;
	});

	function getReserveTokens(ctx: ExtensionContext): number {
		return SettingsManager.inMemory(pi.getSettings()).getCompactionReserveTokens(ctx.model);
	}

	pi.registerCommand("autocompact", {
		description: "Set when auto-compaction starts: /autocompact 400k (this session), 400k global, or reset",
		handler: async (args, ctx) => {
			const contextWindow = ctx.model?.contextWindow ?? 0;
			const [amount = "", scope, ...extra] = args.trim().toLowerCase().split(/\s+/);
			const showLimit = () =>
				ctx.ui.notify(`Auto-compact starts at ${formatTokens(contextWindow - getReserveTokens(ctx))} of ${formatTokens(contextWindow)} tokens (${sessionCompactLimit === undefined ? "global setting" : "this session"}).`, "info");
			if (!amount) return showLimit();
			if (amount === "reset" && !scope) {
				sessionCompactLimit = undefined;
				pi.appendEntry(compactLimitEntry, {});
				return showLimit();
			}
			const match = amount.match(/^(\d+(?:\.\d+)?)([km]?)$/);
			const tokens = match ? Math.round(Number(match[1]) * (match[2] === "m" ? 1_000_000 : match[2] === "k" ? 1000 : 1)) : 0;
			if (!match || extra.length || (scope && scope !== "global")) {
				ctx.ui.notify("Usage: /autocompact 400k, /autocompact 400k global, or /autocompact reset", "error");
				return;
			}
			// Compaction keeps the last 20k tokens, so a lower limit (or 400 typed for 400k) would compact after every reply.
			if (tokens < 50_000 || tokens >= contextWindow) {
				ctx.ui.notify(`Choose a limit from 50k to under ${formatTokens(contextWindow)} tokens.`, "error");
				return;
			}
			if (!scope) {
				sessionCompactLimit = tokens;
				pi.appendEntry(compactLimitEntry, { tokens });
				return showLimit();
			}

			// Pi stores the space to leave free, so each model's value depends on its window.
			const path = join(getAgentDir(), "settings.json");
			const settings = JSON.parse(readFileSync(path, "utf8"));
			const overrides = ((settings.compaction ??= {}).modelOverrides ??= {});
			for (const key of new Set([...Object.keys(overrides), `${ctx.model?.provider}/${ctx.model?.id}`])) {
				const slash = key.indexOf("/");
				const window = ctx.modelRegistry.find(key.slice(0, slash), key.slice(slash + 1))?.contextWindow ?? 0;
				if (window > tokens) overrides[key] = { ...overrides[key], reserveTokens: window - tokens };
			}
			writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
			if (sessionCompactLimit !== undefined) pi.appendEntry(compactLimitEntry, {});
			ctx.ui.notify(`Auto-compact now starts at ${formatTokens(tokens)} tokens in every session. Other open sessions need /reload.`, "info");
			await ctx.reload();
		},
	});
	pi.on("turn_start", (_event, ctx) => {
		lastSentSystemPrompt = ctx.getSystemPrompt();
	});

	function measure(ctx: ExtensionContext): Category[] {
		const categories = new Map<string, Category>();
		function add(label: string, title: string, text: string, tokens = estimate(text)): void {
			const category = categories.get(label) ?? { label, chunks: [], tokens: 0 };
			category.chunks.push({ title, text, tokens });
			category.tokens += tokens;
			categories.set(label, category);
		}

		// Pi wraps each prompt section in <name> tags; the rest is its own preamble, tools and rules.
		const systemPrompt = lastSentSystemPrompt ?? ctx.getSystemPrompt();
		const taggedSections = [...systemPrompt.matchAll(/^<([a-z_]+)>\n[\s\S]*?\n<\/\1>$/gm)];
		let untagged = systemPrompt;
		for (const [section, tag] of taggedSections) {
			untagged = untagged.replace(section, "");
			if (tag === "project_context") add("Instruction Files", tag, section);
			else if (tag === "memory") add("Memory", tag, section);
			else if (tag === "skills") add("Skills", tag, section);
			else add("System Prompt", tag, section);
		}
		add("System Prompt", "preamble", untagged.trim());

		const activeTools = new Set(pi.getActiveTools());
		for (const tool of pi.getAllTools()) {
			if (!activeTools.has(tool.name)) continue;
			const definition = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }, null, 2);
			const builtIn = tool.sourceInfo.source === "builtin";
			add(builtIn ? "Built-in Tools" : "Custom Tools", `${tool.name} · ${tool.sourceInfo.source}`, definition);
		}

		const toolOutputByName = new Map<string, Chunk[]>();
		for (const entry of ctx.sessionManager.buildContextEntries()) {
			if (entry.type === "compaction" || entry.type === "branch_summary") {
				add("Compacted Data", entry.type === "compaction" ? "compaction summary" : "branch summary", entry.summary);
			} else if (entry.type === "custom_message") {
				const text = typeof entry.content === "string" ? entry.content : entry.content.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n");
				add("Extensions", entry.customType, text);
			} else if (entry.type === "message") {
				const message = entry.message;
				if (message.role === "assistant") {
					for (const part of message.content) {
						if (part.type === "text") add("Assistant Messages", "assistant", part.text);
						else if (part.type === "thinking") add("Assistant Thinking", "thinking", part.thinking);
						else if (part.type === "toolCall") add("Tool Calls", part.name, JSON.stringify(part.arguments, null, 2));
					}
				} else if (message.role === "user" || message.role === "toolResult" || message.role === "custom") {
					const parts = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
					const text = parts.map((part) => (part.type === "text" ? part.text : "[image]")).join("\n");
					const tokens = estimate(text) + parts.filter((part) => part.type === "image").length * tokensPerImage;
					if (message.role === "user") add("User Messages", "user", text, tokens);
					else if (message.role === "custom") add("Extensions", message.customType, text, tokens);
					else {
						add("Tool Output", message.toolName, text, tokens);
						const chunks = toolOutputByName.get(message.toolName) ?? [];
						chunks.push({ title: message.toolName, text, tokens });
						toolOutputByName.set(message.toolName, chunks);
					}
				} else if (message.role === "bashExecution" && !message.excludeFromContext) {
					add("User Messages", `!${message.command}`, `${message.command}\n${message.output}`);
				}
			}
		}

		const order = ["System Prompt", "Instruction Files", "Memory", "Skills", "Built-in Tools", "Custom Tools", "User Messages", "Assistant Messages", "Assistant Thinking", "Tool Calls", "Tool Output", "Extensions", "Compacted Data"];
		// Each category gets its own hue, spread around the color wheel. Stepping five places at a
		// time puts neighbors, which also sit side by side on the map, far apart in hue.
		const lightness = ctx.ui.theme.appearance === "light" ? 0.5 : 0.72;
		const listed: Category[] = [];
		for (const [index, label] of order.entries()) {
			const category = categories.get(label);
			if (!category || category.tokens === 0) continue;
			category.color = okhslColor(((index * 5) % order.length) * (360 / order.length), 0.8, lightness);
			listed.push(category);
			if (label !== "Tool Output") continue;
			for (const [toolName, chunks] of [...toolOutputByName].sort(([, a], [, b]) => b.reduce((sum, chunk) => sum + chunk.tokens, 0) - a.reduce((sum, chunk) => sum + chunk.tokens, 0))) {
				listed.push({ label: toolName, chunks, tokens: chunks.reduce((sum, chunk) => sum + chunk.tokens, 0), child: true });
			}
		}
		return listed;
	}

	pi.registerCommand("context", {
		description: "Show what fills the context window, and the text of each part",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/context needs the interactive TUI.", "error");
				return;
			}
			const categories = measure(ctx);
			const mapped = categories.filter((category) => !category.child);
			const estimatedTotal = mapped.reduce((sum, category) => sum + category.tokens, 0);
			const usage = ctx.getContextUsage();
			const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 200_000;
			// Pi reports no count (or 0) until the first reply of a session; the estimate stands in, marked with ~.
			const providerTokens = usage?.tokens || undefined;
			const usedTokens = providerTokens ?? estimatedTotal;
			const reserveTokens = getReserveTokens(ctx);
			// Zoom fits the map to what's used, with some headroom, rounded up to two significant digits.
			const withHeadroom = estimatedTotal * 1.15;
			const magnitude = 10 ** Math.max(0, Math.floor(Math.log10(withHeadroom)) - 1);
			const zoomedScale = Math.min(contextWindow, Math.max(10_000, Math.ceil(withHeadroom / magnitude) * magnitude));

			await ctx.ui.custom<void>((tui, theme: Theme, keybindings, done) => {
				let selected = 0;
				let zoomed = false;
				let preview: Category | undefined;
				let scroll = 0;

				function paint(category: Category, text: string): string {
					return category.color ? theme.style(text, { fg: category.color }) : theme.fg("muted", text);
				}

				function renderMap(width: number): string[] {
					const scale = zoomed ? zoomedScale : contextWindow;
					const cellTokens = scale / (mapColumns * mapRows);
					const cells: string[] = [];
					for (let cell = 0; cell < mapColumns * mapRows; cell++) {
						const cellStart = cell * cellTokens;
						const cellEnd = cellStart + cellTokens;
						let categoryStart = 0;
						let largest: { category: Category; overlap: number } | undefined;
						for (const category of mapped) {
							const overlap = Math.max(0, Math.min(cellEnd, categoryStart + category.tokens) - Math.max(cellStart, categoryStart));
							if (overlap > 0 && (!largest || overlap > largest.overlap)) largest = { category, overlap };
							categoryStart += category.tokens;
						}
						if (largest) cells.push(paint(largest.category, largest.overlap >= cellTokens - 0.5 ? "■" : "◧"));
						else if (cellStart >= contextWindow - reserveTokens) cells.push(theme.fg("dim", "⛝"));
						else cells.push(theme.fg("dim", "⛶"));
					}
					const mapLines = Array.from({ length: mapRows }, (_, row) => cells.slice(row * mapColumns, (row + 1) * mapColumns).join(" "));

					const freeTokens = Math.max(0, contextWindow - reserveTokens - estimatedTotal);
					const legend = [theme.bold("Category:")];
					function legendLine(cursor: boolean, icon: string, label: string, tokens: number, indent: string): string {
						const name = `${label} `.padEnd(21 - indent.length, ".");
						return `${cursor ? theme.fg("accent", "→ ") : "  "}${indent}${icon} ${name} ${formatTokens(tokens).padEnd(7)} ${formatPercent(tokens, contextWindow)}`;
					}
					categories.forEach((category, index) => {
						const icon = paint(category, category.child ? "•" : "■");
						legend.push(legendLine(index === selected, icon, category.label, category.tokens, category.child ? "  " : ""));
					});
					legend.push(theme.bold(legendLine(false, " ", "Total Used", estimatedTotal, "")));
					legend.push(legendLine(false, theme.fg("dim", "⛝"), "Auto-Compact Buffer", reserveTokens, ""));
					legend.push(legendLine(false, theme.fg("dim", "⛶"), "Free Space", freeTokens, ""));
					legend.push("", theme.bold("Map:"));
					legend.push(`  ■ - Single category block`, `  ◧ - Shared block, largest category shown`);
					legend.push(`  ⛶ - Block Size: ${formatTokens(cellTokens)} (${formatPercent(cellTokens, contextWindow)})`);

					const title = theme.bold("Context Usage") + (zoomed ? theme.fg("muted", ` · Zoom ${formatTokens(contextWindow)} → ${formatTokens(zoomedScale)}`) : "");
					const summary = theme.fg("muted", `${ctx.model?.id ?? "no model"} · ${providerTokens ? "" : "~"}${formatTokens(usedTokens)}/${formatTokens(contextWindow)} (${formatPercent(usedTokens, contextWindow)})`);
					const gap = Math.max(2, width - 4 - visibleWidth(title) - visibleWidth(summary));
					const mapWidth = visibleWidth(mapLines[0]);
					const lines = ["", `  ${title}${" ".repeat(gap)}${summary}`, ""];
					for (let row = 0; row < Math.max(mapRows, legend.length); row++) {
						lines.push(`  ${mapLines[row] ?? " ".repeat(mapWidth)}   ${legend[row] ?? ""}`);
					}
					lines.push(
						"",
						theme.fg("dim", "  Estimated context for the next request (characters / 4); the provider's count may differ."),
						"",
						theme.fg("dim", "  ↑↓ Select · Enter Preview · Z Zoom · Esc Close"),
					);
					return lines.map((line) => truncateToWidth(line, width));
				}

				function previewLines(category: Category, width: number): string[] {
					const body: string[] = [];
					for (const chunk of category.chunks) {
						body.push(theme.fg("accent", `${chunk.title} · ${formatTokens(chunk.tokens)} tokens`));
						body.push(...wrapTextWithAnsi(chunk.text, Math.max(10, width - 6)), "", "");
					}
					return body;
				}

				function renderPreview(category: Category, width: number): string[] {
					const body = previewLines(category, width);
					const height = Math.max(5, tui.terminal.rows - 8);
					scroll = Math.max(0, Math.min(scroll, body.length - height));
					const title = theme.bold(category.label);
					const size = theme.fg("muted", `${formatTokens(category.tokens)} · ${formatPercent(category.tokens, contextWindow)}`);
					const gap = Math.max(2, width - 4 - visibleWidth(title) - visibleWidth(size));
					const lines = ["", `  ${title}${" ".repeat(gap)}${size}`, ""];
					lines.push(...body.slice(scroll, scroll + height).map((line) => `    ${line}`));
					lines.push("", theme.fg("dim", `  (${Math.min(body.length, scroll + height)}/${body.length}) ↑↓ PgUp PgDn Scroll · Esc Back`));
					return lines.map((line) => truncateToWidth(line, width));
				}

				return {
					render: (width) => (preview ? renderPreview(preview, width) : renderMap(width)),
					handleInput(data) {
						const page = Math.max(5, tui.terminal.rows - 8);
						if (preview) {
							if (keybindings.matches(data, "tui.select.cancel") || keybindings.matches(data, "tui.select.confirm")) preview = undefined;
							else if (keybindings.matches(data, "tui.select.up")) scroll = Math.max(0, scroll - 1);
							else if (keybindings.matches(data, "tui.select.down")) scroll++;
							else if (keybindings.matches(data, "tui.select.pageUp")) scroll = Math.max(0, scroll - page);
							else if (keybindings.matches(data, "tui.select.pageDown")) scroll += page;
							else return;
						} else if (keybindings.matches(data, "tui.select.cancel")) {
							done();
							return;
						} else if (keybindings.matches(data, "tui.select.up")) selected = (selected - 1 + categories.length) % categories.length;
						else if (keybindings.matches(data, "tui.select.down")) selected = (selected + 1) % categories.length;
						else if (keybindings.matches(data, "tui.select.confirm") && categories[selected]) {
							preview = categories[selected];
							scroll = 0;
						} else if (data === "z" || data === "Z") zoomed = !zoomed;
						else return;
						tui.requestRender();
					},
					invalidate() {},
				};
			});
		},
	});
}
