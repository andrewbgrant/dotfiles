import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** These change what other people see. */
const affectsOthers = [/\bgit\s+(-C\s+\S+\s+)?push\s(.*\s)?(-[a-zA-Z]*f|--force|\+\S)/, /\bgh\s+pr\s+merge\b/];
const insideTemp = /^(\/private)?(\/tmp|\/var\/folders\/[^/]+\/[^/]+\/T)\/./;

/** Whether deleting this folder loses a whole repo, a top folder of the home folder, or part of the system. */
function isMajor(path: string, cwd: string): boolean {
	if (insideTemp.test(path)) return false;
	const home = homedir();
	if (!path.startsWith(`${home}/`) || dirname(path) === home || `${cwd}/`.startsWith(`${path}/`)) return true;
	// A worktree's .git is a file; its commits live in the main repo.
	const git = basename(path) === ".git" ? path : join(path, ".git");
	return existsSync(git) && statSync(git).isDirectory();
}

/** Drops heredoc text, such as a Python script or a file being written, unless a shell runs it. */
function withoutScriptText(command: string): string {
	return command.replace(/^(.*<<-?\s*(['"])(\w+)\2.*)\n[\s\S]*?\n\s*\3(?=\W|$)/gm, (all, opener) => (/(^|[\s|;&(])((ba|z)?sh|ssh)(\s|$)/.test(opener) ? all : opener));
}

/** The parts of a command to ask about. This reads the text only, so paths in variables and scripts get through. */
function dangerousParts(command: string, cwd: string): string[] {
	let folder: string | undefined = cwd;
	/** Where a word points, or undefined when a variable or command decides that. */
	function locate(word: string): string | undefined {
		const path = word.replace(/["'\\]/g, "").replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, homedir()).replace(/(^|\/)\.?\*$/, "$1.");
		if (/[$`]/.test(path) || (!path.startsWith("/") && !folder)) return undefined;
		return resolve(folder ?? "/", path);
	}
	// Quoted text and escaped line breaks stay in one part; redirects aren't paths to delete.
	const parts = withoutScriptText(command).replace(/\d?&?>{1,2}(&\d|\s*[^\s;&|)]+)/g, " ").match(/(?:"[^"\n]*"|'[^'\n]*'|\\[\s\S]|[^;&|\n])+/g) ?? [];
	return parts.map((part) => part.replace(/\\\n/g, " ").trim()).filter((part) => {
		if (affectsOthers.some((pattern) => pattern.test(part))) return true;
		const cd = part.match(/(?:^|[\s({])cd\s+([^\s)]+)/);
		if (cd) folder = locate(cd[1]!);
		const words = part.match(/(?:^|[\s'"(`/])rm\s+(.*)/)?.[1]!.replace(/[)}\s]+$/, "").match(/(?:"[^"]*"|'[^']*'|\\.|[^\s])+/g) ?? [];
		if (!words.some((word) => /^(-[a-zA-Z]*[rR]|--recursive)/.test(word))) return false;
		return words.some((word) => {
			const path = word.startsWith("-") ? undefined : locate(word);
			return path !== undefined && isMajor(path, cwd);
		});
	});
}

/** Pi runs every command without asking; this asks first for the few that do major harm or affect other people. */
export default function confirmDestructiveExtension(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const command = String(event.input.command);
		const found = dangerousParts(command, ctx.cwd);
		if (found.length === 0) return;
		// Subagents run in RPC mode, where nobody sees the question.
		if (ctx.mode !== "tui") {
			return { block: true, reason: "This command needs the user's approval and nobody is here to give it. Report that it is needed instead." };
		}
		// A long command would push the choices off screen, so only the parts in question are shown.
		const shown = found.slice(0, 8).map((part) => (part.length > 200 ? `${part.slice(0, 200)}…` : part));
		if (found.length > 8) shown.push(`…and ${found.length - 8} more`);
		if (found[0] !== command.trim()) shown.push("", "(part of a longer command)");
		const choice = await ctx.ui.select(`This is hard to undo:\n\n${shown.join("\n")}\n\nRun it?`, ["No", "Yes"]);
		if (choice !== "Yes") return { block: true, reason: "The user declined this command. Don't retry it another way." };
	});
}
