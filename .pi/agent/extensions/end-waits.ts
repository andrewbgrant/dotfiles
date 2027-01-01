import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { waitIn } from "./clean-tui/commands.ts";

const run = promisify(execFile);
const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

type Process = { pid: number; parent: number; command: string };

async function processes(): Promise<Process[]> {
	const { stdout } = await run("ps", ["-axwwo", "pid=,ppid=,command="], { maxBuffer: 64 * 1024 * 1024 });
	return stdout.split("\n").flatMap((line) => {
		const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
		return match ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3]! }] : [];
	});
}

/** The shell running a command, if all it is doing right now is sleeping. */
async function sleepingShell(command: string): Promise<number | undefined> {
	const all = await processes();
	const firstLine = command.trim().split("\n")[0]!;
	const shell = all.find(({ parent, command: shown }) => parent === process.pid && shown.includes(firstLine));
	if (!shell) return undefined;
	// Bash turns into the last command it runs, so a lone `sleep 60` has no shell around it.
	if (/^sleep\s/.test(shell.command)) return shell.pid;
	const children = all.filter(({ parent }) => parent === shell.pid);
	return children.length === 1 && /^sleep\s/.test(children[0]!.command) ? shell.pid : undefined;
}

/** Ends a command that is only waiting when you send a message, so the agent answers now. Anything doing work runs on. */
export default function (pi: ExtensionAPI) {
	const waits = new Map<string, { command: string; ended: boolean }>();

	async function endWait(id: string): Promise<void> {
		// A loop is briefly busy with its check between sleeps, so look a few times.
		for (let attempt = 0; attempt < 10; attempt++) {
			const wait = waits.get(id);
			if (!wait || wait.ended) return;
			const pid = await sleepingShell(wait.command);
			if (pid && waits.has(id)) {
				wait.ended = true;
				// Stopped first, as Pi does, so the shell can't move on to its next command.
				process.kill(-pid, "SIGSTOP");
				process.kill(-pid, "SIGKILL");
				return;
			}
			await pause(300);
		}
	}

	pi.on("tool_execution_start", (event) => {
		if (event.toolName !== "bash" || event.parentToolCallId) return;
		const command = String(event.args.command);
		if (waitIn(command)) waits.set(event.toolCallId, { command, ended: false });
	});

	pi.on("input", (event) => {
		if (event.source !== "interactive" || event.streamingBehavior !== "steer") return;
		// If the wait finishes first there is nothing left to end, and the message goes out anyway.
		for (const id of waits.keys()) void endWait(id).catch(() => {});
	});

	pi.on("tool_result", (event) => {
		const wait = waits.get(event.toolCallId);
		waits.delete(event.toolCallId);
		if (!wait?.ended || !event.isError) return;
		const output = event.content.map((part) => (part.type === "text" ? part.text : "")).join("").replace(/(?:\(no output\))?\s*Command exited with code \d+$/, "");
		const note = "Stopped waiting because the user sent a message. What this was waiting for may not have finished, and the rest of the command did not run. Answer the user, then wait again if it is still needed.";
		return { content: [{ type: "text", text: output ? `${output}\n\n${note}` : note }], isError: false };
	});

	pi.on("tool_execution_end", (event) => {
		waits.delete(event.toolCallId);
	});
}
