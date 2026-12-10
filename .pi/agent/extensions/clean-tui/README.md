# Clean TUI

Folds each run of tool calls into one summary line, like Claude Code: `▸ Worked for 10s · Read 3 files, ran 2 commands, called web_search · 1 failed`. Calls inside a codemode script are counted by what they did, so a script that reads two files reads as `Read 2 files`, not `ran 1 script`.

File changes stay visible while the group is collapsed. Each edit shows `Edit <path> +added -removed` and Pi's diff (up to 20 lines), and each write shows `Write <path> · N lines`. Edits made inside a codemode script show under the hidden script as soon as they start. When a session is resumed, those nested edits are rebuilt from the recorded arguments, so their diffs have no line numbers; a nested call too large for Pi to record shows `(arguments not recorded)`, and one still running when its script finished shows as failed. A failed edit or write stays one line (`✗ Edit <path> failed`) until the group is opened, which adds the first lines of the error.

Clicking the summary opens compact rows for every call (a codemode script shows its code); Pi's tool-expansion shortcut (Ctrl+O) shows everything through Pi's own renderers. Execution, results, and model context are unchanged.

Calls made by the `subagents` skill also stay visible: a spawn (`⏵ scout <task>`) or a message to another agent (`→ scout <text>`), and a `[from scout]` message typed into the pane by another agent shows as `← scout`.

## Footer

`footer.ts` replaces Pi's footer with two lines in the style of Claude Code's:

```
 osms-api  v2 ↑53 ~10 +284 -20                         claude-opus-5-5 • medium
 $0.00 · 0% of 1M context · PR #74 draft ✓ checks · approved
```

The first line is the project, branch, commits ahead/behind, changed files, and added/removed lines against HEAD, with the model and thinking level on the right. The second is session cost, context use, the branch's pull request from `gh` (a clickable link where the terminal supports it) with its checks and review state, then other extensions' statuses. Git state refreshes every 30 seconds, after each run and on a branch switch; the PR is fetched on every fourth refresh, after each run and on a branch switch. Pi's token breakdown and cache-hit rate are left out.

`index.ts` does the grouping, summary and file changes, wrapping the per-call compact renderer in `renderers.ts`. Pi discovers only `index.ts`, so the renderer is not registered twice.

## Verify against installed, unpatched Pi

```bash
node ~/.pi/agent/extensions/clean-tui/clean-tui.test.mjs
node ~/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js \
  --no-extensions --no-skills --no-mcp \
  --extension ~/.pi/agent/extensions/clean-tui/index.ts \
  --session /tmp/pi-clean-tui-fixture.jsonl --tui-mode fullscreen
```

The test generates the fixture. For an integration check with your normal extensions enabled, run `pi --session /tmp/pi-clean-tui-fixture.jsonl`. Do not additionally load the extension with `-e`: it is already discovered automatically.

## Known limits

- Native inline images render outside tool renderers and remain visible when collapsed. Disabling **Show images** in Pi settings avoids this, at the cost of all inline image previews.
- Custom session entries are treated conservatively; exact grouping around other extensions' invisible/visible custom entries is not verified.
