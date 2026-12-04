import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isAbsolute, relative } from "node:path";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";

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
					return new Text(`${name} ${JSON.stringify(args)}`, 0, 0);
				}

				const pending = context.isPartial;
				const marker = pending ? "·" : context.isError ? "✗" : "";
				const color = pending ? "muted" : "error";
				const values = args as Record<string, unknown> | undefined;
				const value = values?.path ?? values?.file_path ?? values?.command ?? values?.pattern ?? "";
				let detail = typeof value === "string" ? value : "";
				if ((values?.path || values?.file_path) && isAbsolute(detail)) {
					detail = relative(context.cwd, detail);
				}
				detail = detail.replace(/\s+/g, " ").trim();
				const label = `${marker ? `${theme.fg(color, marker)} ` : ""}${theme.fg("muted", name)}`;
				const text = `${label}${detail ? ` ${theme.fg("muted", detail)}` : ""}`;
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
