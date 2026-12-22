import { spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { getMarkdownTheme, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, MouseRegion, Text, TruncatedText } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import SubagentView, { statusColors } from "./view.ts";

/**
 * Headless subagents: each one is a `pi --mode rpc` child process in the same folder, so nothing opens in
 * Rex. A widget above the editor lists them, Ctrl+\ or /agents opens a full-screen view of one to read and
 * type to, and every time a subagent finishes, its last reply reaches the orchestrator as a report message.
 * It then waits idle for follow-ups until the orchestrator stops it, which each report asks it to decide.
 * Subagents stop when this Pi session ends. The agent gets the subagent tools only after /subagents on, or
 * when you type the /skill: command of a skill that names subagent_start.
 */

type ReportDetails = { id: string; name: string; failed: boolean };

export type Subagent = {
	name: string;
	task: string;
	child: ChildProcess;
	status: "working" | "idle" | "exited";
	/** Finished messages in order, as the subagent's session holds them. */
	messages: AgentMessage[];
	/** The assistant message being streamed, rebuilt from RPC deltas. */
	streaming: AssistantMessage | undefined;
	/** Tool calls that have started and not finished, by id. */
	runningTools: Map<string, string>;
	toolCallCount: number;
	workingSince: number;
	cost: number;
	exitReason?: string;
	/** Prompt commands sent and not yet answered, so a refused prompt doesn't leave the subagent "working". */
	pendingPrompts: Set<string>;
};

const subagentTools = ["subagent_start", "subagent_send", "subagent_stop"];

const subagentRules = (name: string) => `You are subagent "${name}", started by another Pi agent (the orchestrator) to do one task. You run headless; the user can read your work and may type to you.

Do the task, then stop. Whenever you stop, your final message is delivered to the orchestrator as your report, and it sees nothing else of your work. So end with a complete, self-contained report: what you did, what you found, and anything left open, even when the answer is "nothing found". Put long material (findings, plans, diffs) in a file under /tmp and give its path. Messages from the orchestrator arrive as ordinary user messages.`;

export default function subagentsExtension(pi: ExtensionAPI): void {
	// Subagents run this extension too; they don't start subagents of their own.
	if (process.env.PI_SUBAGENT) return;

	const subagents = new Map<string, Subagent>();
	const changeListeners = new Set<() => void>();
	/** Reports queued for the orchestrator but not yet in its conversation; Esc clears Pi's queue without restoring them. */
	const undeliveredReports = new Map<string, { content: string; details: ReportDetails }>();
	let commandCount = 0;
	let widgetTimer: ReturnType<typeof setInterval> | undefined;
	let showWidget: (() => void) | undefined;

	/** The widget redraws on status changes and every second; the open viewer redraws on every token. */
	function changed(widgetToo = true): void {
		if (widgetToo) showWidget?.();
		for (const listener of changeListeners) listener();
	}

	function send(subagent: Subagent, command: Record<string, unknown>): void {
		if (subagent.status === "exited") throw new Error(`Subagent "${subagent.name}" has exited.`);
		subagent.child.stdin?.write(`${JSON.stringify(command)}\n`);
	}

	function prompt(subagent: Subagent, text: string): void {
		const id = `prompt-${++commandCount}`;
		subagent.pendingPrompts.add(id);
		// Pi steers a run that's still going and starts one otherwise, so a message sent as the subagent
		// finishes isn't left in a queue nothing reads.
		send(subagent, { id, type: "prompt", message: text, streamingBehavior: "steer" });
		if (subagent.status === "idle") {
			subagent.status = "working";
			subagent.workingSince = Date.now();
		}
		changed();
	}

	function report(subagent: Subagent, text: string, failed: boolean): void {
		const details: ReportDetails = { id: `report-${++commandCount}`, name: subagent.name, failed };
		const idleNote = subagent.status === "idle" ? " (now idle: call subagent_stop on it unless you have a follow-up for it)" : "";
		const content = `Report from subagent "${subagent.name}"${idleNote}:\n\n${text}`;
		undeliveredReports.set(details.id, { content, details });
		pi.sendMessage({ customType: "subagent-report", content, display: true, details }, { triggerTurn: true, deliverAs: "followUp" });
	}

	/** Applies one RPC event to the subagent's transcript and status. */
	function handleEvent(subagent: Subagent, event: Record<string, any>): void {
		if (event.type === "response") {
			if (!subagent.pendingPrompts.delete(event.id)) return;
			// A refused prompt (no auth, compaction running) or one an extension command handled starts no run.
			if (!event.success || event.data?.disposition === "handled") {
				if (subagent.status === "working" && subagent.pendingPrompts.size === 0) subagent.status = "idle";
				if (!event.success) report(subagent, `Couldn't take the message: ${event.error}`, true);
				changed();
			}
			return;
		}
		if (event.type === "extension_ui_request") {
			// Nobody can answer a dialog in a headless subagent, so decline it rather than leave it waiting.
			if (["select", "confirm", "input", "editor"].includes(event.method)) {
				send(subagent, { type: "extension_ui_response", id: event.id, cancelled: true });
			}
			return;
		}
		if (event.type === "message_start" && event.message.role === "assistant") {
			subagent.streaming = { ...event.message, content: [] };
		} else if (event.type === "message_update" && subagent.streaming) {
			const update = event.assistantMessageEvent;
			const content = subagent.streaming.content as any[];
			if (update.type === "text_start") content[update.contentIndex] = { type: "text", text: "" };
			else if (update.type === "text_delta") content[update.contentIndex].text += update.delta;
			else if (update.type === "thinking_start") content[update.contentIndex] = { type: "thinking", thinking: "" };
			else if (update.type === "thinking_delta") content[update.contentIndex].thinking += update.delta;
			else if (update.type === "toolcall_start") {
				content[update.contentIndex] = { type: "toolCall", id: update.id, name: update.toolName, arguments: {} };
			} else if (update.type === "toolcall_end") content[update.contentIndex] = update.toolCall;
			changed(false);
			return;
		} else if (event.type === "message_end") {
			subagent.messages.push(event.message);
			if (event.message.role === "assistant") {
				subagent.streaming = undefined;
				subagent.cost += event.message.usage?.cost?.total ?? 0;
			}
		} else if (event.type === "tool_execution_start") {
			subagent.runningTools.set(event.toolCallId, event.toolName);
			subagent.toolCallCount++;
		} else if (event.type === "tool_execution_end") {
			subagent.runningTools.delete(event.toolCallId);
		} else if (event.type === "agent_start" && subagent.status !== "working") {
			subagent.status = "working";
			subagent.workingSince = Date.now();
		} else if (event.type === "agent_settled") {
			subagent.status = "idle";
			subagent.runningTools.clear();
			const lastReply = subagent.messages.findLast((entry): entry is AssistantMessage => entry.role === "assistant");
			const replyText = lastReply?.content.filter((part) => part.type === "text").map((part) => part.text).join("\n").trim();
			if (event.aborted) report(subagent, `Stopped before finishing.${replyText ? `\n\nLast reply:\n${replyText}` : ""}`, true);
			else if (lastReply?.stopReason === "error") report(subagent, `Failed: ${lastReply.errorMessage ?? "unknown error"}`, true);
			else report(subagent, replyText || "(no reply text)", false);
		} else {
			return;
		}
		changed();
	}

	function start(name: string, task: string, ctx: ExtensionContext): Subagent {
		const model = ctx.model ? `${ctx.model.provider}/${ctx.model.id}:${pi.getThinkingLevel()}` : undefined;
		// The running Pi's own entry point, so subagents use the same install and version.
		const args = [process.argv[1], "--mode", "rpc", "--no-session", "--append-system-prompt", subagentRules(name)];
		if (model) args.push("--model", model);
		args.push(ctx.isProjectTrusted() ? "--approve" : "--no-approve");
		const child = spawn(process.execPath, args, {
			cwd: ctx.cwd,
			env: { ...process.env, PI_SUBAGENT: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		const subagent: Subagent = {
			name,
			task,
			child,
			status: "working",
			messages: [],
			streaming: undefined,
			runningTools: new Map(),
			toolCallCount: 0,
			workingSince: Date.now(),
			cost: 0,
			pendingPrompts: new Set(),
		};
		subagents.set(name, subagent);

		// RPC frames are split on LF only: JSON strings may contain U+2028, which line readers also split on.
		let pending = "";
		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (chunk: string) => {
			pending += chunk;
			for (let newline = pending.indexOf("\n"); newline !== -1; newline = pending.indexOf("\n")) {
				const line = pending.slice(0, newline).replace(/\r$/, "");
				pending = pending.slice(newline + 1);
				if (!line.trim()) continue;
				let event: Record<string, any>;
				try {
					event = JSON.parse(line);
				} catch {
					continue;
				}
				handleEvent(subagent, event);
			}
		});
		// Kept for the exit report; writing it to this terminal would garble the TUI.
		let stderrTail = "";
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (chunk: string) => {
			stderrTail = (stderrTail + chunk).slice(-2000);
		});
		child.on("error", (error) => {
			stderrTail += `\n${error.message}`;
		});
		// Writing to a child that just died fails here; its exit handler reports it.
		child.stdin?.on("error", (error) => {
			stderrTail += `\n${error.message}`;
		});
		child.on("exit", (code, signal) => {
			if (subagent.status === "exited") return;
			const wasStopped = subagent.exitReason !== undefined;
			subagent.status = "exited";
			subagent.exitReason ??= `exited with ${signal ?? `code ${code}`}`;
			if (!wasStopped) report(subagent, `The subagent process ${subagent.exitReason}.\n${stderrTail.trim()}`, true);
			changed();
		});

		prompt(subagent, task);
		return subagent;
	}

	function stop(subagent: Subagent, reason: string): void {
		if (subagent.status === "exited") return;
		subagent.exitReason = reason;
		// Events still in the pipe would report to a session that may already be gone, or under a reused name.
		subagent.child.stdout?.removeAllListeners("data");
		// Closing stdin asks Pi to shut down in order; the signal covers one stuck mid-run.
		subagent.child.stdin?.end();
		subagent.child.kill("SIGTERM");
	}

	function describeActivity(subagent: Subagent): string {
		if (subagent.status === "exited") return subagent.exitReason ?? "exited";
		const running = [...subagent.runningTools.values()];
		const seconds = Math.floor((Date.now() - subagent.workingSince) / 1000);
		const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
		const calls = `${subagent.toolCallCount} tool call${subagent.toolCallCount === 1 ? "" : "s"}`;
		if (subagent.status === "idle") return `idle · ${calls}`;
		return `working ${elapsed} · ${running.length ? `running ${running.join(", ")}` : calls}`;
	}

	pi.registerTool({
		name: "subagent_start",
		label: "Start subagent",
		defaultActive: false,
		description:
			"Start a headless subagent: another Pi agent working in this folder on its own task, in its own context. " +
			"Use it when the user asks for subagents, delegation or parallel work, or when part of the work needs a context of its own " +
			"(a long independent task, or a review that shouldn't be anchored on your read). Do small things yourself: a subagent repeats " +
			"lookups you've already done and costs several times as much. The subagent knows only its task, so include the goal, what is " +
			"already known or ruled out, files worth reading, rules it must work within, and what to report back. Start independent " +
			"subagents in the same turn so they run in parallel, and say who owns which files when they touch the same ones. Each " +
			"subagent's report arrives later as a message: end your turn instead of waiting or polling. Reports are claims; verify what matters.",
		parameters: Type.Object({
			name: Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,30}$", description: "Short unique name, such as scout or review-auth" }),
			task: Type.String({ minLength: 1, description: "The complete brief" }),
		}),
		async execute(_id, params, _signal, _onUpdate, ctx) {
			const existing = subagents.get(params.name);
			if (existing && existing.status !== "exited") throw new Error(`A subagent named "${params.name}" is already running.`);
			start(params.name, params.task, ctx);
			changed();
			return {
				content: [{ type: "text", text: `Started subagent "${params.name}". Its report will arrive as a message.` }],
				details: { name: params.name },
			};
		},
	});

	pi.registerTool({
		name: "subagent_send",
		label: "Message subagent",
		defaultActive: false,
		description:
			"Send a message to a running subagent: more detail, a correction, or a follow-up task. A working subagent sees it after " +
			"its current step; an idle one starts working on it. Its reply arrives as a report message.",
		parameters: Type.Object({
			name: Type.String(),
			message: Type.String({ minLength: 1 }),
		}),
		async execute(_id, params) {
			const subagent = subagents.get(params.name);
			if (!subagent || subagent.status === "exited") throw new Error(`No running subagent named "${params.name}".`);
			prompt(subagent, params.message);
			return { content: [{ type: "text", text: `Sent to "${params.name}".` }], details: { name: params.name } };
		},
	});

	pi.registerTool({
		name: "subagent_stop",
		label: "Stop subagent",
		defaultActive: false,
		description:
			"Stop a subagent. A finished one stays idle, ready for follow-ups, until you stop it, so decide each time a report arrives: " +
			"stop it in that turn unless you have more for it. Also stop one that's off track.",
		parameters: Type.Object({ name: Type.String() }),
		async execute(_id, params) {
			const subagent = subagents.get(params.name);
			if (!subagent) throw new Error(`No subagent named "${params.name}".`);
			stop(subagent, "stopped by the orchestrator");
			subagents.delete(params.name);
			changed();
			return { content: [{ type: "text", text: `Stopped "${params.name}".` }], details: { name: params.name } };
		},
	});

	// A report is delivered once it's in the conversation. One still queued when the user aborts the run
	// was dropped with Pi's queue, so it goes into the conversation for the next turn instead.
	pi.on("message_end", (event) => {
		const message = event.message as { role: string; customType?: string; details?: ReportDetails };
		if (message.role === "custom" && message.customType === "subagent-report" && message.details) undeliveredReports.delete(message.details.id);
	});
	pi.on("agent_settled", (event) => {
		if (!event.aborted) return;
		for (const { content, details } of undeliveredReports.values()) {
			pi.sendMessage({ customType: "subagent-report", content, display: true, details }, { triggerTurn: false });
		}
		undeliveredReports.clear();
	});

	pi.registerMessageRenderer<ReportDetails>("subagent-report", (entry, options, theme) => {
		const name = entry.details?.name ?? "subagent";
		const text = typeof entry.content === "string" ? entry.content : "";
		const body = text.replace(/^Report from subagent "[^"]*"[^\n]*:\n\n/, "");
		const label = theme.fg(entry.details?.failed ? "error" : "accent", theme.bold(`← ${name}`));
		// Like a tool call, a report is one line, its opening words, until a click or Ctrl+O opens it.
		const opening = body.trim().split("\n")[0].replace(/^#+ |\*\*|`/g, "");
		const collapsed = new TruncatedText(`${label} ${theme.fg("muted", opening)}`, options.outputPad, 0);
		const full = new Container();
		full.addChild(new Text(label, options.outputPad, 0));
		full.addChild(new Markdown(body, options.outputPad, 0, getMarkdownTheme()));
		let opened = options.expanded;
		return new MouseRegion({ render: (width) => (opened ? full : collapsed).render(width), invalidate: () => full.invalidate() }, (event) => {
			if (event.type !== "click" || event.button !== "left" || event.y !== 0) return undefined;
			opened = !opened;
			return { handled: true };
		});
	});

	function openView(ctx: ExtensionContext, name?: string): void {
		if (ctx.mode !== "tui") return;
		if (subagents.size === 0) {
			ctx.ui.notify("No subagents yet.", "info");
			return;
		}
		void ctx.ui.custom<void>(
			(tui, theme, _keybindings, done) => {
				const view = new SubagentView({
					tui,
					theme,
					cwd: ctx.cwd,
					subagents: () => [...subagents.values()],
					selectedName: name,
					describeActivity,
					sendMessage: (subagent, text) => prompt(subagent, text),
					close: () => done(undefined),
				});
				const listener = () => tui.requestRender();
				changeListeners.add(listener);
				view.dispose = () => changeListeners.delete(listener);
				return view;
			},
			{ overlay: true, overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left" } },
		);
	}

	pi.registerCommand("agents", {
		description: "View subagents and type to them: /agents [name]",
		getArgumentCompletions: (prefix) =>
			[...subagents.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ value: name, label: name })),
		handler: async (args, ctx) => openView(ctx, args.trim() || undefined),
	});
	pi.registerShortcut("ctrl+\\", { description: "View subagents", handler: (ctx) => openView(ctx) });

	pi.registerCommand("subagents", {
		description: "Let the agent start subagents in this session, or not: /subagents on|off",
		getArgumentCompletions: (prefix) =>
			["on", "off"].filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
		handler: async (args, ctx) => {
			const choice = args.trim();
			if (choice !== "on" && choice !== "off") {
				const current = pi.getActiveTools().includes("subagent_start") ? "on" : "off";
				ctx.ui.notify(`Subagents are ${current} in this session: /subagents on|off`, "info");
				return;
			}
			const enabled = choice === "on";
			if (!enabled) {
				for (const subagent of subagents.values()) stop(subagent, "stopped by /subagents off");
				subagents.clear();
				changed();
			}
			// Pi records the change in the transcript, so a resumed session or another branch keeps its own setting.
			const otherTools = pi.getActiveTools().filter((name) => !subagentTools.includes(name));
			pi.setActiveTools(enabled ? [...otherTools, ...subagentTools] : otherTools);
			ctx.ui.notify(enabled ? "Subagents on." : "Subagents off: the agent works alone in this session.", "info");
		},
	});

	// Typing a skill's command asks for its workflow, so a skill that names subagent_start (ship's review,
	// simplify's areas) turns subagents on for the session. Pi hasn't expanded the skill yet at this point.
	pi.on("input", async (event, ctx) => {
		const skillName = event.text.match(/^\/skill:([\w-]+)/)?.[1];
		if (!skillName || pi.getActiveTools().includes("subagent_start")) return;
		const skill = pi.getCommands().find((command) => command.name === `skill:${skillName}`);
		if (!skill) return;
		const instructions = await readFile(skill.sourceInfo.path, "utf8");
		if (!instructions.includes("subagent_start")) return;
		pi.setActiveTools([...pi.getActiveTools(), ...subagentTools]);
		ctx.ui.notify(`Subagents on: /skill:${skillName} uses them.`, "info");
	});

	// New subagents start on the orchestrator's provider; running ones switch through their own /claude-billing.
	pi.events.on("claude-billing", (mode) => {
		for (const subagent of subagents.values()) {
			if (subagent.status !== "exited") send(subagent, { type: "prompt", message: `/claude-billing ${mode}` });
		}
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const ui = ctx.ui;
		showWidget = () => {
			const theme = ui.theme;
			if (subagents.size === 0) {
				ui.setWidget("subagents", undefined);
				return;
			}
			// Pi caps widgets at 10 lines; keep the help line visible.
			const listed = [...subagents.values()].slice(0, 8);
			const nameWidth = Math.max(...listed.map((subagent) => subagent.name.length));
			const lines = listed.map(
				(subagent) =>
					`${theme.fg(statusColors[subagent.status], "●")} ${theme.bold(subagent.name.padEnd(nameWidth))}  ${theme.fg("muted", describeActivity(subagent))}`,
			);
			if (subagents.size > listed.length) lines.push(theme.fg("muted", `  … ${subagents.size - listed.length} more`));
			lines.push(theme.fg("dim", "ctrl+\\ to view and type to subagents"));
			ui.setWidget("subagents", lines, { placement: "aboveEditor" });
		};
		// Elapsed times tick while any subagent works.
		widgetTimer = setInterval(() => {
			if ([...subagents.values()].some((subagent) => subagent.status === "working")) showWidget?.();
		}, 1000);
		widgetTimer.unref?.();
	});

	pi.on("session_shutdown", () => {
		clearInterval(widgetTimer);
		showWidget = undefined;
		undeliveredReports.clear();
		for (const subagent of subagents.values()) stop(subagent, "stopped when the orchestrator closed");
		subagents.clear();
	});
}
