import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { resolve } from "node:path";

const { loadExtensions, createExtensionRuntime } = await import(
  `${homedir()}/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js`
);

async function harness() {
  const entries = [];
  const messages = [];
  const notices = [];
  const runtime = createExtensionRuntime();
  runtime.appendEntry = (customType, data) => entries.push({ type: "custom", customType, data });
  runtime.sendUserMessage = (message) => messages.push(message);
  const result = await loadExtensions([resolve(import.meta.dir, "../extensions/goal.ts")], process.cwd(), undefined, runtime);
  expect(result.errors).toEqual([]);
  const extension = result.extensions[0];
  let aborted = false;
  let idle = true;
  const ctx = {
    hasUI: true,
    ui: { setStatus() {}, setWidget() {}, notify: (...args) => notices.push(args) },
    sessionManager: { getBranch: () => entries },
    isIdle: () => idle,
    abort: () => { aborted = true; },
  };
  return {
    entries, messages, notices, ctx,
    get aborted() { return aborted; },
    set idle(value) { idle = value; },
    command: (args) => extension.commands.get("goal").handler(args, ctx),
    event: async (name, event = {}) => {
      let result;
      for (const handler of extension.handlers.get(name) ?? []) result = await handler(event, ctx);
      return result;
    },
    finish: (status) => extension.tools.get("goal_finish").definition.execute(
      "test", { status, reason: "Evidence or required input" }, undefined, undefined, ctx,
    ),
  };
}

const boundary = (overrides = {}) => ({
  outcome: "completed",
  entries: [],
  continue: false,
  context: { pendingMessages: [], canContinue: false },
  ...overrides,
});

test("loads, starts a goal, and continues after an ordinary assistant ending", async () => {
  const h = await harness();
  await h.command("Fix the failing tests");
  expect(h.messages).toHaveLength(1);
  expect(h.messages[0]).toStartWith("Work toward this goal: Fix the failing tests\n\n");
  expect(h.messages[0]).toContain("goal_finish");
  expect(h.entries.at(-1).data.status).toBe("active");
  const result = await h.event("agent_before_settle", boundary());
  expect(result.continue).toBe(true);
  expect(result.entries[0].type).toBe("custom_message");
});

test("appends continuation without replacing earlier boundary entries", async () => {
  const h = await harness();
  await h.command("Fix tests");
  const earlier = { type: "custom", customType: "other-extension", data: { progress: 1 } };
  const entries = [earlier];
  const result = await h.event("agent_before_settle", boundary({ entries }));
  expect(result.entries).toHaveLength(2);
  expect(result.entries[0]).toBe(earlier);
  expect(result.entries[1].customType).toBe("goal-continuation");
  expect(entries).toEqual([earlier]);
});

test("defers to queued work and another boundary continuation", async () => {
  const h = await harness();
  await h.command("Fix tests");
  expect(await h.event("agent_before_settle", boundary({ continue: true }))).toBeUndefined();
  expect(await h.event("agent_before_settle", boundary({ context: { pendingMessages: [{}] } }))).toBeUndefined();
});

for (const status of ["completed", "blocked"]) {
  test(`${status} ends continuation`, async () => {
    const h = await harness();
    await h.command("Fix tests");
    await h.finish(status);
    expect(h.entries.at(-1).data.status).toBe(status);
    await h.event("agent_settled", { aborted: true });
    expect(h.entries.at(-1).data.status).toBe(status);
    expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
  });
}

test("Escape stops the goal even when Pi skips the pre-settlement boundary", async () => {
  const h = await harness();
  await h.command("Fix tests");
  await h.event("agent_settled", { aborted: true });
  expect(h.entries.at(-1).data.status).toBe("stopped");
  await h.event("session_start");
  expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
});

test("non-aborted settlement leaves an active goal unchanged", async () => {
  const h = await harness();
  await h.command("Fix tests");
  await h.event("agent_settled", { aborted: false });
  expect(h.entries.at(-1).data.status).toBe("active");
});

test("provider error stops rather than looping", async () => {
  const h = await harness();
  await h.command("Fix tests");
  expect(await h.event("agent_before_settle", boundary({ outcome: "error" }))).toBeUndefined();
  expect(h.entries.at(-1).data.status).toBe("stopped");
});

test("/goal stop aborts and busy runs cannot replace the goal", async () => {
  const h = await harness();
  await h.command("Fix tests");
  h.idle = false;
  await h.command("Different goal");
  expect(h.entries.at(-1).data.objective).toBe("Fix tests");
  await h.command("stop");
  expect(h.aborted).toBe(true);
  expect(h.entries.at(-1).data.status).toBe("stopped");
  await h.event("agent_settled", { aborted: true });
  expect(h.entries.at(-1).data.reason).toBe("Stopped by user.");
  expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
});

test("restores branch state and restates the goal in each continuation", async () => {
  const h = await harness();
  await h.command("Original goal");
  await h.finish("completed");
  h.entries.pop();
  await h.event("session_tree");
  const result = await h.event("agent_before_settle", boundary());
  expect(result.continue).toBe(true);
  expect(result.entries[0].content).toContain("Original goal");
  h.entries.length = 0;
  await h.event("session_start");
  expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
});

test("a goal saved as active comes back stopped, so it doesn't resume on an unrelated message", async () => {
  const h = await harness();
  await h.command("Fix tests");
  await h.event("session_start", { reason: "resume" });
  expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
  await h.event("session_tree");
  expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
  await h.command("");
  expect(h.notices.at(-1)[0]).toContain("Goal (stopped)");
});

test("stops a goal that keeps continuing without goal_finish", async () => {
  const h = await harness();
  await h.command("Fix tests");
  for (let i = 0; i < 50; i++) expect((await h.event("agent_before_settle", boundary())).continue).toBe(true);
  expect(await h.event("agent_before_settle", boundary())).toBeUndefined();
  expect(h.entries.at(-1).data.status).toBe("stopped");
});
