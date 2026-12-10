import { isAbsolute, relative } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
	generateDiffString,
	renderDiff,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { MouseRegion, truncateToWidth } from "@earendil-works/pi-tui";
import footer from "./footer.ts";
import compactOutput, { subagentRows } from "./renderers.ts";

const diffLineLimit = 20;

type Group = {
	calls: Row[];
	startedAt: number;
	opened: boolean;
	full: boolean;
};

type Row = {
	group: Group;
	name: string;
	pending: boolean;
	failed: boolean;
	endedAt?: number;
	redraw?: () => void;
	/** Names of the tools this call made itself, such as the calls inside a codemode script. */
	nestedNames: string[];
	/** File changes shown even when the group is collapsed: the call's own, or those it made. */
	fileChanges: FileChange[];
	/** Nested calls were seen live, so the bounded record on the result adds nothing. */
	nestedSeenLive: boolean;
};

type FileChange = {
	tool: "edit" | "write";
	/** Empty when Pi left the arguments out of its record of a large nested call. */
	path: string;
	/** Pi's display diff, or a diff rebuilt from the arguments alone with no line numbers. */
	diff?: string;
	numbered: boolean;
	writtenLines?: number;
	pending: boolean;
	failed: boolean;
	error?: string;
};

type Outcome = { diff?: string; pending: boolean; failed: boolean; error?: string };

function isFileTool(name: string): name is "edit" | "write" {
	return name === "edit" || name === "write";
}

/** Describe a file change from the call's arguments, plus the edit tool's diff when there is one. */
function fileChangeFrom(tool: "edit" | "write", args: Record<string, unknown> | undefined, outcome: Outcome): FileChange {
	const path = String(args?.path ?? args?.file_path ?? "");
	const { diff, pending, failed, error } = outcome;
	if (tool === "write") {
		const content = typeof args?.content === "string" ? args.content : undefined;
		const lineCount = content === undefined ? undefined : content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
		return { tool, path, numbered: true, writtenLines: lineCount, pending, failed, error };
	}
	if (diff || pending || failed) return { tool, path, diff, numbered: true, pending, failed, error };
	// A resumed nested edit only has its arguments: diff each replacement on its own, without
	// line numbers, since they would count from the replaced text instead of the file.
	const edits = Array.isArray(args?.edits)
		? (args.edits as { oldText?: unknown; newText?: unknown }[])
		: [{ oldText: args?.oldText, newText: args?.newText }];
	const replacementDiffs = edits
		.filter((edit) => typeof edit.oldText === "string" && typeof edit.newText === "string")
		.map((edit) => generateDiffString(edit.oldText as string, edit.newText as string).diff);
	const unnumberedDiff = replacementDiffs
		.join("\n    ...\n")
		.replace(/^([+\- ])\s*\d+ /gm, "$1 ");
	return { tool, path, diff: unnumberedDiff || undefined, numbered: false, pending, failed };
}

/** The first lines of a failed call's error, shown when its group is opened. */
function errorPreview(text: string | undefined): string | undefined {
	const lines = text?.trim().split("\n");
	if (!lines?.length || !lines[0]) return undefined;
	return lines.length > 3 ? [...lines.slice(0, 3), `… (${lines.length - 3} more lines)`].join("\n") : lines.join("\n");
}

function resultText(result: { content?: { type: string; text?: string }[] } | undefined): string {
	return (result?.content ?? [])
		.filter((part) => part.type === "text")
		.map((part) => part.text ?? "")
		.join("\n");
}

