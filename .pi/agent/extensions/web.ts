import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The tools pi-web-access registers. */
const webTools = ["web_search", "source_check", "fetch_content", "get_search_content"];

export default function webExtension(pi: ExtensionAPI): void {
	pi.registerCommand("web", {
		description: "Let the agent search and fetch from the web in this session, or not: /web on|off",
		getArgumentCompletions: (prefix) =>
			["on", "off"].filter((value) => value.startsWith(prefix)).map((value) => ({ value, label: value })),
		handler: async (args, ctx) => {
			const choice = args.trim();
			if (choice !== "on" && choice !== "off") {
				const current = pi.getActiveTools().includes("web_search") ? "on" : "off";
				ctx.ui.notify(`Web access is ${current} in this session: /web on|off`, "info");
				return;
			}
			const enabled = choice === "on";
			// Pi records the change in the transcript, so a resumed session or another branch keeps its own setting.
			const otherTools = pi.getActiveTools().filter((name) => !webTools.includes(name));
			pi.setActiveTools(enabled ? [...otherTools, ...webTools] : otherTools);
			ctx.ui.notify(enabled ? "Web access on." : "Web access off: the agent can't search or fetch in this session.", "info");
		},
	});
}
