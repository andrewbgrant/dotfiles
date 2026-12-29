import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Commands whose effect can't be taken back. This matches text only, so a script that runs one gets through. */
const destructivePatterns = [
	/\brm\b(?=[^;&|\n]*(\s-[a-z]*r|--recursive))(?=[^;&|\n]*(\s-[a-z]*f|--force))/i,
	/\bgit\s[^;&|\n]*\breset\s[^;&|\n]*--hard\b/,
	/\bgit\s[^;&|\n]*\bclean\s[^;&|\n]*(-[a-zA-Z]*f|--force)/,
	/\bgit\s[^;&|\n]*\bpush\s([^;&|\n]*\s)?(-[a-zA-Z]*f|--force|\+\S)/,
	/\bgit\s+(-C\s+\S+\s+)?restore\s/,
	// A branch name can't start with a dot, so ".", "./src" and ".github" are paths.
	/\bgit\s[^;&|\n]*\bcheckout\s([^;&|\n]*\s)?(--\s|\.|-[a-zA-Z]*f|--force)/,
	/\bgit\s[^;&|\n]*\bswitch\s([^;&|\n]*\s)?(-[a-zA-Z]*f|--force|--discard-changes)/,
	/\bgit\s[^;&|\n]*\bbranch\s([^;&|\n]*\s)?-[a-zA-Z]*D/,
	/\bgit\s[^;&|\n]*\bworktree\s+remove\s([^;&|\n]*\s)?(-f|--force)/,
	/\bfind\s[^;&|\n]*\s-delete\b/,
	/\bgit\s[^;&|\n]*\bstash\s+(drop|clear)\b/,
	/\bgh\s[^;&|\n]*\bpr\s+merge\b/,
];

/** Something inside /tmp or $TMPDIR, or a .playwright-cli folder. Anything the shell expands further, or "..", isn't matched. */
const scratchPath = /^(?!.*\.\.)["']?((\/private)?\/tmp\/[\w.*@+=\/-]*[\w*][\w.*@+=\/-]*|\$(TMPDIR|\{TMPDIR\})["']?\/[\w.*@+=\/-]*[\w*][\w.*@+=\/-]*|([\w.@+=\/~-]*\/)?\.playwright-cli\/?)["']?$/;

/** Drops each rm that only deletes scratch paths, so it isn't asked about. */
function withoutScratchDeletes(command: string): string {
	return command.replace(/(^|[;&|\n])\s*rm\s[^;&|\n]*/g, (rm, separator) => {
		const paths = rm.slice(separator.length).trim().split(/\s+/).slice(1).filter((word) => !word.startsWith("-") && !/^2>(\/dev\/null)?$/.test(word));
		return paths.length > 0 && paths.every((path) => scratchPath.test(path)) ? separator : rm;
	});
}

const isDestructive = (command: string) => destructivePatterns.some((pattern) => pattern.test(command));
const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)}…` : text);

/** A long command would push the choices off screen, so only its destructive parts are shown. */
function summary(command: string, checked: string): string {
	const lines = command.split("\n").length;
	if (lines <= 15 && command.length <= 1000) return command;
	const parts = checked.split(/[;&|\n]+/).filter(isDestructive).map((part) => clip(part.trim(), 200));
	// A match can span a line break, which leaves no single part to show.
	if (parts.length === 0) parts.push(clip(command.split("\n").slice(0, 8).join("\n"), 800));
	const more = parts.length > 8 ? `\n…and ${parts.length - 8} more` : "";
	return `${parts.slice(0, 8).join("\n")}${more}\n\n(part of a longer command: ${lines} lines, ${command.length} characters)`;
}

/** Pi runs every command without asking; this asks first for the ones that can't be undone. */
export default function confirmDestructiveExtension(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const command = String(event.input.command);
		const checked = withoutScratchDeletes(command);
		if (!isDestructive(checked)) return;
		// Subagents run in RPC mode, where nobody sees the question.
		if (ctx.mode !== "tui") {
			return { block: true, reason: "This command can't be undone and nobody is here to approve it. Report that it is needed instead." };
		}
		const choice = await ctx.ui.select(`This can't be undone:\n\n${summary(command, checked)}\n\nRun it?`, ["No", "Yes"]);
		if (choice !== "Yes") return { block: true, reason: "The user declined this command. Don't retry it another way." };
	});
}