export default function (pi: ExtensionAPI) {
	const rows = new Map<string, Row>();
	const nestedChanges = new Map<string, { change: FileChange; args: Record<string, unknown> }>();
	let active: Group | undefined;
	let assistantHasText = false;
	let toolsExpanded = () => false;

	function addCall(id: string, name: string, startedAt: number): Row {
		const existing = rows.get(id);
		if (existing) return existing;
		active ??= {
			calls: [],
			startedAt,
			opened: toolsExpanded(),
			full: toolsExpanded(),
		};
		const row: Row = {
			group: active,
			name,
			pending: true,
			failed: false,
			nestedNames: [],
			fileChanges: [],
			nestedSeenLive: false,
		};
		active.calls.push(row);
		rows.set(id, row);
		return row;
	}

	function redraw(group: Group): void {
		for (const row of group.calls) row.redraw?.();
	}

	/** Nested ids are `<parent id>/<n>`, so the model-issued call is the first segment. */
	function rowOfNested(parentToolCallId: string): Row | undefined {
		return rows.get(parentToolCallId) ?? rows.get(parentToolCallId.split("/")[0]);
	}

	function observeMessage(message: AgentMessage): void {
		if (message.role === "assistant") {
			const hasText = message.content.some((part) => part.type === "text" && part.text.trim());
			if (hasText && !assistantHasText) active = undefined;
			assistantHasText = hasText;
			for (const part of message.content) {
				if (part.type !== "toolCall") continue;
				const row = addCall(part.id, part.name, message.timestamp);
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
				// Resumed sessions only have the bounded record of nested calls: names and arguments.
				if (!row.nestedSeenLive && message.nestedCalls) {
					row.nestedNames = message.nestedCalls.calls.map((call) => call.name);
					row.fileChanges = message.nestedCalls.calls
						.filter((call) => isFileTool(call.name))
						.map((call) =>
							fileChangeFrom(call.name as "edit" | "write", call.arguments, {
								pending: false,
								// An unfinished call may not have changed the file.
								failed: call.status !== "ok",
								error: errorPreview(call.status === "unfinished" ? "Still running when the script finished." : call.error),
							}),
						);
				}
				redraw(row.group);
			}
		} else {
			active = undefined;
		}
	}

	function restore(ctx: ExtensionContext): void {
		rows.clear();
		nestedChanges.clear();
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
	pi.on("session_shutdown", () => {
		rows.clear();
		nestedChanges.clear();
	});
	pi.on("message_start", (event) => {
		assistantHasText = false;
		observeMessage(event.message);
	});
	pi.on("message_update", (event) => observeMessage(event.message));
	pi.on("message_end", (event) => observeMessage(event.message));
	pi.on("tool_execution_start", (event) => {
		if (event.parentToolCallId) {
			const row = rowOfNested(event.parentToolCallId);
			if (!row) return;
			row.nestedSeenLive = true;
			row.nestedNames.push(event.toolName);
			if (isFileTool(event.toolName)) {
				const change = fileChangeFrom(event.toolName, event.args, { pending: true, failed: false });
				row.fileChanges.push(change);
				nestedChanges.set(event.toolCallId, { change, args: event.args });
			}
			redraw(row.group);
			return;
		}
		const row = addCall(event.toolCallId, event.toolName, Date.now());
		redraw(row.group);
	});
	pi.on("tool_execution_end", (event) => {
		if (event.parentToolCallId) {
			const row = rowOfNested(event.parentToolCallId);
			const nested = nestedChanges.get(event.toolCallId);
			nestedChanges.delete(event.toolCallId);
			if (!row || !nested || !isFileTool(event.toolName)) return;
			const diff = typeof event.result?.details?.diff === "string" ? event.result.details.diff : undefined;
			Object.assign(
				nested.change,
				fileChangeFrom(event.toolName, nested.args, {
					diff,
					pending: false,
					failed: event.isError,
					error: event.isError ? errorPreview(resultText(event.result)) : undefined,
				}),
			);
			redraw(row.group);
			return;
		}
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

	/** "Read 3 files, ran 2 commands, called web_search": what the group's hidden calls did. */
	function describeCalls(calls: Row[]): string {
		const counts = new Map<string, number>();
		for (const call of calls) {
			// A script's own calls say what it did; edits and writes are shown on their own.
			const names =
				call.name !== "codemode" ? [call.name, ...call.nestedNames] : call.nestedNames.length ? call.nestedNames : ["script"];
			for (const name of names) {
				if (!isFileTool(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
			}
		}
		function plural(count: number, noun: string): string {
			return `${count} ${noun}${count === 1 ? "" : "s"}`;
		}
		const phrases = [...counts].map(([name, count]) => {
			if (name === "read") return `read ${plural(count, "file")}`;
			if (name === "grep" || name === "find") return `searched ${plural(count, "pattern")}`;
			if (name === "ls") return `listed ${plural(count, "folder")}`;
			if (name === "bash") return `ran ${plural(count, "command")}`;
			if (name === "script") return `ran ${plural(count, "script")}`;
			return count === 1 ? `called ${name}` : `called ${name} ${count} times`;
		});
		const text = phrases.join(", ");
		return text.charAt(0).toUpperCase() + text.slice(1);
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
				function pad(width: number): number {
					return Math.min(context.outputPad, Math.floor(width / 2));
				}

				function renderFileChange(change: FileChange, width: number, opened: boolean): string[] {
					const padding = " ".repeat(pad(width));
					function fit(line: string): string {
						return padding + truncateToWidth(line, width - padding.length * 2, theme.fg("muted", "…"));
					}
					const path = !change.path
						? theme.fg("muted", "(arguments not recorded)")
						: theme.fg("accent", isAbsolute(change.path) ? relative(context.cwd, change.path) : change.path);
					const diffLines = change.diff?.split("\n") ?? [];
					const added = diffLines.filter((line) => line.startsWith("+")).length;
					const removed = diffLines.filter((line) => line.startsWith("-")).length;
					const marker = change.pending ? theme.fg("muted", "· ") : change.failed ? theme.fg("error", "✗ ") : "";
					const title = theme.fg("toolTitle", theme.bold(change.tool === "edit" ? "Edit" : "Write"));
					let detail = "";
					if (change.failed) detail = theme.fg("error", " failed");
					else if (change.writtenLines !== undefined) detail = theme.fg("muted", ` · ${change.writtenLines} lines`);
					else if (change.diff) detail = ` ${theme.fg("success", `+${added}`)} ${theme.fg("error", `-${removed}`)}`;
					const lines = [fit(`${marker}${title} ${path}${detail}`)];
					if (change.failed) {
						if (opened && change.error) lines.push(...change.error.split("\n").map((line) => fit(`  ${theme.fg("error", line)}`)));
						return lines;
					}
					if (!change.diff) return lines;
					// Pi's renderer reads leading whitespace as line-number padding, so color unnumbered diffs here.
					const rendered = change.numbered
						? renderDiff(change.diff).split("\n")
						: change.diff.split("\n").map((line) => {
								const color = line.startsWith("+") ? "toolDiffAdded" : line.startsWith("-") ? "toolDiffRemoved" : "toolDiffContext";
								return theme.fg(color, line.replace(/\t/g, "   "));
							});
					lines.push(...rendered.slice(0, diffLineLimit).map((line) => fit(`  ${line}`)));
					if (rendered.length > diffLineLimit) {
						lines.push(fit(theme.fg("muted", `  … ${rendered.length - diffLineLimit} more lines`)));
					}
					return lines;
				}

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
								const activity = describeCalls(calls);
								const failed = calls.filter((call) => call.failed).length;
								const summary =
									theme.fg("muted", `${opened ? "▾" : "▸"} ${running ? "Working" : "Worked"} for ${duration}${activity ? ` · ${activity}` : ""}`) +
									(failed ? theme.fg("muted", " · ") + theme.fg("error", `${failed} failed`) : "");
								lines.push(" ".repeat(pad(width)) + truncateToWidth(summary, width - pad(width) * 2, theme.fg("muted", "…")));
							}
							// Ctrl+O shows every call in full through Pi's own renderers.
							if (opened && row.group.full) {
								lines.push(...content.render(width));
								return lines;
							}
							const changes = isFileTool(name)
								? [row.fileChanges[0] ?? fileChangeFrom(name, args as Record<string, unknown>, { pending: row.pending, failed: row.failed })]
								: row.fileChanges;
							if (!isFileTool(name) && (opened || pinned)) lines.push(...content.render(width));
							for (const change of changes) {
								// Separate each diff from whatever this row already shows: the summary, the script row or another diff.
								if (lines.length) lines.push("");
								lines.push(...renderFileChange(change, width, opened));
							}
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
				// The edit tool's result carries Pi's diff with real line numbers.
				if (isFileTool(name) && !options.isPartial) {
					const diff = typeof result.details?.diff === "string" ? result.details.diff : undefined;
					row.fileChanges = [
						fileChangeFrom(name, context.args, {
							diff,
							pending: false,
							failed: context.isError,
							error: context.isError ? errorPreview(resultText(result)) : undefined,
						}),
					];
				}
				return {
					render: (width) => (visible(row) && !(isFileTool(name) && !row.group.full) ? content.render(width) : []),
					invalidate: () => content.invalidate(),
					handleMouse: (event) => content.handleMouse?.(event),
				};
			},
		};
	});

	// The group resolver wraps the per-call compact renderer, preserving its detailed view and lifecycle.
	compactOutput(pi);
	footer(pi);
}
