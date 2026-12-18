import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Both providers expose the same Claude model IDs, so switching billing is just
// swapping the provider half of `provider/modelId`.
const subscriptionProvider = "claude-code";
const apiProvider = "anthropic";

type Mode = "sub" | "api";

export default function (pi: ExtensionAPI) {
  async function switchTo(mode: Mode, ctx: ExtensionContext) {
    const current = ctx.model;
    if (!current || (current.provider !== subscriptionProvider && current.provider !== apiProvider)) {
      ctx.ui.notify("Current model isn't a Claude model; pick one with /model first.", "warning");
      return;
    }
    const target = mode === "api" ? apiProvider : subscriptionProvider;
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
    // setModel returns false without configured auth, and throws when the auth it finds can't be used.
    let failure: string | undefined;
    const switched = await pi.setModel(model).catch((error) => {
      failure = error instanceof Error ? error.message : String(error);
      return false;
    });
    if (!switched) {
      const hint = target === apiProvider ? "Run /login anthropic and paste your API key." : "Run `claude auth login` in a shell.";
      ctx.ui.notify(`No auth for ${target}${failure ? ` (${failure})` : ""}. ${hint}`, "error");
      return;
    }
    pi.setThinkingLevel(thinking);
    ctx.ui.notify(`Now billing ${model.id} to ${target === apiProvider ? "API credits" : "your Claude subscription"}.`, "info");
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
        const subscription = `Claude subscription${provider === subscriptionProvider ? " (current)" : ""}`;
        const apiCredits = `API credits${provider === apiProvider ? " (current)" : ""}`;
        const choice = await ctx.ui.select("Bill Claude to:", [subscription, apiCredits]);
        if (choice === subscription && provider !== subscriptionProvider) return switchTo("sub", ctx);
        if (choice === apiCredits && provider !== apiProvider) return switchTo("api", ctx);
        return;
      }
      if (arg === "sub" || arg === "api") return switchTo(arg, ctx);
      ctx.ui.notify("Usage: /claude-billing [sub|api]", "error");
    },
  });
}
