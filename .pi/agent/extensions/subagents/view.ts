import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { AssistantMessageComponent, getMarkdownTheme, UserMessageComponent, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, type Component, type Focusable, type TUI } from "@earendil-works/pi-tui";
import { shownCommand } from "../clean-tui/commands.ts";
import { displayPath } from "../clean-tui/renderers.ts";
import type { Subagent } from "./index.ts";

export const statusColors: Record<Subagent["status"], ThemeColor> = { working: "accent", idle: "success", exited: "error" };

/** Tools that change things or run commands stand out from the ones that only look, which are blue. */
const toolColors: Record<string, ThemeColor> = { edit: "warning", write: "warning", bash: "success" };

type ViewOptions = {
	tui: TUI;
	theme: Theme;
	/** Paths inside this folder are shown relative to it. */
	cwd: string;
	subagents: () => Subagent[];
	selectedName: string | undefined;
	describeActivity: (subagent: Subagent) => string;
	sendMessage: (subagent: Subagent, text: string) => void;
	close: () => void;
};

/** Lines above and below the transcript: tabs, activity, two rules, the input and the key help. */
const chromeLineCount = 6;

/**
 * Full-screen view of one subagent's conversation, drawn with Pi's own message components, and an input
 * that types to it. Tab switches subagent, PgUp/PgDn scrolls, Esc returns to the orchestrator.
 */
export default class SubagentView implements Component, Focusable {
	private readonly options: ViewOptions;
	private readonly input = new Input();
	/** The subagent itself, not its name: one the orchestrator stops stays on screen, and typed text can't go to another. */
	private selected: Subagent;
	/** Lines scrolled up from the bottom of the transcript. */
	private scrollOffset = 0;
	/** Rendered lines of finished messages, which never change, for the current width. */
	private renderedMessages = new WeakMap<AgentMessage, string[]>();
	private renderedWidth = 0;
	dispose?: () => void;

	constructor(options: ViewOptions) {
		this.options = options;
		const subagents = options.subagents();
		this.selected = subagents.find((subagent) => subagent.name === options.selectedName) ?? subagents[0];
		this.input.onSubmit = (value) => {
			if (!value.trim() || this.selected.status === "exited") return;
			options.sendMessage(this.selected, value.trim());
			this.input.setValue("");
			this.scrollOffset = 0;
		};
	}

	get focused(): boolean {
		return this.input.focused;
	}

	set focused(value: boolean) {
		this.input.focused = value;
	}

	handleInput(data: string): void {
		const subagents = this.options.subagents();
		if (matchesKey(data, "escape")) {
			this.options.close();
			return;
		}
		if ((matchesKey(data, "tab") || matchesKey(data, "shift+tab")) && subagents.length > 0) {
			const step = matchesKey(data, "tab") ? 1 : -1;
			const index = subagents.indexOf(this.selected);
			this.selected = subagents[(index + step + subagents.length) % subagents.length];
			this.scrollOffset = 0;
		} else if (matchesKey(data, "pageUp")) {
			this.scrollOffset += Math.max(1, this.options.tui.terminal.rows - chromeLineCount - 2);
		} else if (matchesKey(data, "pageDown")) {
			this.scrollOffset = Math.max(0, this.scrollOffset - Math.max(1, this.options.tui.terminal.rows - chromeLineCount - 2));
		} else {
			this.input.handleInput(data);
		}
		this.options.tui.requestRender();
	}

	invalidate(): void {
		this.renderedMessages = new WeakMap();
		this.input.invalidate();
	}

