import { expect, test } from "bun:test";
import { resolve } from "node:path";
import confirmDestructive from "../extensions/confirm-destructive.ts";

const repo = resolve(import.meta.dir, "../../..");

async function run(command, { mode = "tui", choice = "No", onAsk, cwd = repo } = {}) {
  let handler;
  confirmDestructive({ on: (_name, callback) => { handler = callback; } });
  let asked = false;
  const select = async (title) => { asked = true; onAsk?.(title); return choice; };
  const result = await handler({ toolName: "bash", input: { command } }, { mode, cwd, ui: { select } });
  return { asked, blocked: result?.block === true };
}

test.each([
  "rm -rf ~", "rm -rf /", "rm -rf $HOME/a", "rm -r ~/a", "sudo rm -rf /usr/local", "rm -rf build ~/b", "rm -rf /tmp", "rm -rf /tmp/../Users", "rm -rf ../../*",
  "rm -rf .", "rm -rf *", "rm -rf .git", "cd .pi && rm -rf ../.git", "cd ~/other && rm -rf *", `cd /tmp; rm -rf ${repo}`,
  'rm -rf "/tmp/a;b" ~/c', "rm -rf /tmp/a 2>&1 ~/b", "rm -rf /tmp/a \\\n ~/b", "bash -c 'rm -rf ~/a'", "bash <<'EOF'\nrm -rf ~/a\nEOF", "cat > a.sh <<'EOF'\nls\nEOF\nrm -rf ~/a",
  "git push -f", "git push origin main --force", "git push --force-with-lease", "git push origin +main", "gh pr merge 12 --squash",
])("asks before %s", async (command) => {
  expect(await run(command)).toEqual({ asked: true, blocked: true });
});

test.each([
  "rm -rf build", "cd .pi && rm -rf ../build", "rm -rf out/* node_modules", `rm -rf ${repo}/build`, "rm -rf $x", "rm -rf build/$x", "cd ~/other && rm -rf src", "rm a.txt", "rm .env",
  "rm -rf /tmp/a /private/tmp/b 2>/dev/null", "rm -rf $TMPDIR/a", "cd /tmp/a; rm -rf *", "ls | xargs rm -rf", "find . -name .DS_Store -delete",
  "cat > a.sh <<'EOF'\nrm -rf ~/a\nEOF", "python3 - <<'PY'\ns.replace('rm -rf ~/a', '')\nPY",
  "git reset --hard", "git clean -fdx", "git -C ~/other reset --hard", "cd ~/other && git checkout -- .", "git -C ~/other/worktree checkout -q -- a.swift", "git stash drop", "git branch -D old", "git worktree remove --force ../old",
  "git push -u origin my-fix", "git push --follow-tags",
])("runs %s without asking", async (command) => {
  expect(await run(command)).toEqual({ asked: false, blocked: false });
});

test("shows only the parts in question, so the choices stay on screen", async () => {
  let title;
  const onAsk = (text) => { title = text; };
  const filler = "echo filler\n".repeat(60);
  await run(`${filler}cd x && rm -rf ~/a; ls\n${filler}git push --force`, { onAsk });
  expect(title).toContain("rm -rf ~/a\ngit push --force\n");
  expect(title).not.toContain("filler");

  await run(`${"rm -rf ~/a\n".repeat(60)}`, { onAsk });
  expect(title).toContain("…and 52 more");
  expect(title.split("\n").length).toBeLessThan(20);
});

test("runs the command once approved, and blocks it where nobody can answer", async () => {
  expect(await run("git push --force", { choice: "Yes" })).toEqual({ asked: true, blocked: false });
  expect(await run("git push --force", { mode: "rpc" })).toEqual({ asked: false, blocked: true });
});
