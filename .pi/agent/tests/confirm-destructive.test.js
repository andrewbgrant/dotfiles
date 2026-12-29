import { expect, test } from "bun:test";
import confirmDestructive from "../extensions/confirm-destructive.ts";

async function run(command, { mode = "tui", choice = "No", onAsk } = {}) {
  let handler;
  confirmDestructive({ on: (_name, callback) => { handler = callback; } });
  let asked = false;
  const select = async (title) => { asked = true; onAsk?.(title); return choice; };
  const result = await handler({ toolName: "bash", input: { command } }, { mode, ui: { select } });
  return { asked, blocked: result?.block === true };
}

test.each([
  "rm -rf build", "rm -fr build", "rm -r -f build", "rm --recursive --force build", "cd x && rm -rf y",
  "rm -rf /tmp", "rm -rf /tmp/", "rm -rf /tmp/../Users", "rm -rf /tmp/a ~/b", "rm -rf /tmp/a; rm -rf b", "rm -rf /tmp/$(pwd)",
  "rm -rf $TMPDIR", "rm -rf $HOME/a", "ls | xargs rm -rf /tmp/a", "rm -rf src/.playwright-cli/../..",
  "git reset --hard", "git -C repo reset --hard HEAD~1", "git clean -fd", "git clean -d --force",
  "git push -f", "git push origin main --force", "git push --force-with-lease", "git push origin +main",
  "git restore .", "git -C repo restore src/a.ts", "git checkout -- .", "git checkout HEAD~1 -- src/a.ts",
  "git checkout .", "git checkout ./src", "git checkout -f main", "git checkout main --force",
  "git switch -f main", "git switch --discard-changes main",
  "git branch -D old", "git worktree remove --force ../old", "find . -name '*.log' -delete",
  "git stash drop", "git stash clear",
  "gh pr merge 12 --squash",
])("asks before %s", async (command) => {
  expect(await run(command)).toEqual({ asked: true, blocked: true });
});

test.each([
  "rm -rf /tmp/build", "rm -rf /private/tmp/a /tmp/b 2>/dev/null", "cd x && rm -rf \"$TMPDIR/a\"; ls", 'rm -rf "$TMPDIR"/a',
  "rm -rf .playwright-cli", "rm -rf /Users/me/app/.playwright-cli /Users/me/api/.playwright-cli",
  "rm file.txt", "rm -r build", "git reset HEAD file", "git clean -n", "git push -u origin my-fix",
  "git push --follow-tags", "gh pr view 12", "rm a.txt && ls -rf",
  "git checkout main", "git checkout my-fix", "git checkout -b restore-login", "git switch my-fix", "git switch -c new-fix",
  "git branch -d merged", "git worktree remove ../old", "find . -name '*.log'", "git stash", "git stash pop", "git commit -m 'restore login'",
])("runs %s without asking", async (command) => {
  expect(await run(command)).toEqual({ asked: false, blocked: false });
});

test("shows only the destructive parts of a long command, so the choices stay on screen", async () => {
  let title;
  const onAsk = (text) => { title = text; };
  const filler = "echo filler\n".repeat(60);
  await run(`${filler}cd x && rm -rf build; ls\n${filler}git reset --hard`, { onAsk });
  expect(title).toContain("rm -rf build\ngit reset --hard\n");
  expect(title).not.toContain("filler");

  await run(`${"rm -rf build\n".repeat(60)}`, { onAsk });
  expect(title).toContain("…and 52 more");
  expect(title.split("\n").length).toBeLessThan(20);
});

test("runs the command once approved, and blocks it where nobody can answer", async () => {
  expect(await run("git reset --hard", { choice: "Yes" })).toEqual({ asked: true, blocked: false });
  expect(await run("git reset --hard", { mode: "rpc" })).toEqual({ asked: false, blocked: true });
});
