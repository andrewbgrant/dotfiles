import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const core = `${homedir()}/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/core`;
const { loadExtensions, createExtensionRuntime } = await import(`${core}/extensions/loader.js`);
const { SessionManager } = await import(`${core}/session-manager.js`);

async function harness(choice) {
  const cwd = mkdtempSync(join(tmpdir(), "revert-"));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const path = (name) => join(cwd, name);
  git("init", "-q");
  writeFileSync(path("a.txt"), "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n");
  git("add", "a.txt");

  const session = SessionManager.inMemory(cwd);
  const runtime = createExtensionRuntime();
  runtime.appendEntry = (type, data) => session.appendCustomEntry(type, data);
  const result = await loadExtensions([resolve(import.meta.dir, "../extensions/revert.ts")], cwd, undefined, runtime);
  expect(result.errors).toEqual([]);
  const prompts = [];
  const ctx = {
    hasUI: true,
    sessionManager: session,
    ui: {
      select: async (title) => { prompts.push(title); return choice; },
    },
  };
  const event = async (name, data = {}) => {
    for (const handler of result.extensions[0].handlers.get(name) ?? []) await handler(data, ctx);
  };

  await event("before_agent_start");
  const beforePrompt = session.getLeafId();
  session.appendMessage({ role: "user", content: "change things", timestamp: 1 });
  writeFileSync(path("a.txt"), readFileSync(path("a.txt"), "utf8").replace("two", "TWO"));
  writeFileSync(path("new.txt"), "new\n");
  await event("turn_end", { toolResults: [{}] });

  return {
    path, git, prompts, event,
    session, beforePrompt,
    goBack: async (targetId = beforePrompt, label) => {
      const oldLeafId = session.getLeafId();
      await event("session_before_tree", { preparation: { targetId, oldLeafId, label } });
      session.branch(targetId);
      await event("session_tree", { oldLeafId, newLeafId: targetId });
    },
  };
}

test("reverting restores edited files, removes new ones and keeps later edits", async () => {
  const h = await harness("Revert changes");
  const staged = h.git("diff", "--cached");
  writeFileSync(h.path("a.txt"), readFileSync(h.path("a.txt"), "utf8").replace("eight", "mine"));
  await h.goBack();
  expect(h.prompts[0]).toContain("a.txt\nnew.txt");
  expect(readFileSync(h.path("a.txt"), "utf8")).toBe("one\ntwo\nthree\nfour\nfive\nsix\nseven\nmine\n");
  expect(existsSync(h.path("new.txt"))).toBe(false);
  expect(h.git("diff", "--cached")).toBe(staged);
});

test("keeping or dismissing leaves files alone", async () => {
  for (const choice of ["Keep changes", undefined]) {
    const h = await harness(choice);
    await h.goBack();
    expect(h.prompts).toHaveLength(1);
    expect(readFileSync(h.path("a.txt"), "utf8")).toContain("TWO");
    expect(existsSync(h.path("new.txt"))).toBe(true);
  }
});

test("a conflicting later edit reverts nothing and says so", async () => {
  const h = await harness("Revert changes");
  writeFileSync(h.path("a.txt"), "rewritten\n");
  await h.goBack();
  expect(readFileSync(h.path("a.txt"), "utf8")).toBe("rewritten\n");
  expect(existsSync(h.path("new.txt"))).toBe(true);
  expect(h.prompts[1]).toContain("Nothing was reverted");
});

test("after keeping changes, going forward again has nothing to revert", async () => {
  const h = await harness("Keep changes");
  const changed = h.session.getLeafId();
  await h.goBack();
  await h.goBack(changed);
  expect(h.prompts).toHaveLength(1);
});

test("starting and ending a /review does not ask about files", async () => {
  const start = await harness("Revert changes");
  await start.goBack(start.beforePrompt, "code-review");
  expect(start.prompts).toEqual([]);

  const end = await harness("Revert changes");
  end.session.appendCustomEntry("review-session", { active: true, originId: end.beforePrompt });
  await end.goBack();
  expect(end.prompts).toEqual([]);
});

test("a branch switch between the two points, or since, is not offered as a revert", async () => {
  const during = await harness("Revert changes");
  during.git("checkout", "-q", "-b", "other");
  await during.event("turn_end", { toolResults: [{}] });
  await during.goBack();
  expect(during.prompts).toEqual([]);

  const since = await harness("Revert changes");
  since.git("checkout", "-q", "-b", "other");
  await since.goBack();
  expect(since.prompts).toEqual([]);
});
