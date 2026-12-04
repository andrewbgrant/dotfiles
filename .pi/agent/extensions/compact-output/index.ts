import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MouseRegion, truncateToWidth } from "@earendil-works/pi-tui";
import compactOutput, { subagentRows } from "./renderers.ts";

type Group = {
	calls: Row[];
	startedAt: number;
	opened: boolean;
	full: boolean;
};

type Row = {
	group: Group;
	pending: boolean;
	failed: boolean;
	endedAt?: number;
	redraw?: () => void;
};

export default function (pi: ExtensionAPI) {
	const rows = new Map<string, Row>();
	let active: Group | undefined;
	let assistantHasText = false;
	let toolsExpanded = () => false;

	function addCall(id: string, startedAt: number): Row {
		const existing = rows.get(id);
		if (existing) return existing;
		active ??= {
			calls: [],
			startedAt,
			opened: toolsExpanded(),
			full: toolsExpanded(),
		};
		const row: Row = { group: active, pending: true, failed: false };
		active.calls.push(row);
		rows.set(id, row);
		return row;
	}

	function redraw(group: Group): void {
		for (const row of group.calls) row.redraw?.();
	}

	function observeMessage(message: AgentMessage): void {
		if (message.role === "assistant") {
			const hasText = message.content.some((part) => part.type === "text" && part.text.trim());
			if (hasText && !assistantHasText) active = undefined;
			assistantHasText = hasText;
			for (const part of message.content) {
				if (part.type !== "toolCall") continue;
				const row = addCall(part.id, message.timestamp);
				if (message.stopReason === "aborted" || message.stopReason === "error") {
					row.pending = false;
					row.failed = true;
					row.endedAt = message.timestamp + (message.durationMs ?? 0);
				}
			}
		} else if (message.role === "toolResult") {
			const row = rows.get(message.toolCallId);
			if (row) {
				row.pending = false;
				row.failed = message.isError;
				row.endedAt = message.timestamp;
				redraw(row.group);
			}
		} else {
			active = undefined;
		}
	}

	function restore(ctx: ExtensionContext): void {
		rows.clear();
		active = undefined;
		toolsExpanded = ctx.mode === "tui" ? ctx.ui.getToolsExpanded : () => false;
		for (const entry of ctx.sessionManager.buildContextEntries()) {
			if (entry.type === "message") {
				assistantHasText = false;
				observeMessage(entry.message);
			} else if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "custom_message") {
				active = undefined;
			}
		}
	}

	pi.on("session_start", (_event, ctx) => restore(ctx));
	pi.on("session_tree", (_event, ctx) => restore(ctx));
	pi.on("session_compact", (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", () => rows.clear());
	pi.on("message_start", (event) => {
		assistantHasText = false;
		observeMessage(event.message);
	});
	pi.on("message_update", (event) => observeMessage(event.message));
	pi.on("message_end", (event) => observeMessage(event.message));
	pi.on("tool_execution_start", (event) => {
		if (event.parentToolCallId) return;
		const row = addCall(event.toolCallId, Date.now());
		redraw(row.group);
	});
	pi.on("tool_execution_end", (event) => {
		if (event.parentToolCallId) return;
		const row = rows.get(event.toolCallId);
		if (!row) return;
		row.pending = false;
		row.failed = event.isError;
		row.endedAt = Date.now();
		redraw(row.group);
	});

	function visible(row: Row): boolean {
		const full = toolsExpanded();
		if (row.group.full !== full) {
			row.group.full = full;
			row.group.opened = full;
		}
		return row.group.opened;
	}

	pi.registerToolRenderer((name, next) => {
		const original = next();
		if (!original?.renderCall || !original.renderResult) return original;
		const { renderCall, renderResult } = original;
		return {
			...original,
			renderShell: "self",
			renderCall(args, theme, context) {
				const content = renderCall(args, theme, context);
				const row = rows.get(context.toolCallId);
				if (!row) return content;
				row.redraw = context.invalidate;
				const owner = row.group.calls[0] === row;
				const pinned = subagentRows(name, args).length > 0;
				return new MouseRegion(
					{
						render(width) {
							const opened = visible(row);
							const lines: string[] = [];
							if (owner) {
								const calls = row.group.calls;
								const running = calls.some((call) => call.pending);
								const end = running
									? Date.now()
									: calls.reduce(
											(end, call) => Math.max(end, call.endedAt ?? row.group.startedAt),
											row.group.startedAt,
										);
								const seconds = Math.max(0, Math.floor((end - row.group.startedAt) / 1000));
								const duration = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
								const failed = calls.filter((call) => call.failed).length;
								const summary =
									theme.fg("muted", `${opened ? "▾" : "▸"} ${running ? "Working" : "Worked"} for ${duration} · ${calls.length} tool call${calls.length === 1 ? "" : "s"}`) +
									(failed ? theme.fg("muted", " · ") + theme.fg("error", `${failed} failed`) : "");
								const pad = Math.min(context.outputPad, Math.floor(width / 2));
								lines.push(" ".repeat(pad) + truncateToWidth(summary, width - pad * 2, theme.fg("muted", "…")));
							}
							if (opened || pinned) lines.push(...content.render(width));
							return lines;
						},
						invalidate: () => content.invalidate(),
						handleMouse(event) {
							if (owner && event.y === 0) return undefined;
							return content.handleMouse?.({
								...event,
								y: event.y - (owner ? 1 : 0),
								height: event.height - (owner ? 1 : 0),
							});
						},
					},
					(event) => {
						if (!owner || event.y !== 0 || event.type !== "click" || event.button !== "left") return undefined;
						row.group.opened = !row.group.opened;
						redraw(row.group);
						return { handled: true };
					},
				);
			},
			renderResult(result, options, theme, context) {
				const content = renderResult(result, options, theme, context);
				const row = rows.get(context.toolCallId);
				if (!row) return content;
				return {
					render: (width) => (visible(row) ? content.render(width) : []),
					invalidate: () => content.invalidate(),
					handleMouse: (event) => content.handleMouse?.(event),
				};
			},
		};
	});

	// The group resolver wraps the existing compact renderer, preserving its detailed view and lifecycle.
	compactOutput(pi);
}
