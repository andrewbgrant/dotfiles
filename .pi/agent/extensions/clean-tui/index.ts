import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { isContextOverflow, isRetryableAssistantError, type AssistantMessage } from "@earendil-works/pi-ai";
import {
	AssistantMessageComponent,
	SkillInvocationMessageComponent,
	UserMessageComponent,
	generateDiffString,
	getLanguageFromPath,
	highlightCode,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Markdown, MouseRegion, Text, truncateToWidth, visibleWidth, wrapTextWithAnsi, type Container } from "@earendil-works/pi-tui";
import { activityOf, shownCommand, waitIn } from "./commands.ts";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import footer from "./footer.ts";
import compactOutput, { builtInTools, displayPath, subagentMessage } from "./renderers.ts";
import { changedWords, markRanges, type Range } from "./word-diff.ts";

const diffLineLimit = 30;
const writePreviewLimit = 10;
const liveOutputLimit = 3;
/** Behind changed words, a step brighter than the row: Claude Code's dark theme colors, which Pi themes have no token for. */
const changedWordBackground = { toolSuccessBg: "\x1b[48;2;4;71;0m", toolErrorBg: "\x1b[48;2;92;2;0m" };

type Group = {
	calls: Row[];
	startedAt: number;
	opened: boolean;
	full: boolean;
};

type RunningCall = {
	name: string;
	args: Record<string, unknown>;
	/** When it started running, unknown for calls from a resumed session. */
	startedAt?: number;
	/** What it returned so far, shown while it runs and when the call is clicked in an opened group. */
	output: string;
};

type Row = RunningCall & {
	group: Group;
	pending: boolean;
	failed: boolean;
	endedAt?: number;
	/** Clicked open in its group's list, showing the whole call and its output. */
	opened: boolean;
	redraw?: () => void;
	/** What the calls this call made itself did, such as the calls inside a codemode script (see activityOf). */
	nestedNames: string[];
	/** Nested calls still running, by id. */
	runningNested: Map<string, RunningCall>;
	/** File changes shown even when the group is collapsed: the call's own, or those it made. */
	fileChanges: FileChange[];
	/** Positions in `fileChanges` of the ones clicked open, shown in full. */
	openedChanges: Set<number>;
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
	/** What the write tool wrote, previewed like Claude Code's first lines. */
	writtenContent?: string;
	pending: boolean;
	failed: boolean;
	error?: string;
};

type Outcome = { diff?: string; pending: boolean; failed: boolean; error?: string };

/** A call's tool and what it worked on, as in `Bash(git status)` or `Read(src/app.ts)`. */
function describeCall(name: string, args: Record<string, unknown> | undefined, cwd: string): { tool: string; detail: string } {
	const tool = name === "codemode" ? "Script" : name.charAt(0).toUpperCase() + name.slice(1);
	if (name === "bash" && typeof args?.command === "string") return { tool, detail: shownCommand(args.command) };
	const path = args?.path ?? args?.file_path;
	if (typeof path === "string") return { tool, detail: displayPath(path, cwd) };
	if (typeof args?.pattern === "string") return { tool, detail: args.pattern };
	if (name.startsWith("subagent_") && typeof args?.name === "string") return { tool, detail: args.name };
	// A script reads as its code on one line, without comment lines such as `// @options:`.
	if (typeof args?.code === "string") {
		const code = args.code.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("//"));
		return { tool, detail: code.join(" ") };
	}
	return { tool, detail: "" };
}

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
		return { tool, path, numbered: true, writtenLines: lineCount, writtenContent: content, pending, failed, error };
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

/** Text safe to place in a row: no escape codes or control characters, and tabs as spaces. */
function plainLines(text: string): string[] {
	return stripVTControlCharacters(text).replace(/\r\n?/g, "\n").replace(/\t/g, "   ").replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "").trimEnd().split("\n");
}

const readLogs = new WeakMap<RunningCall, { readAt: number; log?: { path: string; text: string } }>();

