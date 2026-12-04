# Extension-only compact tool groups

The grouping extension is enabled at `index.ts`, wrapping the individual-call renderer in `renderers.ts`. Pi discovers only `index.ts`, so the renderer is not registered twice. The normal `pi` command points to the installed stock package, not the patched checkout.

The first call owns the group summary, which shows duration, call count, and a failure count when any call failed (e.g. `▸ Worked for 10s · 3 tool calls · 1 failed`). Other call/result components return no lines while collapsed. Clicking the summary reveals compact rows; Pi's existing tool-expansion shortcut reveals full details. Execution, results, and model context are unchanged.

Calls made by the `subagents` skill are the exception to collapsing: a spawn (`⏵ scout <task>`) or a message to another agent (`→ scout <text>`) keeps its compact row visible in a collapsed group, and a `[from scout]` message typed into the pane by another agent shows as `← scout`.

## Verify against installed, unpatched Pi

```bash
node ~/.pi/agent/extensions/compact-output/compact-tool-groups.test.mjs
node ~/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js \
  --no-extensions --no-skills --no-mcp \
  --extension ~/.pi/agent/extensions/compact-output/index.ts \
  --session /tmp/pi-compact-groups-fixture.jsonl --tui-mode fullscreen
```

The test generates the fixture. For an integration check with your normal extensions enabled, run `pi --session /tmp/pi-compact-groups-fixture.jsonl`. Do not additionally load the grouping extension with `-e`: it is already discovered automatically.

## Known differences from the core patch

- Native inline images render outside tool renderers and remain visible when collapsed. Disabling **Show images** in Pi settings avoids this, at the cost of all inline image previews.
- Custom session entries are treated conservatively; exact grouping around other extensions' invisible/visible custom entries is not verified.

The extension and its runtime regression tests use installed stock Pi; no source checkout or prototype tooling is required. Themes remain active; Markdown block presentation and hidden-thinking spacing follow stock Pi.