	render(width: number): string[] {
		const { theme, tui } = this.options;
		if (width !== this.renderedWidth) {
			this.renderedMessages = new WeakMap();
			this.renderedWidth = width;
		}
		const height = tui.terminal.rows;
		const subagents = this.options.subagents();
		const fit = (line: string) => truncateToWidth(line, width, theme.fg("muted", "…"));

		const tabs = subagents
			.map((subagent) => {
				const dot = subagent.status === "working" ? "●" : subagent.status === "idle" ? "○" : "✗";
				const isSelected = subagent === this.selected;
				const name = isSelected ? theme.bold(subagent.name) : theme.fg("muted", subagent.name);
				const label = ` ${theme.fg(statusColors[subagent.status], dot)} ${name} `;
				return isSelected ? theme.bg("selectedBg", label) : label;
			})
			.join(" ");
		const [status, ...activityDetail] = this.options.describeActivity(this.selected).split(" ");
		const activity = ` ${theme.fg(statusColors[this.selected.status], status)} ${theme.fg("muted", activityDetail.join(" "))}`;
		const rule = theme.fg("accent", "─".repeat(width));

		const transcript = this.transcript(this.selected, width);
		const bodyHeight = Math.max(1, height - chromeLineCount);
		this.scrollOffset = Math.min(this.scrollOffset, Math.max(0, transcript.length - bodyHeight));
		const end = transcript.length - this.scrollOffset;
		const body = transcript.slice(Math.max(0, end - bodyHeight), end);
		const padding = Array.from({ length: bodyHeight - body.length }, () => "");

		const scrolled = this.scrollOffset > 0 ? ` · ${this.scrollOffset} lines up` : "";
		const keyHelp = (key: string, action: string) => `${theme.fg("accent", key)} ${theme.fg("dim", action)}`;
		const help = [keyHelp("enter", "send"), keyHelp("tab", "switch"), keyHelp("pgup/pgdn", `scroll${scrolled}`), keyHelp("esc", "back")].join(theme.fg("dim", " · "));
		return [fit(tabs), fit(activity), rule, ...body.map(fit), ...padding, rule, ...this.input.render(width), fit(help)].slice(0, height);
	}

	/** The subagent's conversation as Pi draws it, with each tool call on one line. */
	private transcript(subagent: Subagent, width: number): string[] {
		const { theme } = this.options;
		const markdownTheme = getMarkdownTheme();
		const failedCalls = new Set(
			subagent.messages.filter((message) => message.role === "toolResult" && message.isError).map((message: any) => message.toolCallId),
		);
		const finishedCalls = new Set(subagent.messages.filter((message) => message.role === "toolResult").map((message: any) => message.toolCallId));
		const lines: string[] = [];
		let followsCall = false;
		const messages: AgentMessage[] = subagent.streaming ? [...subagent.messages, subagent.streaming] : subagent.messages;
		for (const message of messages) {
			const isStreaming = message === subagent.streaming;
			if (message.role === "user") {
				let rendered = this.renderedMessages.get(message);
				if (!rendered) {
					const text = typeof message.content === "string" ? message.content : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
					rendered = new UserMessageComponent(text, markdownTheme, 1).render(width);
					this.renderedMessages.set(message, rendered);
				}
				if (lines.length) lines.push("");
				lines.push(...rendered);
				followsCall = false;
			} else if (message.role === "assistant") {
				// Tool call states change until their results arrive, so only the message text is cached.
				let rendered = isStreaming ? undefined : this.renderedMessages.get(message);
				if (!rendered) {
					rendered = new AssistantMessageComponent(message, true, markdownTheme, "", 1).render(width);
					if (!isStreaming) this.renderedMessages.set(message, rendered);
				}
				lines.push(...rendered);
				if (rendered.length) followsCall = false;
				for (const part of message.content) {
					if (part.type !== "toolCall") continue;
					// A run of calls is set apart from the message above it.
					if (!followsCall && lines.length) lines.push("");
					followsCall = true;
					const marker = failedCalls.has(part.id) ? theme.fg("error", "✗") : finishedCalls.has(part.id) ? theme.fg("success", "●") : theme.fg("muted", "●");
					const tool = theme.fg(toolColors[part.name] ?? "mdLink", part.name.padEnd(5));
					lines.push(` ${marker} ${tool} ${describeArguments(part.arguments, theme, this.options.cwd)}`);
				}
			}
		}
		return lines;
	}
}

/** The argument that says what a call does: its path (file name brightest), command, pattern, query or script. */
function describeArguments(args: Record<string, unknown> | undefined, theme: Theme, cwd: string): string {
	const path = args?.path ?? args?.file_path;
	if (typeof path === "string") {
		const shown = displayPath(path, cwd);
		const nameStart = shown.lastIndexOf("/") + 1;
		return theme.fg("dim", shown.slice(0, nameStart)) + theme.fg("text", shown.slice(nameStart));
	}
	if (typeof args?.command === "string") return theme.fg("muted", shownCommand(args.command));
	const code = typeof args?.code === "string" ? args.code.split("\n").find((line) => line.trim() && !line.trim().startsWith("//")) : undefined;
	const value = args?.pattern ?? args?.query ?? args?.url ?? code ?? "";
	return typeof value === "string" ? theme.fg("muted", value.replace(/\s+/g, " ").trim()) : "";
}