/** The end of the file a running command sends its output to, as in `bun test > /tmp/test.log`, read at most once a second. */
function redirectedLog(call: RunningCall): { path: string; text: string } | undefined {
	if (call.name !== "bash" || typeof call.args.command !== "string" || call.startedAt === undefined) return undefined;
	const known = readLogs.get(call);
	if (known && Date.now() - known.readAt < 1000) return known.log;
	let newest: { path: string; size: number; mtimeMs: number } | undefined;
	// `2>` alone only holds errors, so it doesn't count.
	for (const [, , path] of shownCommand(call.args.command).matchAll(/(?:^|[^<>\d]|\b1)>>?\s*(["']?)(\/[^\s"'`$;&|()<>]+)\1/g)) {
		const stats = statSync(path, { throwIfNoEntry: false });
		// An older file is from an earlier run.
		if (stats?.isFile() && stats.mtimeMs >= call.startedAt && stats.mtimeMs > (newest?.mtimeMs ?? 0)) newest = { path, size: stats.size, mtimeMs: stats.mtimeMs };
	}
	let log: { path: string; text: string } | undefined;
	if (newest) {
		try {
			const file = openSync(newest.path, "r");
			try {
				const buffer = Buffer.alloc(Math.min(newest.size, 4096));
				const length = readSync(file, buffer, 0, buffer.length, newest.size - buffer.length);
				log = { path: newest.path, text: buffer.toString("utf8", 0, length) };
			} finally {
				closeSync(file);
			}
		} catch {
			// The command can remove its log or make it unreadable at any moment.
		}
	}
	readLogs.set(call, { readAt: Date.now(), log });
	return log;
}

/** `5m 12s · ` before a call that has run for a while. */
function elapsedPrefix(call: RunningCall): string {
	const elapsed = call.startedAt === undefined ? 0 : Date.now() - call.startedAt;
	return elapsed >= 5000 ? `${formatDuration(elapsed)} · ` : "";
}

/** Pi's own assistant-message renderer, kept so a reload wraps it once rather than wrapping the wrapper. */
const unpatchedRenderKey = Symbol.for("clean-tui.renderAssistantMessage");
const unpatchedLinesKey = Symbol.for("clean-tui.renderAssistantLines");
const unpatchedUserLinesKey = Symbol.for("clean-tui.renderUserLines");
const unpatchedSkillDisplayKey = Symbol.for("clean-tui.updateSkillDisplay");
type PatchableSkillMessage = {
	updateDisplay(): void;
	paddingY: number;
	[unpatchedSkillDisplayKey]?: PatchableSkillMessage["updateDisplay"];
};
type PatchableUserMessage = {
	render(width: number): readonly string[];
	children: unknown[];
	outputPad: number;
	promptLines?: { source: readonly string[]; lines: string[] };
	[unpatchedUserLinesKey]?: PatchableUserMessage["render"];
};
type PatchableAssistantMessage = {
	updateContent(message: AssistantMessage, isStreaming?: boolean): void;
	render(width: number): string[];
	lastMessage?: AssistantMessage;
	bulletedLines?: { source: string[]; lines: string[] };
	[unpatchedRenderKey]?: PatchableAssistantMessage["updateContent"];
	[unpatchedLinesKey]?: PatchableAssistantMessage["render"];
};

/** Invisible mark at the end of a heading, so the blank line Pi draws under it can be found and dropped. */
const headingMark = "\u2060";

/**
 * Turn the bold labels that start sections of a reply, `**Removed**` or `**Tests:** it builds`, into headings, which
 * the theme colors. Deeper headings become second-level ones, since Pi prints their `###`.
 */
function sectionHeadings(markdown: string, isStreaming: boolean): string {
	const lines = markdown.split("\n");
	let fence: string | undefined;
	return lines
		.map((line, index) => {
			const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
			if (marker && !fence) fence = marker;
			else if (marker && fence && marker.startsWith(fence)) fence = undefined;
			if (marker || fence) return line;
			if (/^#{1,6} +\S/.test(line)) return line.trimEnd().replace(/^#{3,}/, "##") + headingMark;
			if (index > 0 && lines[index - 1].trim()) return line;
			const [, label, text] = /^\*\*([^*]{1,40})\*\*(?:\s+(\S.*))?\s*$/.exec(line) ?? [];
			if (!label) return line;
			const heading = `## ${label.replace(/:$/, "")}${headingMark}`;
			// The rest of the line may still be on its way.
			if (!text) return isStreaming && index === lines.length - 1 ? line : `${heading}\n`;
			// Bold words without a colon start a sentence, and labels on consecutive lines are a list.
			if (!label.endsWith(":") || lines[index + 1]?.startsWith("**")) return line;
			return `${heading}\n\n${text.replace(/^[a-z]+(?=[\s,])/, (word) => word.charAt(0).toUpperCase() + word.slice(1))}`;
		})
		.join("\n");
}

/** Visible text of a rendered line, without colors, links or terminal zone marks. */
function plainText(line: string): string {
	return line.replace(/\x1b\[[0-9;]*m|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
}

function formatDuration(milliseconds: number): string {
	const seconds = Math.max(0, Math.round(milliseconds / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** What a shell call that starts by waiting waits for, as in `Waiting for build.log, up to 5m 0s, then $ tail build.log`. */
function describeWait(name: string, args: Record<string, unknown> | undefined): string | undefined {
	const wait = name === "bash" && typeof args?.command === "string" ? waitIn(args.command) : undefined;
	if (!wait) return undefined;
	const then = wait.rest ? `, then $ ${wait.rest}` : "";
	if (!wait.loop) return `Waiting ${formatDuration(wait.seconds! * 1000)}${then}`;
	// The call's timeout can end the loop first.
	const limit = Math.min(wait.seconds ?? Infinity, typeof args?.timeout === "number" ? args.timeout : Infinity);
	return `Waiting${wait.target ? ` for ${wait.target}` : ""}${Number.isFinite(limit) ? `, up to ${formatDuration(limit * 1000)}` : ""}${then}`;
}

export default function (pi: ExtensionAPI) {
	const rows = new Map<string, Row>();
	let mutedColor = (text: string) => text;

	// Hide empty network failures while Pi retries. Keep the last one if the turn ends
	// without recovery, including when replaying history with retries disabled.
	const quietAttempts = new Set<number>();
	let pendingFailure: number | undefined;
	function finishRetries() {
		if (pendingFailure !== undefined) quietAttempts.delete(pendingFailure);
		pendingFailure = undefined;
	}
	function trackRetry(message: AgentMessage) {
		if (message.role === "user") finishRetries();
		if (message.role !== "assistant") return;
		if (message.stopReason === "aborted") return finishRetries();
		pendingFailure = undefined;
		if (message.stopReason !== "error" || message.content.length || !isRetryableAssistantError(message)) return;
		if (!/^(?:Connection error\.?: (?:write EPIPE|other side closed)|Claude Code upstream connection lost before a response)/i.test(message.errorMessage ?? "")) return;
		pendingFailure = message.timestamp;
		quietAttempts.add(message.timestamp);
	}

	// Pi prints every failed attempt in red. Any other failure Pi retries
	// becomes one dim line that keeps the start of the error; when every retry fails, Pi reports the
	// final error in red itself. That report isn't saved, and Pi skips retrying when retries are off,
	// so the dim line never claims a retry happened. Context overflows match the retry patterns but go
	// to compaction instead, so they stay red. The patch is undone at shutdown, so disabling clean-tui
	// and reloading leaves Pi's renderer as it was.
	const assistantMessagePrototype = AssistantMessageComponent.prototype as unknown as PatchableAssistantMessage;
	const renderAssistantMessage = (assistantMessagePrototype[unpatchedRenderKey] ??= assistantMessagePrototype.updateContent);
	const renderWithQuietRetries: PatchableAssistantMessage["updateContent"] = function (message, isStreaming) {
		renderAssistantMessage.call(this, message, isStreaming);
		if (!isRetryableAssistantError(message) || isContextOverflow(message)) return;
		if (message.content.some((part) => part.type === "toolCall")) return;
		const component = this as unknown as { contentContainer: Container; outputPad: number };
		// Only replace the line Pi drew for this error, in case a Pi update adds something after it.
		const errorLine = component.contentContainer.children.at(-1);
		if (!(errorLine instanceof Text) || !errorLine.render(1000).join("").includes("Error:")) return;
		component.contentContainer.removeChild(errorLine);
		// The Claude Code provider puts its relay's state and raw TLS error in brackets after what happened.
		const reason = (message.errorMessage ?? "").split("\n")[0].replace(/ \(status .*$/, "").replace(/^Claude Code upstream (?=\w)/, "");
		const text = `↻ ${reason.charAt(0).toUpperCase()}${reason.slice(1)}`;
		const padding = component.outputPad;
		component.contentContainer.addChild({
			render: (width) => [" ".repeat(Math.min(padding, width)) + mutedColor(truncateToWidth(text, Math.max(0, width - padding * 2), "…"))],
			invalidate() {},
		});
	};

	// A reply starts with a bullet, like Claude Code, so answers stand apart from tool summaries.
	// It's drawn two columns narrower to make room, lining the bullet up with tool bullets and the text with
	// tool summaries, and cached per frame so unchanged messages stay cheap.
	const renderAssistantLines = (assistantMessagePrototype[unpatchedLinesKey] ??= assistantMessagePrototype.render);
	const renderWithBullet: PatchableAssistantMessage["render"] = function (this: PatchableAssistantMessage, width) {
		if (this.lastMessage?.stopReason === "error" && !this.lastMessage.content.length && quietAttempts.has(this.lastMessage.timestamp)) return [];
		const hasText = this.lastMessage?.content.some((part) => part.type === "text" && part.text.trim());
		if (!hasText || width < 4) return renderAssistantLines.call(this, width);
		const lines = renderAssistantLines.call(this, width - 2);
		if (this.bulletedLines?.source === lines) return this.bulletedLines.lines;
		const firstText = lines.findIndex((line) => plainText(line).trim());
		const bulleted = lines.flatMap((line, index) => {
			if (index > 0 && lines[index - 1].includes(headingMark) && !plainText(line).trim()) return [];
			return [(index === firstText ? " ●" : "  ") + line.replace(headingMark, "")];
		});
		this.bulletedLines = { source: lines, lines: bulleted };
		return bulleted;
	};
	// A user message is one tinted line per line of text with a `❯` before it, like Claude Code's prompt,
	// instead of Pi's block with a blank tinted line above and below.
	const userMessagePrototype = UserMessageComponent.prototype as unknown as PatchableUserMessage;
	const renderUserLines = (userMessagePrototype[unpatchedUserLinesKey] ??= userMessagePrototype.render);
	let promptPrefix = (first: boolean, padding: string) => `${padding}${first ? "❯ " : "  "}`;
	const renderWithPrompt: PatchableUserMessage["render"] = function (this: PatchableUserMessage, width) {
		const markdown = this.children[0] as (Markdown & { paddingX: number; paddingY: number }) | undefined;
		const prefixWidth = this.outputPad + 2;
		if (!(markdown instanceof Markdown) || width <= prefixWidth + 1) return renderUserLines.call(this, width);
		if (markdown.paddingX !== 0 || markdown.paddingY !== 0) {
			markdown.paddingX = 0;
			markdown.paddingY = 0;
			markdown.invalidate();
		}
		const lines = renderUserLines.call(this, width - prefixWidth);
		if (this.promptLines?.source === lines) return this.promptLines.lines;
		// Pi marks the message with terminal zone codes at the start of its first line; keep them first.
		const prompted = lines.map((line, index) => {
			const zoneCodes = /^(?:\x1b\][^\x07]*\x07)*/.exec(line)?.[0] ?? "";
			return zoneCodes + promptPrefix(index === 0, " ".repeat(this.outputPad)) + line.slice(zoneCodes.length);
		});
		this.promptLines = { source: lines, lines: prompted };
		return prompted;
	};
	// A skill's `[skill] name` line loses the blank tinted line above and below it, like your messages.
	const skillMessagePrototype = SkillInvocationMessageComponent.prototype as unknown as PatchableSkillMessage;
	const updateSkillDisplay = (skillMessagePrototype[unpatchedSkillDisplayKey] ??= skillMessagePrototype.updateDisplay);
	const updateCompactSkillDisplay: PatchableSkillMessage["updateDisplay"] = function (this: PatchableSkillMessage) {
		this.paddingY = 0;
		updateSkillDisplay.call(this);
	};
	const nestedChanges = new Map<string, { change: FileChange; args: Record<string, unknown> }>();
	let active: Group | undefined;
	let assistantHasText = false;
	let toolsExpanded = () => false;

	function addCall(id: string, name: string, args: Record<string, unknown> | undefined, startedAt: number): Row {
		const existing = rows.get(id);
		// A streamed call's arguments fill in as they arrive.
		if (existing && args) existing.args = args;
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
			args: args ?? {},
			pending: true,
			failed: false,
			output: "",
			opened: false,
			nestedNames: [],
			runningNested: new Map(),
			fileChanges: [],
			openedChanges: new Set(),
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
				const row = addCall(part.id, part.name, part.arguments, message.timestamp);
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
					row.nestedNames = message.nestedCalls.calls.map((call) => activityOf(call.name, call.arguments));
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
		assistantMessagePrototype.updateContent = renderWithQuietRetries;
		assistantMessagePrototype.render = renderWithBullet;
		userMessagePrototype.render = renderWithPrompt;
		skillMessagePrototype.updateDisplay = updateCompactSkillDisplay;
		rows.clear();
		quietAttempts.clear();
		pendingFailure = undefined;
		if (ctx.mode === "tui") {
			const ui = ctx.ui;
			mutedColor = (text) => ui.theme.fg("muted", text);
			promptPrefix = (first, padding) => ui.theme.bg("userMessageBg", `${padding}${first ? `${ui.theme.fg("muted", "❯")} ` : "  "}`);
		}
		nestedChanges.clear();
		active = undefined;
		toolsExpanded = ctx.mode === "tui" ? ctx.ui.getToolsExpanded : () => false;
		for (const entry of ctx.sessionManager.buildContextEntries()) {
			if (entry.type === "message") {
				assistantHasText = false;
				trackRetry(entry.message);
				observeMessage(entry.message);
			} else if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "custom_message") {
				active = undefined;
			}
		}
		finishRetries();
	}

	pi.on("session_start", (_event, ctx) => restore(ctx));
	pi.on("session_tree", (_event, ctx) => restore(ctx));
	pi.on("session_compact", (_event, ctx) => restore(ctx));
	pi.on("session_shutdown", () => {
		rows.clear();
		nestedChanges.clear();
		assistantMessagePrototype.updateContent = renderAssistantMessage;
		assistantMessagePrototype.render = renderAssistantLines;
		userMessagePrototype.render = renderUserLines;
		skillMessagePrototype.updateDisplay = updateSkillDisplay;
	});

	// One timer per turn instead of one per tool group: "✻ Worked for 2m 3s · done 11:20 AM".
	let turnStartedAt: number | undefined;
	pi.on("agent_start", () => {
		turnStartedAt ??= Date.now();
	});
	pi.on("agent_settled", (event) => {
		finishRetries();
		if (turnStartedAt === undefined) return;
		const endedAt = Date.now();
		pi.appendEntry("clean-tui-turn", { durationMs: endedAt - turnStartedAt, endedAt, aborted: event.aborted });
		turnStartedAt = undefined;
	});
	pi.registerEntryRenderer<{ durationMs: number; endedAt: number; aborted: boolean }>("clean-tui-turn", (entry, _options, theme) => {
		const { durationMs, endedAt, aborted } = entry.data ?? { durationMs: 0, endedAt: Date.now(), aborted: false };
		const time = new Date(endedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
		const text = `✻ ${aborted ? "Stopped after" : "Worked for"} ${formatDuration(durationMs)} · done ${time}`;
		return new Text(theme.fg("muted", text), 1, 0);
	});
	pi.on("message_start", (event) => {
		assistantHasText = false;
		observeMessage(event.message);
	});
	pi.on("message_update", (event) => observeMessage(event.message));
	pi.on("message_end", (event) => {
		trackRetry(event.message);
		observeMessage(event.message);
	});
	pi.on("tool_execution_start", (event) => {
		if (event.parentToolCallId) {
			const row = rowOfNested(event.parentToolCallId);
			if (!row) return;
			row.nestedSeenLive = true;
			row.nestedNames.push(activityOf(event.toolName, event.args));
			row.runningNested.set(event.toolCallId, { name: event.toolName, args: event.args, startedAt: Date.now(), output: "" });
			if (isFileTool(event.toolName)) {
				const change = fileChangeFrom(event.toolName, event.args, { pending: true, failed: false });
				row.fileChanges.push(change);
				nestedChanges.set(event.toolCallId, { change, args: event.args });
			}
			redraw(row.group);
			return;
		}
		const row = addCall(event.toolCallId, event.toolName, event.args, Date.now());
		row.startedAt = Date.now();
		redraw(row.group);
	});
	// Pi hands a call's own output to its row; what a script's calls print only arrives here.
	pi.on("tool_execution_update", (event) => {
		const nested = rows.get(event.toolCallId.split("/")[0])?.runningNested.get(event.toolCallId);
		if (nested) nested.output = resultText(event.partialResult);
	});
	pi.on("tool_execution_end", (event) => {
		if (event.parentToolCallId) {
			const row = rowOfNested(event.parentToolCallId);
			row?.runningNested.delete(event.toolCallId);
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
			for (const call of row.group.calls) {
				call.openedChanges.clear();
				call.opened = false;
			}
		}
		return row.group.opened;
	}

	/** "Read 3 files, ran 2 commands, called web_search": what the group's hidden calls did, or are doing. */
	function describeCalls(calls: Row[], running: boolean): string {
		const counts = new Map<string, number>();
		const names = calls.flatMap((call) =>
			// A script's own calls say what it did; edits and writes are shown on their own.
				call.pending && describeWait(call.name, call.args) ? ["wait"] : call.name !== "codemode" ? [activityOf(call.name, call.args), ...call.nestedNames] : call.nestedNames.length ? call.nestedNames : ["script"],
		);
		// Listing folders is part of searching, and only named when nothing was searched.
		const searched = names.includes("grep") || names.includes("find");
		for (const name of names) {
			if (isFileTool(name)) continue;
			const counted = searched && (name === "find" || name === "ls") ? "grep" : name;
			counts.set(counted, (counts.get(counted) ?? 0) + 1);
		}
		function plural(count: number, noun: string): string {
			return `${count} ${noun}${count === 1 ? "" : "s"}`;
		}
		// [past tense, while running, noun]
		const verbs: Record<string, [string, string, string]> = {
			read: ["read", "reading", "file"],
			ls: ["listed", "listing", "folder"],
			bash: ["ran", "running", "command"],
			"shell edit": ["edited", "editing", "file"],
			script: ["ran", "running", "script"],
			subagent_start: ["started", "starting", "subagent"],
			subagent_send: ["sent", "sending", "subagent message"],
			subagent_stop: ["stopped", "stopping", "subagent"],
		};
		// One command is named, "ran git status"; several are only counted, since opening the group lists them.
		const commands = [...counts].filter(([name]) => name.startsWith("bash:"));
		const commandCount = commands.reduce((total, [, count]) => total + count, 0);
		const commandPhrase = `${running ? "running" : "ran"} ${commandCount === 1 ? commands[0][0].slice(5) : plural(commandCount, "command")}`;
		const firstCommand = commands[0]?.[0];
		const phrases = [...counts].flatMap(([name, count]) => {
			if (name.startsWith("bash:")) return name === firstCommand ? [commandPhrase] : [];
			if (name === "wait") return ["waiting"];
			if (name === "grep") return [`${running ? "searching" : "searched"}${count > 1 ? ` ${count} times` : running ? "" : " once"}`];
			const verb = verbs[name];
			// Starts and stops have no row of their own, so the summary says which subagents.
			const names = name === "subagent_start" || name === "subagent_stop" ? calls.filter((call) => call.name === name).map((call) => call.args?.name).filter(Boolean) : [];
			if (verb) return [`${running ? verb[1] : verb[0]} ${plural(count, verb[2])}${names.length ? ` (${names.join(", ")})` : ""}`];
			const called = running ? "calling" : "called";
			return [count === 1 ? `${called} ${name}` : `${called} ${name} ${count} times`];
		});
		const text = phrases.join(", ");
		if (!text) return "";
		return text.charAt(0).toUpperCase() + text.slice(1) + (running ? "…" : "");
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
				// The summary sits under any file changes made before the first other call, in the order they happened.
				const owner = row.group.calls.find((call) => !isFileTool(call.name)) === row;
				const pinned = subagentMessage(name, args) !== undefined;
				let drawnChanges = new WeakMap<FileChange, { key: string; lines: string[]; shortened: boolean }>();
				let drawnCalls = new WeakMap<Row, { key: unknown[]; lines: string[] }>();
				/** Which lines of the last frame hold a call or change that a click opens or closes. */
				let clickable: { start: number; end: number; toggle: () => void }[] = [];
				/** How many lines of the last frame come before Pi's own renderer. */
				let summaryLines = 0;
				function pad(width: number): number {
					return Math.min(context.outputPad, Math.floor(width / 2));
				}

				/** The group's one summary line, drawn by its first call; groups of only edits and writes have none. */
				function groupSummary(): string | undefined {
					if (!owner) return undefined;
					const calls = row.group.calls;
					const activity = describeCalls(calls, calls.some((call) => call.pending));
					if (!activity) return undefined;
					const failed = calls.filter((call) => call.failed).length;
					const done = calls.filter((call) => !call.pending).length;
					const progress = done && done < calls.length ? ` · ${done} of ${calls.length} done` : "";
					// Failed calls are often a search without matches, so red waits for the opened list.
					return theme.fg("muted", activity + progress + (failed ? ` · ${failed} failed` : ""));
				}

				/** A line of the opened group, on a background from edge to edge that shows where the group ends. */
				function panelLine(line: string, width: number): string {
					const fitted = truncateToWidth(line, width, "");
					const filled = fitted + " ".repeat(Math.max(0, width - visibleWidth(fitted)));
					// Cutting a line resets its colors, which would end the background early.
					return theme.bg("toolPendingBg", filled.replace(/\x1b\[(?:0|49)?m/g, (reset) => reset + theme.getBgAnsi("toolPendingBg")));
				}

				/** One call in an opened group: `● Bash(git status)` on one line, or all of the call and its output once clicked. */
				function renderListedCall(call: Row, width: number): string[] {
					const indent = " ".repeat(pad(width) + 2);
					const textWidth = Math.max(1, width - indent.length - 2 - pad(width));
					const { tool, detail } = call.name === "codemode" && call.nestedNames.length
						? { tool: "Script", detail: describeCalls([call], call.pending) }
						: describeCall(call.name, call.args, context.cwd);
					const dot = theme.fg(call.pending ? "muted" : call.failed ? "error" : "success", "●");
					const elapsed = call.pending ? theme.fg("muted", elapsedPrefix(call)) : "";
					const title = `${elapsed}${theme.bold(tool)}${detail ? `(${plainLines(detail).join(" ")})` : ""}`;
					if (!call.opened) return [panelLine(`${indent}${dot} ${truncateToWidth(title, textWidth, theme.fg("muted", "…"))}`, width)];

					const source = call.name === "bash" ? call.args.command : call.name === "codemode" ? call.args.code : undefined;
					const input = typeof source === "string"
						? highlightCode(plainLines(source).join("\n"), call.name === "bash" ? "bash" : "javascript")
						: Object.entries(call.args)
								.filter(([key]) => key !== "path" && key !== "file_path")
								.flatMap(([key, value]) => plainLines(`${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`));
					const lines = [...wrapTextWithAnsi(typeof source === "string" ? elapsed + theme.bold(tool) : title, textWidth), ...input.flatMap((line) => wrapTextWithAnsi(line, textWidth))]
						.map((line, index) => `${indent}${index === 0 ? dot : " "} ${line}`);
					const output = plainLines(call.output || (call.pending ? redirectedLog(call)?.text || "No output yet" : "Done"))
						.flatMap((line) => wrapTextWithAnsi(line, Math.max(1, textWidth - 3)))
						.map((line, index) => `${indent}  ${index === 0 ? theme.fg("muted", "⎿") : " "}  ${theme.fg("muted", line)}`);
					return lines.concat(output).map((line) => panelLine(line, width));
				}

				/** While the group runs, what its latest running call is doing and the end of its output, shown under the summary. */
				function runningDetail(): string[] {
					const running = row.group.calls.findLast((call) => call.pending);
					if (!running) return [];
					const call = [...running.runningNested.values()].at(-1) ?? running;
					const { tool, detail } = describeCall(call.name, call.args, context.cwd);
					const elapsed = elapsedPrefix(call);
					const lines = [elapsed + (describeWait(call.name, call.args) ?? (call.name === "bash" ? `$ ${detail}` : detail || tool)).replace(/\s+/g, " ")];
					if (call.name !== "bash") return lines;
					const log = call.output.trim() ? undefined : redirectedLog(call);
					if (log) lines.push(`Output goes to ${displayPath(log.path, context.cwd)}`);
					const output = plainLines(log?.text ?? call.output).filter((line) => line.trim()).slice(-liveOutputLimit);
					if (output.length) lines.push(...output);
					else if (elapsed) lines.push("No output yet");
					return lines;
				}

				/** `shortened` says whether lines or parts of them were left out, which `inFull` shows. */
				function renderFileChange(change: FileChange, width: number, opened: boolean, inFull: boolean): { lines: string[]; shortened: boolean } {
					let shortened = false;
					const padding = " ".repeat(pad(width));
					function fit(line: string): string {
						return padding + truncateToWidth(line, width - padding.length * 2, theme.fg("muted", "…"));
					}
					const path = !change.path
						? theme.fg("muted", "path not recorded")
						: theme.fg("accent", displayPath(change.path, context.cwd));
					const diffLines = change.diff?.split("\n") ?? [];
					const added = diffLines.filter((line) => line.startsWith("+")).length;
					const removed = diffLines.filter((line) => line.startsWith("-")).length;
					const dot = change.pending ? theme.fg("muted", "●") : change.failed ? theme.fg("error", "●") : theme.fg("success", "●");
					const title = theme.bold(change.tool === "edit" ? "Update" : "Write");
					const lines = [fit(`${dot} ${title}(${path})`)];
					function result(text: string): void {
						lines.push(fit(`  ${theme.fg("muted", "⎿")}  ${text}`));
					}
					function count(amount: number, what: string): string {
						return `${what} ${amount} line${amount === 1 ? "" : "s"}`;
					}
					if (change.failed) {
						const errorLines = change.error?.split("\n") ?? [];
						result(theme.fg("error", errorLines[0] ?? "Failed"));
						if (opened) lines.push(...errorLines.slice(1).map((line) => fit(`     ${theme.fg("error", line)}`)));
						return { lines, shortened };
					}
					if (change.writtenLines !== undefined) result(count(change.writtenLines, "Wrote"));
					function moreLines(hidden: number): void {
						shortened = true;
						lines.push(fit(theme.fg("muted", `     … +${hidden} line${hidden === 1 ? "" : "s"} (click to show)`)));
					}
					// Code rows as Claude Code draws them: a grey gutter, highlighted code wrapped under itself, and a
					// green or red background behind added and removed lines from the gutter to the right edge.
					const language = getLanguageFromPath(change.path);
					function codeRows(gutter: string, code: string, background?: "toolSuccessBg" | "toolErrorBg"): string[] {
						const rowWidth = Math.max(1, width - padding.length * 2 - 5);
						const codeWidth = Math.max(1, rowWidth - visibleWidth(gutter));
						const wrapped = code ? wrapTextWithAnsi(code, codeWidth) : [""];
						return wrapped.map((part, index) => {
							const row = `${theme.fg("muted", index === 0 ? gutter : " ".repeat(visibleWidth(gutter)))}${part}`;
							// A marked word can wrap, so return to the row's colors before filling the rest of it.
							const filled = `${row}${background ? theme.getBgAnsi(background) : ""}\x1b[39m${" ".repeat(Math.max(0, rowWidth - visibleWidth(row)))}`;
							// Very narrow terminals can't fit the indent and gutter, so cut the row at the edge.
							return truncateToWidth(`${padding}     ${background ? theme.bg(background, filled) : row}`, width);
						});
					}
					/** Highlight lines together so the highlighter sees some context, or one by one if that changes the line count. */
					function highlightLines(codeLines: string[]): string[] {
						// Pi colors a file of unknown language as one green block; plain text reads better on the line backgrounds.
						if (!language) return codeLines;
						const together = highlightCode(codeLines.join("\n"), language);
						return together.length === codeLines.length ? together : codeLines.map((line) => highlightCode(line, language)[0] ?? line);
					}
					if (change.writtenContent !== undefined && !change.pending) {
						const writtenLines = change.writtenContent.replace(/\n$/, "").replace(/\t/g, "   ").split("\n");
						const shown = highlightLines(inFull ? writtenLines : writtenLines.slice(0, writePreviewLimit));
						const numberWidth = String(shown.length).length;
						shown.forEach((code, index) => lines.push(...codeRows(`${String(index + 1).padStart(numberWidth)} `, code)));
						if (writtenLines.length > shown.length) moreLines(writtenLines.length - shown.length);
					}
					else if (change.diff) {
						const parts = [added ? count(added, "Added") : "", removed ? count(removed, "removed") : ""].filter(Boolean);
						result((parts.join(", ") || "Changed whitespace").replace(/^r/, "R"));
					}
					if (!change.diff) return { lines, shortened };
					// Pi's diff lines are `+12 code`, `-12 code`, ` 12 code` or a `...` gap; a diff rebuilt after resume has
					// no numbers, `+ code`, so its indentation must not be read as number padding.
					// Pi numbers unchanged lines by the old file; the new file's numbers run on from the added lines.
					let lineShift = 0;
					const parsedDiff = diffLines.map((line) => {
						const match = change.numbered ? /^([+\- ])\s*(\d+) (.*)$/.exec(line) : /^([+\- ]) (.*)$/.exec(line);
						if (!match || line.trim() === "...") return { sign: "", number: "", code: undefined, gap: line.trim() };
						if (match[1] === "+") lineShift++;
						else if (match[1] === "-") lineShift--;
						return change.numbered
							? { sign: match[1], number: match[1] === " " ? String(Number(match[2]) + lineShift) : match[2], code: match[3].replace(/\t/g, "   "), gap: "" }
							: { sign: match[1], number: "", code: match[2].replace(/\t/g, "   "), gap: "" };
					});
					// The numbers already say the diff is an excerpt, so only gaps between its parts are shown.
					if (parsedDiff[0]?.gap === "...") parsedDiff.shift();
					if (parsedDiff.at(-1)?.gap === "...") parsedDiff.pop();
					const shownDiff = inFull ? parsedDiff : parsedDiff.slice(0, diffLineLimit);
					// When lines are replaced one for one, the words that differ are marked in each.
					const marks = new Map<(typeof parsedDiff)[number], Range[]>();
					for (let start = 0; start < shownDiff.length; start++) {
						if (parsedDiff[start].sign !== "-") continue;
						let added = start;
						while (parsedDiff[added]?.sign === "-") added++;
						let end = added;
						while (parsedDiff[end]?.sign === "+") end++;
						const count = added - start;
						for (let index = 0; end - added === count && index < count; index++) {
							const [before, after] = [parsedDiff[start + index], parsedDiff[added + index]];
							const changed = changedWords(before.code ?? "", after.code ?? "");
							marks.set(before, changed.removed);
							marks.set(after, changed.added);
						}
						start = end - 1;
					}
					const codeLines = shownDiff.filter((line) => line.code !== undefined).map((line) => line.code as string);
					const highlighted = highlightLines(codeLines);
					const numberWidth = Math.max(0, ...shownDiff.map((line) => line.number.length));
					let codeIndex = 0;
					for (const line of shownDiff) {
						if (line.code === undefined) {
							lines.push(fit(`     ${theme.fg("muted", line.gap)}`));
							continue;
						}
						const code = highlighted[codeIndex++] ?? line.code;
						const background = line.sign === "+" ? "toolSuccessBg" : line.sign === "-" ? "toolErrorBg" : undefined;
						const gutter = `${line.number.padStart(numberWidth)} ${line.sign}`;
						const marked = background
							? markRanges(code, marks.get(line) ?? [], (text) => `${changedWordBackground[background]}${text}${theme.getBgAnsi(background)}`)
							: code;
						const rows = codeRows(gutter, marked, background);
						// Unchanged lines are there for orientation, so a long one gets a single row.
						if (!background && !inFull && rows.length > 1) {
							shortened = true;
							lines.push(fit(`     ${theme.fg("muted", gutter)}${code}`));
						} else lines.push(...rows);
					}
					if (parsedDiff.length > shownDiff.length) moreLines(parsedDiff.length - shownDiff.length);
					return { lines, shortened };
				}

				return new MouseRegion(
					{
						render(width) {
							const opened = visible(row);
							const lines: string[] = [];
							clickable = [];
							const listed = opened && !row.group.full;
							const summary = groupSummary();
							// Summaries line up with reply text, two columns in from the bullets.
							const summaryIndent = pad(width) + 2;
							if (summary && width > summaryIndent + 1) {
								// A running group gets a grey bullet, like a reply, so the current step stands out.
								const bullet = row.group.calls.some((call) => call.pending) ? theme.fg("muted", "●") + " " : "  ";
								lines.push(" ".repeat(pad(width)) + bullet + truncateToWidth(summary, width - summaryIndent - pad(width), theme.fg("muted", "…")));
								if (listed) {
									lines[0] = panelLine(lines[0], width);
									for (const call of row.group.calls) {
										if (isFileTool(call.name)) continue;
										// Wrapping long output is slow, so a call is drawn again only when what it shows changes.
										const key = [width, call.opened, call.pending, call.failed, call.args, call.output, call.nestedNames.length];
										let drawn = drawnCalls.get(call);
										if (!drawn || call.pending || drawn.key.some((value, index) => value !== key[index])) {
											drawn = { key, lines: renderListedCall(call, width) };
											drawnCalls.set(call, drawn);
										}
										clickable.push({ start: lines.length, end: lines.length + drawn.lines.length, toggle: () => (call.opened = !call.opened) });
										for (const line of drawn.lines) lines.push(line);
									}
								} else {
									for (const [index, detail] of runningDetail().entries()) {
										const line = `${index === 0 ? theme.fg("muted", "⎿") : " "}  ${theme.fg("dim", detail)}`;
										lines.push(" ".repeat(summaryIndent) + truncateToWidth(line, width - summaryIndent - pad(width), theme.fg("muted", "…")));
									}
								}
							}
							summaryLines = lines.length;
							// Ctrl+O shows every call in full through Pi's own renderers.
							if (opened && row.group.full) {
								lines.push(...content.render(width));
								return lines;
							}
							const changes = isFileTool(name)
								? [row.fileChanges[0] ?? fileChangeFrom(name, args as Record<string, unknown>, { pending: row.pending, failed: row.failed })]
								: row.fileChanges;
							if (pinned && !opened) lines.push(...content.render(width));
							for (const [index, change] of changes.entries()) {
								const inFull = row.openedChanges.has(index);
								// Separate each diff from whatever this row already shows: the summary, the script row or another diff.
								if (lines.length) lines.push("");
								// Highlighting is slow and Pi redraws every frame while a reply streams, so a change is drawn
								// again only when what it shows, the width or the open state changes.
								const key = JSON.stringify([width, opened, inFull, change.pending, change.failed, change.error, change.path, change.diff, change.writtenContent?.length]);
								let drawn = drawnChanges.get(change);
								if (drawn?.key !== key) {
									drawn = { key, ...renderFileChange(change, width, opened, inFull) };
									drawnChanges.set(change, drawn);
								}
								if (drawn.shortened || inFull) {
									const toggle = () => row.openedChanges.delete(index) || row.openedChanges.add(index);
									clickable.push({ start: lines.length, end: lines.length + drawn.lines.length, toggle });
								}
								lines.push(...drawn.lines);
							}
							return lines;
						},
						invalidate() {
							content.invalidate();
							// A theme change recolors everything.
							drawnChanges = new WeakMap();
							drawnCalls = new WeakMap();
						},
						handleMouse(event) {
							if (summaryLines && event.y === 0) return undefined;
							const y = event.y - summaryLines;
							const height = event.height - summaryLines;
							// Pi's own renderer is only on screen with Ctrl+O.
							if (!visible(row) || !row.group.full) return undefined;
							return content.handleMouse?.({ ...event, y, height });
						},
					},
					(event) => {
						if (event.type !== "click" || event.button !== "left") return undefined;
						const clicked = clickable.find(({ start, end }) => event.y >= start && event.y < end);
						if (clicked) {
							clicked.toggle();
							redraw(row.group);
							return { handled: true };
						}
						if (!groupSummary() || event.y !== 0) return undefined;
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
				row.output = resultText(result) || (result.content?.some((part) => part.type === "image") ? "Image" : "");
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
					render: (width) => {
						const inProgress = options.isPartial && !builtInTools.has(name);
						// Otherwise the output is in the opened group's list, under its call.
						return inProgress || (visible(row) && row.group.full) ? content.render(width) : [];
					},
					invalidate: () => content.invalidate(),
					handleMouse: (event) => content.handleMouse?.(event),
				};
			},
		};
	});

	pi.registerMarkdownTransformer((markdown, { isStreaming }) => sectionHeadings(markdown, isStreaming), { messageTypes: ["assistant"] });

	// The group resolver wraps the per-call compact renderer, preserving its detailed view and lifecycle.
	compactOutput(pi);
	footer(pi);
}
