import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { loadExtensions } = await import(
  `${homedir()}/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js`
);

test("a memory update is one line until clicked", async () => {
  const result = await loadExtensions([resolve(import.meta.dir, "../extensions/memory.ts")], process.cwd());
  expect(result.errors).toEqual([]);
  const renderer = result.extensions[0].entryRenderers.get("memory-update");
  const theme = { fg: (_color, text) => text, bold: (text) => text };
  const entry = {
    id: "entry",
    data: {
      directory: "/memory",
      saved: [{ file: "plan.md", description: "the plan", content: "whole text", updated: true }],
      removed: ["old.md"],
    },
  };
  const draw = (expanded = false) => renderer(entry, { expanded }, theme);
  const textOf = (component) => component.render(80).map((line) => line.trimEnd()).join("\n");
  const click = { type: "click", button: "left", x: 2, y: 0, screenX: 2, screenY: 0, width: 80, height: 1 };

  const component = draw();
  expect(textOf(component)).toBe(" ● Memory(1 updated, 1 removed)");
  component.handleMouse(click);
  expect(textOf(component)).toContain("the plan");
  expect(textOf(draw())).toContain("the plan");
  component.handleMouse(click);
  expect(textOf(component)).toBe(" ● Memory(1 updated, 1 removed)");
  expect(textOf(draw(true))).toContain("whole text");
});

test("/memory opens the picked memory in the editor and updates the index", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "memory-"));
  const cwd = join(agentDir, "project");
  const directory = join(agentDir, "memory", `--${cwd.slice(1).replaceAll("/", "-")}--`);
  mkdirSync(directory, { recursive: true });
  mkdirSync(join(cwd, ".git"), { recursive: true });
  const memory = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\nfact\n`;
  writeFileSync(join(directory, "deploys.md"), memory("deploys", "old order"));
  writeFileSync(join(directory, "style.md"), memory("style", "short replies"));

  const { PI_CODING_AGENT_DIR, VISUAL } = process.env;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const result = await loadExtensions([resolve(import.meta.dir, "../extensions/memory.ts")], cwd);
    const calls = [];
    const tui = { stop: () => calls.push("stop"), start: () => calls.push("start"), requestRender() {} };
    const edit = (editor, title) => {
      process.env.VISUAL = editor;
      const ui = {
        select: async (_title, titles) => titles.find((option) => option.startsWith(title)),
        custom: (factory) => new Promise((done) => factory(tui, {}, {}, done)),
      };
      return result.extensions[0].commands.get("memory").handler("", { mode: "tui", cwd, ui });
    };
    const index = () => readFileSync(join(directory, "MEMORY.md"), "utf8");

    await edit("perl -pi -e s/old/new/", "deploys");
    expect(calls).toEqual(["stop", "start"]);
    expect(index()).toBe("- [deploys](deploys.md) — new order\n- [style](style.md) — short replies\n");

    await edit("cp /dev/null", "style");
    expect(readdirSync(directory).sort()).toEqual(["MEMORY.md", "deploys.md"]);
    expect(index()).toBe("- [deploys](deploys.md) — new order\n");
  } finally {
    for (const [name, value] of Object.entries({ PI_CODING_AGENT_DIR, VISUAL })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test.each([
  ["claude-code", "claude-haiku-5-5"],
  ["splash", "session-model"],
])("a %s session is curated by %s", async (provider, expected) => {
  const cwd = mkdtempSync(join(tmpdir(), "memory-"));
  const result = await loadExtensions([resolve(import.meta.dir, "../extensions/memory.ts")], cwd);
  const emit = async (name, event, ctx) => {
    for (const handler of result.extensions[0].handlers.get(name)) await handler(event, ctx);
  };
  const used = [];
  const modelRegistry = {
    find: (provider, id) => ({ provider, id }),
    hasConfiguredAuth: () => true,
    complete: async (model) => {
      used.push(model.id);
      return { stopReason: "stop", content: [{ type: "text", text: "{}" }] };
    },
  };
  const ctx = { cwd, hasUI: false, model: { provider, id: "session-model" }, modelRegistry };
  await emit("agent_end", { messages: [{ role: "user", content: "remember this" }] }, ctx);
  await emit("agent_settled", { aborted: false }, ctx);
  await emit("session_shutdown", { reason: "quit" }, ctx);
  expect(used).toEqual([expected]);
});
