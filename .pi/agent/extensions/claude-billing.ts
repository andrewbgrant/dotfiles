import { FooterComponent, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

// Both providers expose the same Claude model IDs, so switching billing is just
// swapping the provider half of `provider/modelId`.
const SUB = "claude-code";
const API = "anthropic";

type Mode = "sub" | "api";

let label: string | undefined;

// setStatus() can only add a separate footer line, so patch the built-in footer to put the
// label right after the context usage. The original render lives on the prototype under a
// global symbol so /reload re-wraps the real one instead of stacking wrappers.
const ORIGINAL_RENDER = Symbol.for("claude-billing.footer-render");
const footer = FooterComponent.prototype as FooterComponent & { [ORIGINAL_RENDER]?: FooterComponent["render"] };
const originalRender = (footer[ORIGINAL_RENDER] ??= footer.render);
footer.render = function (width) {
  const lines = originalRender.call(this, width);
  // Line 1 is `stats<padding>model`; the padding is the only run of 2+ spaces.
  const insert = label && ` ${label}`;
  if (insert && lines[1]) {
    lines[1] = lines[1].replace(/ {2,}/, (pad) => (pad.length - insert.length >= 2 ? insert + pad.slice(insert.length) : pad));
  }
  return lines;
};

export default function (pi: ExtensionAPI) {
  function updateLabel(ctx: ExtensionContext) {
    const provider = ctx.model?.provider;
    label = provider === API ? "API credits" : provider === SUB ? "Claude sub" : undefined;
  }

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
    description: "Switch Claude between subscription (sub) and API key (api); no arg toggles",
    getArgumentCompletions: (prefix) =>
      ["sub", "api"].filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v })),
    handler: async (args, ctx) => {
      const arg = args.trim();
      if (arg === "") return switchTo(undefined, ctx);
      if (arg === "sub" || arg === "api") return switchTo(arg, ctx);
      ctx.ui.notify("Usage: /claude-billing [sub|api]", "error");
    },
  });

  pi.registerShortcut("ctrl+alt+b", {
    description: "Toggle Claude billing between subscription and API key",
    handler: (ctx) => switchTo(undefined, ctx),
  });

  pi.on("session_start", (_event, ctx) => updateLabel(ctx));
  pi.on("model_select", (_event, ctx) => updateLabel(ctx));
}
