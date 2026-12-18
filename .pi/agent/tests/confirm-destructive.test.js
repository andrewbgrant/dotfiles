import { expect, test } from "bun:test";
import confirmDestructive from "../extensions/confirm-destructive.ts";

async function run(command, { mode = "tui", choice = "No" } = {}) {
  let handler;
  confirmDestructive({ on: (_name, callback) => { handler = callback; } });
  let asked = false;
  const select = async () => { asked = true; return choice; };
  const result = await handler({ toolName: "bash", input: { command } }, { mode, ui: { select } });
  return { asked, blocked: result?.block === true };
}

test.each([
  "rm -rf build", "rm -fr build", "rm -r -f build", "rm --recursive --force build", "cd x && rm -rf y",
  "git reset --hard", "git -C repo reset --hard HEAD~1", "git clean -fd", "git clean -d --force",
  "git push -f", "git push origin main --force", "git push --force-with-lease", "git push origin +main",
  "git restore .", "git -C repo restore src/a.ts", "git checkout -- .", "git checkout HEAD~1 -- src/a.ts",
  "git stash drop", "git stash clear",
  "gh pr merge 12 --squash",
])("asks before %s", async (command) => {
  expect(await run(command)).toEqual({ asked: true, blocked: true });
});

test.each([
  "rm file.txt", "rm -r build", "git reset HEAD file", "git clean -n", "git push -u origin my-fix",
  "git push --follow-tags", "gh pr view 12", "rm a.txt && ls -rf",
  "git checkout main", "git checkout -b restore-login", "git stash", "git stash pop", "git commit -m 'restore login'",
])("runs %s without asking", async (command) => {
  expect(await run(command)).toEqual({ asked: false, blocked: false });
});

test("runs the command once approved, and blocks it where nobody can answer", async () => {
  expect(await run("git reset --hard", { choice: "Yes" })).toEqual({ asked: true, blocked: false });
  expect(await run("git reset --hard", { mode: "rpc" })).toEqual({ asked: false, blocked: true });
});
