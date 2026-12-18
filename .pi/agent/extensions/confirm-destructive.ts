import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Commands whose effect can't be taken back. This matches text only, so a script that runs one gets through. */
const destructivePatterns = [
	/\brm\b(?=[^;&|\n]*(\s-[a-z]*r|--recursive))(?=[^;&|\n]*(\s-[a-z]*f|--force))/i,
	/\bgit\s[^;&|\n]*\breset\s[^;&|\n]*--hard\b/,
	/\bgit\s[^;&|\n]*\bclean\s[^;&|\n]*(-[a-zA-Z]*f|--force)/,
	/\bgit\s[^;&|\n]*\bpush\s([^;&|\n]*\s)?(-[a-zA-Z]*f|--force|\+\S)/,
	/\bgit\s+(-C\s+\S+\s+)?restore\s/,
	/\bgit\s[^;&|\n]*\bcheckout\s([^;&|\n]*\s)?--\s/,
	/\bgit\s[^;&|\n]*\bstash\s+(drop|clear)\b/,
	/\bgh\s[^;&|\n]*\bpr\s+merge\b/,
];

/** Pi runs every command without asking; this asks first for the ones that can't be undone. */
export default function confirmDestructiveExtension(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const command = String(event.input.command);
		if (!destructivePatterns.some((pattern) => pattern.test(command))) return;
		// Subagents run in RPC mode, where nobody sees the question.
		if (ctx.mode !== "tui") {
			return { block: true, reason: "This command can't be undone and nobody is here to approve it. Report that it is needed instead." };
		}
		const choice = await ctx.ui.select(`This can't be undone:\n\n${command}\n\nRun it?`, ["No", "Yes"]);
		if (choice !== "Yes") return { block: true, reason: "The user declined this command. Don't retry it another way." };
	});
}
