import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

// Both providers expose the same Claude model IDs, so switching billing is just
// swapping the provider half of `provider/modelId`.
const subscriptionProvider = "claude-code";
const apiProvider = "anthropic";

type Mode = "sub" | "api";

/** Holds the last choice, which every new or resumed session starts with. */
const choiceFile = join(getAgentDir(), "claude-billing");

export default function (pi: ExtensionAPI) {
  let choice: Mode | undefined;

  /** Only a choice the user makes is saved, so an older open session can't overwrite it when it applies its own. */
  async function choose(mode: Mode, ctx: ExtensionContext) {
    if (!(await switchTo(mode, ctx))) return;
    writeFileSync(choiceFile, mode);
    // The subagents extension passes this on to the ones already running.
    pi.events.emit("claude-billing", mode);
  }

  /** Pi starts sessions on, and cycles to, models from either provider; the billing choice decides which one is used. */
  async function applyChoice(ctx: ExtensionContext) {
    const provider = ctx.model?.provider;
    if ((choice === "api" && provider === subscriptionProvider) || (choice === "sub" && provider === apiProvider)) await switchTo(choice, ctx);
  }

  pi.on("session_start", async (_event, ctx) => {
    // A subagent starts on the model its orchestrator gave it.
    if (process.env.PI_SUBAGENT || !existsSync(choiceFile)) return;
    choice = readFileSync(choiceFile, "utf8").trim() as Mode;
    await applyChoice(ctx);
  });
  pi.on("model_select", (_event, ctx) => applyChoice(ctx));

  /** Whether Claude is now billed to `mode`. */
  async function switchTo(mode: Mode, ctx: ExtensionContext): Promise<boolean> {
    const current = ctx.model;
    if (!current || (current.provider !== subscriptionProvider && current.provider !== apiProvider)) {
      ctx.ui.notify("Current model isn't a Claude model; pick one with /model first.", "warning");
      return false;
    }
    const target = mode === "api" ? apiProvider : subscriptionProvider;
    if (target === current.provider) {
      choice = mode;
      ctx.ui.notify(`Already using ${target}.`, "info");
      return true;
    }

    const model = ctx.modelRegistry.find(target, current.id);
    if (!model) {
      ctx.ui.notify(`${target} has no model "${current.id}", so it is still billed to ${current.provider === apiProvider ? "API credits" : "your Claude subscription"}.`, "error");
      return false;
    }
    // setModel can clamp the thinking level, so restore what the user had.
    const thinking = pi.getThinkingLevel();
    const previousChoice = choice;
    // Set first, so the model_select this causes isn't switched back.
    choice = mode;
    // setModel returns false without configured auth, and throws when the auth it finds can't be used.
    let failure: string | undefined;
    const switched = await pi.setModel(model).catch((error) => {
      failure = error instanceof Error ? error.message : String(error);
      return false;
    });
    if (!switched) {
      choice = previousChoice;
      const hint = target === apiProvider ? "Run /login anthropic and paste your API key." : "Run `claude auth login` in a shell.";
      ctx.ui.notify(`No auth for ${target}${failure ? ` (${failure})` : ""}. ${hint}`, "error");
      return false;
    }
    pi.setThinkingLevel(thinking);
    ctx.ui.notify(`Now billing ${model.id} to ${target === apiProvider ? "API credits" : "your Claude subscription"}.`, "info");
    return true;
  }

  pi.registerCommand("claude-billing", {
    description: "Show or switch Claude billing for this and later sessions: subscription (sub) or API key (api)",
    getArgumentCompletions: (prefix) =>
      ["sub", "api"].filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === "") {
        // Show which one is billing now, and switch if the other is picked.
        const provider = ctx.model?.provider;
        const subscription = `Claude subscription${provider === subscriptionProvider ? " (current)" : ""}`;
        const apiCredits = `API credits${provider === apiProvider ? " (current)" : ""}`;
        const picked = await ctx.ui.select("Bill Claude to:", [subscription, apiCredits]);
        if (picked === subscription) return choose("sub", ctx);
        if (picked === apiCredits) return choose("api", ctx);
        return;
      }
      if (arg === "sub" || arg === "api") return choose(arg, ctx);
      ctx.ui.notify("Usage: /claude-billing [sub|api]", "error");
    },
  });
}
