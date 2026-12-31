# Clean TUI

Styles the transcript after Claude Code. Each reply starts with `●`, and each run of tool calls folds into one muted line under it, `Read 3 files, ran 2 commands, searched 4 times · 1 failed`, in the present tense with `…` and a grey `●` while it runs (`● Reading 3 files…`), with ` · 2 of 3 done` once some calls have finished. Under it, `⎿` names the latest running call, the command without its leading `cd <folder> &&` or the tool and its path, after the time it has run (`5m 12s · $ bun test`, from 5 seconds on). A command also shows its last 3 lines of output or `No output yet`; when it prints nothing itself but sends its output to an absolute path (`> /tmp/test.log`), they are read from that file, under `Output goes to /tmp/test.log`. Shell commands count by their first program, so `cat`, `sed -n` and `head` read files, `rg`, `grep` and `fd` search, `ls` lists, and `sed -i` or `perl -i` edits a file. A single other command is named by its program, with the subcommand for tools such as git, bun and playwright-cli, as in `Ran git status`; several are only counted, `Ran 5 commands`. Folders listed beside a search count as searches. Interpreters such as python, node and bash are named with their script, `python -m pytest` with its module, and inline code as `python -c`. Subshells, loops, `VAR=value`s and wrappers such as `timeout 60` are looked through to the command they run. Setup is named only when nothing else ran: `mkdir`, `cp` or `rm`, then `printf` or `pwd`; a `cat > script <<EOF` that writes the script run next is skipped too. A program held in a variable (`$T file.ts`) reads as `Ran command`. A command that starts by waiting, with a `sleep` of 10 seconds or more or a loop that polls until a check passes, reads as `Waiting…` while it runs, with `Waiting for build.log, up to 5m 0s, then $ tail build.log` under it; once done, it is named by what ran after the wait. There is no timer per group; each turn ends with one line, `✻ Worked for 2m 3s · done 11:20 AM`, saved with the session. Calls inside a codemode script are counted by what they did, so a script that reads two files reads as `Read 2 files`, not `ran 1 script`.

File changes stay visible while the group is collapsed, as `● Update(<path>)` or `● Write(<path>)` with a `⎿` result line (`Added 3 lines, removed 1 line`, `Wrote 46 lines`) and the change itself drawn like Claude Code's: the edit's diff (up to 30 lines) or the first 10 lines of a write, syntax-highlighted for the file's language, with a grey gutter of line numbers and `+`/`-`, added and removed lines on a green or red background, and long changed lines wrapped under themselves. A long unchanged line takes one row. Unchanged and added lines are numbered by the new file, removed ones by the old, and `...` marks only gaps inside the diff. Clicking a change that was cut (`… +13 lines (click to show)`) shows all of it, wrapped, and clicking again cuts it; in regular mode, which has no mouse, Ctrl+O shows everything. Lines are highlighted together, so the highlighter sees a little context, but a diff is a fragment: a line inside a multi-line comment or string can be colored as code. When lines are replaced one for one, the words that differ are marked in both, unless the lines have too little in common. When a group starts with file changes, its summary sits under them, in the order things happened. The bullet is green when done, grey while running and red when failed; a failed change shows the first line of its error, and opening the group shows the rest. Edits made inside a codemode script show under the hidden script as soon as they start. When a session is resumed, those nested edits are rebuilt from the recorded arguments, so their diffs have no line numbers; a nested call too large for Pi to record shows `path not recorded`, and one still running when its script finished shows as failed. Paths inside the project are relative, others start from `~` or `/`.

Clicking the summary opens the group on a background from edge to edge, with one line per call: `● Bash(git status)` (green, grey while running, red when failed). Clicking a call shows all of it, the full command or script and its arguments, with its whole output so far; clicking again closes it. The first call of the group draws the list, so edits and writes stay below or above it rather than between its lines. Pi's tool-expansion shortcut (Ctrl+O) shows everything, output included, through Pi's own renderers. Execution, results, and model context are unchanged.

Your messages are drawn like Claude Code's prompt: a muted `❯` before the first line and the message background only behind its own lines, with none of Pi's blank tinted line above and below. A skill's `[skill] name` line loses those blank lines too.

Bold labels that start a section of a reply, `**Removed**` alone or `**Tests:** it builds`, are drawn as headings in the theme's `mdHeading` color, with the text after the label below it. `###` and deeper headings are drawn like `##`, without Pi's literal `###`. Pi's blank line under a heading is dropped. Labels inside lists, code or consecutive lines stay as they are, and the saved message is unchanged.

Subagent calls (the `subagents` extension) also stay visible: a start (`⏵ scout <task>`), a message (`→ scout <text>`) and a stop (`■ scout stopped`).

Empty connection failures (broken pipe, closed socket or Claude losing the connection before a response) stay hidden while Pi retries and after recovery. If the turn ends without recovery, the last failure stays visible. Other retryable errors still show one dim row. Full errors stay in the session file.

## Footer

`footer.ts` replaces Pi's footer with two lines in the style of Claude Code's:

```
 v2 ↑53 ~10 +284 -20                    prompt 464 · 51 tok/s  opus-5.5
 0% of 1M context · PR #74 draft ✓ checks · approved
```

The first line is the branch (the folder name outside a git repo), commits ahead/behind, changed files, and added/removed lines against HEAD, then the session's name if it has one, with the latest reply's speed and the model on the right (`claude-opus-5-5` as `opus-5.5`). The speed comes from the server when it reports one, as oMLX does; otherwise only the output rate shows, measured from the first streamed output to the end of the reply. Replies under 10 tokens, and prompts with under 200 uncached tokens, keep the previous reading because overhead dominates them. The speed clears when the model changes, and hides when the line is too narrow. The second is context use, the branch's pull request from `gh` (a clickable link where the terminal supports it) with its checks and review state, then other extensions' statuses. Git state refreshes every 30 seconds, after each run and on a branch switch; the PR is fetched on every fourth refresh, after each run and on a branch switch. Pi's token breakdown, cache-hit rate and session cost are left out; `/session` shows the cost.

`index.ts` does the grouping, summary and file changes, wrapping the per-call compact renderer in `renderers.ts`. `commands.ts` names what a shell command did, and `word-diff.ts` finds and marks the changed words. Pi discovers only `index.ts`, so the renderer is not registered twice.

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

- The reply bullet and the quieter retry errors patch Pi's `AssistantMessageComponent`, and the `❯` prompt look patches `UserMessageComponent`, and the one-line skill banner patches `SkillInvocationMessageComponent`; a Pi update that changes it can undo them, with no other harm.
- Native inline images render outside tool renderers and remain visible when collapsed. Disabling **Show images** in Pi settings avoids this, at the cost of all inline image previews.
- Custom session entries are treated conservatively; exact grouping around other extensions' invisible/visible custom entries is not verified.
