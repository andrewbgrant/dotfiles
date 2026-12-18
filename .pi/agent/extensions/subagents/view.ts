import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { AssistantMessageComponent, getMarkdownTheme, UserMessageComponent, type Theme } from "@earendil-works/pi-coding-agent";
import { Input, matchesKey, truncateToWidth, type Component, type Focusable, type TUI } from "@earendil-works/pi-tui";
import type { Subagent } from "./index.ts";

type ViewOptions = {
	tui: TUI;
	theme: Theme;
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
				const label = ` ${dot} ${subagent.name} `;
				return subagent === this.selected ? theme.bg("selectedBg", theme.bold(label)) : theme.fg("muted", label);
			})
			.join(" ");
		const activity = `${theme.fg("muted", this.options.describeActivity(this.selected))} ${theme.fg("dim", `· ${this.selected.task.replace(/\s+/g, " ")}`)}`;
		const rule = theme.fg("borderMuted", "─".repeat(width));

		const transcript = this.transcript(this.selected, width);
		const bodyHeight = Math.max(1, height - chromeLineCount);
		this.scrollOffset = Math.min(this.scrollOffset, Math.max(0, transcript.length - bodyHeight));
		const end = transcript.length - this.scrollOffset;
		const body = transcript.slice(Math.max(0, end - bodyHeight), end);
		const padding = Array.from({ length: bodyHeight - body.length }, () => "");

		const scrolled = this.scrollOffset > 0 ? ` · ${this.scrollOffset} lines up` : "";
		const help = theme.fg("dim", `enter send · tab switch · pgup/pgdn scroll${scrolled} · esc back`);
		return [fit(tabs), fit(activity), rule, ...padding, ...body.map(fit), rule, ...this.input.render(width), fit(help)].slice(0, height);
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
				lines.push(...rendered);
			} else if (message.role === "assistant") {
				// Tool call states change until their results arrive, so only the message text is cached.
				let rendered = isStreaming ? undefined : this.renderedMessages.get(message);
				if (!rendered) {
					rendered = new AssistantMessageComponent(message, true, markdownTheme, "", 1).render(width);
					if (!isStreaming) this.renderedMessages.set(message, rendered);
				}
				lines.push(...rendered);
				for (const part of message.content) {
					if (part.type !== "toolCall") continue;
					const marker = failedCalls.has(part.id) ? theme.fg("error", "✗ ") : finishedCalls.has(part.id) ? "" : theme.fg("muted", "· ");
					lines.push(` ${marker}${theme.fg("muted", part.name)} ${describeArguments(part.arguments)}`);
				}
			}
		}
		return lines;
	}
}

/** The argument that says what a call does: its path, command, pattern, query or script. */
function describeArguments(args: Record<string, unknown> | undefined): string {
	const code = typeof args?.code === "string" ? args.code.split("\n").find((line) => line.trim() && !line.trim().startsWith("//")) : undefined;
	const value = args?.path ?? args?.file_path ?? args?.command ?? args?.pattern ?? args?.query ?? args?.url ?? code ?? "";
	return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}
