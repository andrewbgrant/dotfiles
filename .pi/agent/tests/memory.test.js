import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { resolve } from "node:path";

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
