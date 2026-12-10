import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Both providers expose the same Claude model IDs, so switching billing is just
// swapping the provider half of `provider/modelId`.
const SUB = "claude-code";
const API = "anthropic";

type Mode = "sub" | "api";

export default function (pi: ExtensionAPI) {
  async function switchTo(mode: Mode | undefined, ctx: ExtensionContext) {
    const current = ctx.model;
    if (!current || (current.provider !== SUB && current.provider !== API)) {
      ctx.ui.notify("Current model isn't a Claude model; pick one with /model first.", "warning");
      return;
    }
    const target = mode === "api" ? API : mode === "sub" ? SUB : current.provider === SUB ? API : SUB;
    if (target === current.provider) {
      ctx.ui.notify(`Already using ${target}.`, "info");
      return;
    }

    const model = ctx.modelRegistry.find(target, current.id);
    if (!model) {
      ctx.ui.notify(`${target} has no model "${current.id}".`, "error");
      return;
    }
    // setModel can clamp the thinking level, so restore what the user had.
    const thinking = pi.getThinkingLevel();
    if (!(await pi.setModel(model))) {
      const hint = target === API ? "Run /login anthropic and paste your API key." : "Run `claude auth login` in a shell.";
      ctx.ui.notify(`No auth for ${target}. ${hint}`, "error");
      return;
    }
    pi.setThinkingLevel(thinking);
    ctx.ui.notify(`Now billing ${model.id} to ${target === API ? "API credits" : "your Claude subscription"}.`, "info");
  }

  pi.registerCommand("claude-billing", {
    description: "Show or switch Claude billing: subscription (sub) or API key (api)",
    getArgumentCompletions: (prefix) =>
      ["sub", "api"].filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === "") {
        // Show which one is billing now, and switch if the other is picked.
        const provider = ctx.model?.provider;
        const subscription = `Claude subscription${provider === SUB ? " (current)" : ""}`;
        const apiCredits = `API credits${provider === API ? " (current)" : ""}`;
        const choice = await ctx.ui.select("Bill Claude to:", [subscription, apiCredits]);
        if (choice === subscription && provider !== SUB) return switchTo("sub", ctx);
        if (choice === apiCredits && provider !== API) return switchTo("api", ctx);
        return;
      }
      if (arg === "sub" || arg === "api") return switchTo(arg, ctx);
      ctx.ui.notify("Usage: /claude-billing [sub|api]", "error");
    },
  });

  pi.registerShortcut("ctrl+alt+b", {
    description: "Toggle Claude billing between subscription and API key",
    handler: (ctx) => switchTo(undefined, ctx),
  });
}
