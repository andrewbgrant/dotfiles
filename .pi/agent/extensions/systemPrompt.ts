import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Registers a disposable editor for viewing Pi's current system prompt. */
export default function systemPromptExtension(pi: ExtensionAPI): void {
  pi.registerCommand("system-prompt", {
    description: "View Pi's current system prompt",
    handler: async (_args, ctx) => {
      await ctx.ui.editor(
        "System prompt (changes discarded)",
        ctx.getSystemPrompt(),
      );
    },
  });
}
