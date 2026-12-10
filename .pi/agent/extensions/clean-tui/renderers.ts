import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isAbsolute, relative } from "node:path";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";

// The subagents skill drives other agents through rex in bash; these calls read as conversation, not shell noise.
export function subagentRows(name: string, args: unknown): { label: string; detail: string }[] {
	const command = (args as { command?: unknown } | undefined)?.command;
	if (name !== "bash" || typeof command !== "string") return [];
	const spawns = [...command.matchAll(/rex window new ["']?([\w-]+)["']?[\s\S]*?--\s+(?:env\s+(?:\w+=\S+\s+)*)?pi\b/g)];
	if (spawns.length) {
		return spawns.map((spawn, index) => {
			const brief = command.slice(spawn.index, spawns[index + 1]?.index);
			return { label: `⏵ ${spawn[1]}`, detail: brief.match(/Task:\s*([^\n"]*)/)?.[1] ?? "" };
		});
	}
	const sent = command.match(/rex send -[wb] (\S+) (["'])(?:\[from [^\]]*\] )?([\s\S]*?)\2 && rex send-key/);
	if (sent) return [{ label: `→ ${sent[1].startsWith("block:") ? "orchestrator" : sent[1]}`, detail: sent[3] }];
	return [];
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setHiddenThinkingLabel("");
	});

	// Messages other agents type into this pane arrive as user messages; mark them as theirs.
	pi.registerMarkdownTransformer((markdown) => markdown.replace(/^\[from ([\w-]+)\] /, "**← $1** "), {
		messageTypes: ["user"],
	});

	pi.registerToolRenderer((name, next) => {
		const original = next();
		return {
			...original,
			renderShell: "self",
			renderCall(args, theme, context) {
				if (context.expanded && original?.renderCall) {
					const component = original.renderCall(args, theme, {
						...context,
						lastComponent: context.state.compactOutputCall,
					});
					context.state.compactOutputCall = component;
					return component;
				}

				if (context.expanded) {
					return new Text(`${name} ${JSON.stringify(args)}`, 0, 0);
				}

				const pending = context.isPartial;
				const marker = pending ? "·" : context.isError ? "✗" : "";
				const color = pending ? "muted" : "error";
				const values = args as Record<string, unknown> | undefined;
				// A codemode script reads as its code, without comment lines such as `// @options:`.
				const code =
					typeof values?.code === "string"
						? values.code.split("\n").filter((line) => !line.trim().startsWith("//")).join(" ")
						: undefined;
				const value = values?.path ?? values?.file_path ?? values?.command ?? values?.pattern ?? code ?? "";
				let detail = typeof value === "string" ? value : "";
				if ((values?.path || values?.file_path) && isAbsolute(detail)) {
					detail = relative(context.cwd, detail);
				}
				const subagents = subagentRows(name, args);
				const rows = subagents.length
					? subagents.map((row) => ({ label: theme.fg("accent", row.label), detail: row.detail }))
					: [{ label: theme.fg("muted", name), detail }];
				const texts = rows.map((row) => {
					const rowDetail = row.detail.replace(/\s+/g, " ").trim();
					return `${marker ? `${theme.fg(color, marker)} ` : ""}${row.label}${rowDetail ? ` ${theme.fg("muted", rowDetail)}` : ""}`;
				});
				return {
					render: (width) => {
						const padding = Math.min(context.outputPad, Math.floor(width / 2));
						return texts.map((text) => " ".repeat(padding) + truncateToWidth(text, width - padding * 2, "…"));
					},
					invalidate() {},
				};
			},
			renderResult(result, options, theme, context) {
				const compact = !options.expanded;
				// Finish native renderer lifecycle work (such as shell timers) after switching views.
				if (original?.renderResult && (!compact || context.state.compactOutputResult)) {
					const component = original.renderResult(result, options, theme, {
						...context,
						lastComponent: context.state.compactOutputResult,
					});
					context.state.compactOutputResult = component;
					if (!compact) return component;
				}
				if (compact && !context.isError) return new Text("", 0, 0);

				const output = result.content
					.filter((block) => block.type === "text")
					.map((block) => block.text)
					.join("\n");
				const lines = output.split("\n");
				const limit = compact ? 3 : lines.length;
				let preview = lines.slice(0, limit).join("\n");
				if (lines.length > limit) preview += `\n… (${lines.length - limit} more lines; expand to view)`;
				return new Text(theme.fg(context.isError ? "error" : "toolOutput", preview), context.outputPad, 0);
			},
		};
	});
}
