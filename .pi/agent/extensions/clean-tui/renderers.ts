import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { isAbsolute, relative } from "node:path";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";

/** Pi's own tools, whose progress clean-tui hides; other tools' progress can ask something of the user. */
export const builtInTools = new Set(["read", "bash", "powershell", "edit", "write", "grep", "find", "ls", "codemode"]);

/** A path as short as it can be read: relative inside the working folder, else from ~, else absolute. */
export function displayPath(path: string, cwd: string): string {
	if (!isAbsolute(path)) return path;
	const fromCwd = relative(cwd, path);
	if (!fromCwd.startsWith("..")) return fromCwd;
	const home = homedir();
	return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** A message to a subagent reads as conversation, so it stays visible in a collapsed group. Starts and stops are only named in the summary. */
export function subagentMessage(name: string, args: unknown): { label: string; detail: string } | undefined {
	if (name !== "subagent_send") return undefined;
	const values = args as { name?: unknown; message?: unknown } | undefined;
	return { label: `→ ${values?.name ?? ""}`, detail: String(values?.message ?? "") };
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setHiddenThinkingLabel("");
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
					return new Text(`${name}\n${JSON.stringify(args, null, 2)}`, 0, 0);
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
					detail = displayPath(detail, context.cwd);
				}
				const message = subagentMessage(name, args);
				const label = message ? theme.fg("accent", message.label) : theme.fg("muted", name);
				const rowDetail = (message?.detail ?? detail).replace(/\s+/g, " ").trim();
				const text = `${marker ? `${theme.fg(color, marker)} ` : ""}${label}${rowDetail ? ` ${theme.fg("muted", rowDetail)}` : ""}`;
				return {
					render: (width) => {
						const padding = Math.min(context.outputPad, Math.floor(width / 2));
						return [" ".repeat(padding) + truncateToWidth(text, width - padding * 2, "…")];
					},
					invalidate() {},
				};
			},
			renderResult(result, options, theme, context) {
				const compact = !options.expanded;
				// A running tool from a package may need the user, such as web_search's link to open its curator.
				const showProgress = compact && options.isPartial && !builtInTools.has(name);
				// Finish native renderer lifecycle work (such as shell timers) after switching views.
				if (original?.renderResult && (!compact || showProgress || context.state.compactOutputResult)) {
					const component = original.renderResult(result, options, theme, {
						...context,
						lastComponent: context.state.compactOutputResult,
					});
					context.state.compactOutputResult = component;
					if (!compact || showProgress) return component;
				}
				if (compact && !context.isError && !showProgress) return new Text("", 0, 0);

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
