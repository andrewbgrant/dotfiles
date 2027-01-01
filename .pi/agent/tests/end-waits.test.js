import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import endWaits from "../extensions/end-waits.ts";

/** Runs a command the way Pi's bash tool does, sends a message shortly after, and reports how it ended. */
async function runWithMessage(command, message = {}) {
  const handlers = {};
  endWaits({ on: (name, handler) => { handlers[name] = handler; } });
  const call = { toolCallId: "1", toolName: "bash" };
  handlers.tool_execution_start({ ...call, args: { command } });
  const child = spawn("/bin/bash", ["-c", command], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (data) => { output += data; });
  const closed = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  await Bun.sleep(300);
  handlers.input({ text: "hi", source: "interactive", streamingBehavior: "steer", ...message });
  const code = await closed;
  const text = code === 0 ? output : `${output || "(no output)"}\n\nCommand exited with code 137`;
  const result = handlers.tool_result({ ...call, content: [{ type: "text", text }], isError: code !== 0 });
  return { ended: code !== 0, output, result };
}

test.each([
  "sleep 21",
  "sleep 22; echo after",
  "for i in {1..30}; do grep -q nothing /dev/null && break; sleep 1; done; echo after",
  "until grep -q nothing /dev/null; do sleep 1; done\necho after",
])("a message ends %s", async (command) => {
  const { ended, output, result } = await runWithMessage(command);
  expect(ended).toBe(true);
  expect(output).toBe("");
  expect(result.isError).toBe(false);
  expect(result.content[0].text).toStartWith("Stopped waiting because the user sent a message.");
});

test.each([
  ["real work", "perl -e 'select(undef, undef, undef, 1.5)'; echo done", {}],
  ["a wait that has moved on to work", "for i in 1 2; do true && break; sleep 1; done; perl -e 'select(undef, undef, undef, 1.5)'; echo done", {}],
  ["a wait, for a follow-up message", "for i in 1; do false && break; sleep 1.5; done; echo done", { streamingBehavior: "followUp" }],
])("a message leaves %s running", async (_name, command, message) => {
  expect(await runWithMessage(command, message)).toEqual({ ended: false, output: "done\n", result: undefined });
});
