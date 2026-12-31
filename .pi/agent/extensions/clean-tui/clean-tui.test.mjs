import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const piModules = `${homedir()}/.bun/install/global/node_modules/@earendil-works`;
const piDist = `${piModules}/pi-coding-agent/dist`;
const { loadExtensions } = await import(`${piDist}/core/extensions/loader.js`);
const { withBuiltInRenderers } = await import(`${piDist}/core/tools/renderers/index.js`);
const { ToolExecutionComponent } = await import(`${piDist}/modes/interactive/components/tool-execution.js`);
const { codemodeRenderers } = await import(`${piDist}/extensions/codemode/renderer.js`);
const { initTheme, theme } = await import(`${piDist}/modes/interactive/theme/theme.js`);
const { AssistantMessageComponent } = await import(`${piDist}/modes/interactive/components/assistant-message.js`);
const { setCapabilities, resetCapabilitiesCache, visibleWidth } = await import(`${piModules}/pi-tui/dist/index.js`);

const file = fileURLToPath(new URL('./index.ts', import.meta.url));
const loaded = await loadExtensions([file], '/tmp');
assert.deepEqual(loaded.errors, []);
const extension = loaded.extensions[0];
assert.equal(extension.toolRenderers.length, 2);
initTheme('dark');
const realNow = Date.now;
let now = 1000;
Date.now = () => now;
let expanded = false;
let entries = [];
let components = [];
const ctx = {
  mode: 'tui',
  sessionManager: { buildContextEntries: () => entries },
  ui: {
    theme,
    setHiddenThinkingLabel() {},
    setFooter() {},
    getToolsExpanded: () => expanded,
    setToolsExpanded(value) {
      expanded = value;
      for (const component of components) component.setExpanded(value);
    },
    notify() {},
  },
};
const strip = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
const text = (component, width = 80) => strip(component.render(width).join('\n'));
const call = (id, name = 'read') => ({type: 'toolCall', id, name, arguments: name === 'bash' ? {command: 'printf hello'} : {path: `/tmp/${id}.txt`}});
const assistant = (calls, prose = '', timestamp = now, thinking = '') => ({
  role: 'assistant', timestamp, stopReason: 'toolUse', api: 'openai-responses', provider: 'openai', model: 'test',
  content: [...(thinking ? [{type: 'thinking', thinking}] : []), ...(prose ? [{type: 'text', text: prose}] : []), ...calls],
  usage: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0}},
});
const result = (id, timestamp = now, isError = false) => ({role: 'toolResult', toolCallId: id, toolName: 'read', timestamp, isError, content: [{type: 'text', text: `${id} output\nline two`}], details: undefined});
const entry = (message, i) => ({type: 'message', id: `entry-${i}`, parentId: null, timestamp: new Date(message.timestamp).toISOString(), message});
async function emit(type, fields = {}, context = ctx) {
  for (const handler of extension.handlers.get(type) ?? []) await handler({type, ...fields}, context);
}
function create(part, options = {}) {
  const at = (index) => index < extension.toolRenderers.length
    ? extension.toolRenderers[index](part.name, () => at(index + 1))
    : part.name === 'codemode' ? codemodeRenderers : withBuiltInRenderers(part.name, undefined);
  const component = new ToolExecutionComponent(part.name, part.id, part.arguments, options, at(0), {requestRender() {}}, '/tmp');
  component.markExecutionStarted();
  component.setExpanded(expanded);
  components.push(component);
  return component;
}
function click(component) {
  const mouse = {type: 'click', button: 'left', x: 1, y: 1, screenX: 1, screenY: 1, width: 80, height: component.render(80).length, shift: false, alt: false, ctrl: false, clickCount: 1};
  assert.equal(component.handleMouse(mouse)?.handled, true);
}
async function finish(component, id, isError = false) {
  const message = result(id, now, isError);
  await emit('tool_execution_end', {toolCallId: id, toolName: 'read', result: message, isError});
  component.updateResult(message);
  await emit('message_end', {message});
}
try {
  await emit('session_start');
  const first = call('first');
  const second = call('second', 'bash');
  await emit('message_start', {message: assistant([first, second])});
  const a = create(first);
  const b = create(second);
  assert.equal(a.render(80).length, 3);
  assert.match(text(a), /● Reading 1 file, running printf…\n\s*⎿  \$ printf hello$/, 'a running group speaks in the present, with a bullet and its latest running call');
  assert.deepEqual(b.render(80), []);
  now = 4000;
  await finish(b, second.id, true);
  assert.match(text(a), /Reading 1 file, running printf… · 1 of 2 done · 1 failed\n\s*⎿  first.txt$/);
  now = 5000;
  await finish(a, first.id);
  assert.match(text(a), /^\s*Read 1 file, ran printf · 1 failed$/m, 'a finished group is one plain line');
  assert.doesNotMatch(text(a), /first output|second output/);
  assert.deepEqual(b.render(80), []);
  click(a);
  assert.match(text(a), /Read 1 file, ran printf · 1 failed\s*\n\s*● Read\(first.txt\)\s*\n\s*● Bash\(printf hello\)\s*$/, 'an opened group lists its calls one per line');
  assert.deepEqual(b.render(80), [], 'the first call draws the whole list');
  assert.ok(a.render(80).slice(1).every((line) => /^\x1b\[48;/.test(line) && visibleWidth(line) === 80), 'an opened group has a background from edge to edge');
  const clickLine = (component, y) => component.handleMouse({type: 'click', button: 'left', x: 1, y, screenX: 1, screenY: y, width: 80, height: component.render(80).length, shift: false, alt: false, ctrl: false, clickCount: 1});
  clickLine(a, 3);
  assert.match(text(a), /● Read\(first.txt\)\s*\n\s*● Bash\s*\n\s*printf hello\s*\n\s*⎿  second output\s*\n\s*line two\s*$/, 'a click shows one whole command and its output');
  for (const width of [80, 20, 4, 1]) assert.ok(a.render(width).every((line) => visibleWidth(line) <= width));
  clickLine(a, 4);
  assert.doesNotMatch(text(a), /second output/, 'a second click closes it');
  ctx.ui.setToolsExpanded(true);
  assert.match(text(a), /first output/);
  assert.match(text(b), /second output/);
  click(a);
  assert.doesNotMatch(text(a), /first output/);
  assert.deepEqual(b.render(80), []);
  ctx.ui.setToolsExpanded(false);
  assert.equal(a.render(80).length, 2);
  assert.deepEqual(b.render(80), []);
  for (const width of [80, 20, 4, 1]) assert.ok(a.render(width).every((line) => visibleWidth(line) <= width));
  console.log('PASS live parallel calls, failures, summary timing, click, full expansion/collapse, resize');

  now = 6000;
  const third = call('third');
  await emit('message_start', {message: assistant([], '', now, 'hidden thought')});
  await emit('message_update', {message: assistant([third], '', now, 'hidden thought')});
  const c = create(third);
  assert.deepEqual(c.render(80), []);
  assert.match(text(a), /Reading 2 files, running printf…/);
  now = 8000;
  await finish(c, third.id);
  assert.match(text(a), /Read 2 files, ran printf · 1 failed$/);
  await emit('tool_execution_start', {toolCallId: 'third/0', toolName: 'bash', args: {command: 'git status'}, parentToolCallId: third.id});
  assert.match(text(a), /Read 2 files, ran 2 commands · 1 failed$/);
  now = 9000;
  await emit('message_start', {message: assistant([], 'A visible answer', now)});
  const fourth = call('fourth');
  await emit('message_start', {message: assistant([fourth])});
  const d = create(fourth);
  now = 10000;
  await finish(d, fourth.id);
  assert.match(text(d), /^\s*Read 1 file$/m);
  assert.match(text(a), /Read 2 files, ran 2 commands/);
  console.log('PASS tool-only turns and hidden thinking share a group; visible prose breaks it; nested calls counted');

  const history = [
    assistant([call('history-a'), call('history-b')], '', 1000),
    result('history-b', 2000, true), result('history-a', 3000),
    assistant([call('history-c')], '', 4000, 'hidden thinking'), result('history-c', 7000),
    assistant([], 'Finished', 8000),
    {...assistant([call('aborted')], '', 9000), stopReason: 'aborted', durationMs: 2000},
  ];
  const historySnapshot = JSON.stringify(history);
  entries = history.map(entry);
  components = [];
  await emit('session_start');
  const ha = create(call('history-a'));
  const hb = create(call('history-b'));
  const hc = create(call('history-c'));
  const aborted = create(call('aborted'));
  ha.updateResult(result('history-a', 3000));
  hb.updateResult(result('history-b', 2000, true));
  hc.updateResult(result('history-c', 7000));
  aborted.updateResult({content: [{type: 'text', text: 'Operation aborted'}], isError: true});
  assert.match(text(ha), /Read 3 files · 1 failed$/);
  assert.deepEqual(hb.render(80), []);
  assert.deepEqual(hc.render(80), []);
  assert.match(text(aborted), /Read 1 file · 1 failed$/);
  assert.doesNotMatch(text(aborted), /Operation aborted/);
  click(aborted);
  clickLine(aborted, 2);
  assert.match(text(aborted), /Operation aborted/);
  ctx.ui.setToolsExpanded(true);
  assert.match(text(ha), /history-a output/);
  assert.match(text(hb), /history-b output/);
  ctx.ui.setToolsExpanded(false);
  assert.deepEqual(hb.render(80), []);
  assert.equal(JSON.stringify(history), historySnapshot);
  console.log('PASS resume, error inspection, historical abort timing, Ctrl+O, unchanged session data');
  for (const lifecycle of ['session_tree', 'session_compact']) {
    entries = [entry(assistant([call(lifecycle)], '', 1000), 0), entry(result(lifecycle, 4000), 1)];
    await emit(lifecycle);
    const restored = create(call(lifecycle));
    restored.updateResult(result(lifecycle, 4000));
    assert.match(text(restored), /^\s*Read 1 file$/m);
  }
  console.log('PASS branch navigation and compaction rebuild groups from retained context');

  let stale = false;
  const retiringContext = new Proxy(ctx, {
    get(target, property, receiver) {
      if (stale) throw new Error('This extension ctx is stale after session replacement or reload');
      return Reflect.get(target, property, receiver);
    },
  });
  entries = [entry(assistant([call('retiring')], '', 1000), 0), entry(result('retiring', 4000), 1)];
  await emit('session_start', {reason: 'resume'}, retiringContext);
  const retiring = create(call('retiring'));
  retiring.updateResult(result('retiring', 4000));
  assert.match(text(retiring), /^\s*Read 1 file$/m);
  stale = true;
  assert.doesNotThrow(() => retiring.render(80), 'Old transcript rows must render while the session is being replaced');
  ctx.ui.setToolsExpanded(true);
  assert.match(text(retiring), /retiring output/, 'The captured UI getter must still read live expansion state');
  ctx.ui.setToolsExpanded(false);
  assert.doesNotThrow(() => retiring.render(80));
  await emit('session_shutdown', {reason: 'new'}, retiringContext);
  assert.doesNotThrow(() => retiring.render(80), 'Shutdown can render the old transcript after its context is stale');
  entries = [];
  await emit('session_start', {reason: 'new'});
  const freshCall = call('fresh-session');
  await emit('message_start', {message: assistant([freshCall])});
  const fresh = create(freshCall);
  assert.match(text(fresh), /Reading 1 file…$/m);
  assert.doesNotMatch(text(fresh), /retiring/);
  assert.doesNotThrow(() => retiring.render(80));
  console.log('PASS stale-context rendering, shutdown, and fresh-session tool grouping');

  entries = [];
  components = [];
  await emit('session_start');
  const tool = (id, name, args) => ({type: 'toolCall', id, name, arguments: args});
  const look = call('look');
  const spawn = tool('spawn', 'subagent_start', {name: 'scout', task: 'Find the auth code.\nReport file paths.'});
  const tell = tool('tell', 'subagent_send', {name: 'scout', message: 'also check migrations'});
  const close = tool('close', 'subagent_stop', {name: 'scout'});
  await emit('message_start', {message: assistant([look, spawn, tell, close])});
  const [l, s, t, x] = [look, spawn, tell, close].map((part) => create(part));
  assert.match(text(l, 160), /Reading 1 file, starting 1 subagent \(scout\), sending 1 subagent message, stopping 1 subagent \(scout\)/);
  assert.deepEqual(s.render(80), [], 'the summary names a started subagent; its brief takes no row');
  await finish(s, spawn.id);
  assert.deepEqual(s.render(80), []);
  assert.match(text(t), /· → scout also check migrations$/);
  assert.deepEqual(x.render(80), []);
  console.log('PASS a collapsed group names its subagents and shows only messages to them');

  now += 1000;
  await emit('message_start', {message: assistant([], 'Looking around', now)});
  const shellCalls = [
    'cd /tmp && cat a.txt',
    "rg -n 'foo' src | head",
    "sed -i '' 's/a/b/' x.ts",
    'git status --short',
    "cd /tmp; cat > /tmp/strip.py <<'EOF'\nimport sys; print(1)\nEOF\npython3 /tmp/strip.py",
    'playwright-cli screenshot --filename=/tmp/a.png 2>&1 | tail -1',
    'playwright-cli screenshot',
  ].map((command, i) => ({type: 'toolCall', id: `shell-${i}`, name: 'bash', arguments: {command}}));
  await emit('message_start', {message: assistant(shellCalls)});
  const shellRows = shellCalls.map((part) => create(part));
  assert.match(text(shellRows[0], 160), /Reading 1 file, searching, editing 1 file, running 4 commands…\n\s*⎿  \$ playwright-cli screenshot$/,
    'shell commands are counted or named by their main program, skipping setup such as cd and a heredoc script');
  for (const [i, row] of shellRows.entries()) await finish(row, shellCalls[i].id);
  assert.match(text(shellRows[0], 160), /^\s*Read 1 file, searched once, edited 1 file, ran 4 commands$/m);
  click(shellRows[0]);
  assert.match(text(shellRows[0]), /● Bash\(cat > \/tmp\/strip.py ; python3 \/tmp\/strip.py\)|● Bash\(cat > \/tmp\/strip.py; python3/, 'an opened command drops its heredoc body');
  const shellSummary = async (command) => {
    now += 1000;
    await emit('message_start', {message: assistant([], 'Next', now)});
    const part = {type: 'toolCall', id: `summary-${now}`, name: 'bash', arguments: {command}};
    await emit('message_start', {message: assistant([part])});
    const row = create(part);
    await finish(row, part.id);
    return text(row, 160).trim();
  };
  for (const [command, summary] of [
    ['cd /work && for r in api client; do echo "== $r"; (cd $r && git -C $r log --oneline | head); done', 'Ran git log'],
    ['cd /work && (bun run typecheck 2>&1 | tail -15; echo "EXIT $?"); (bun run lint)', 'Ran bun run typecheck'],
    ['timeout 120 pi --version', 'Ran pi'],
    ["bun --env-file=.env -e 'import x from \"y\"; const a = 1; run(a)'", 'Ran bun'],
    ['B=af2e48ae; rg -n "a; b && c" src | head', 'Searched once'],
    ['S="python3 /tmp/stage.py"; log=$(mktemp /tmp/a.XXXX); bun test tests/a.test.ts > "$log" 2>&1', 'Ran bun test'],
    ['show(){ echo "$1"; sed -n "1,5p" $1; }\nshow a.ts', 'Read 1 file'],
    ["git -C '/tmp/a folder/repo' status --short", 'Ran git status'],
    ['printf "== files"; mkdir -p /tmp/a && cp x /tmp/a && pytest -q', 'Ran pytest'],
    ['cd /tmp && mkdir -p a', 'Ran mkdir'],
    ["printf 'a' | python3 -", 'Ran python3'],
    ['printf hello', 'Ran printf'],
    ['python VCC.py 2>&1 | tail -20', 'Ran python VCC.py'],
    ['python3 -I -c "import json; print(1)"', 'Ran python3 -c'],
    ['.venv/bin/python -X dev -m pytest -q', 'Ran python -m pytest'],
    ["python3 - <<'EOF'\nprint(1)\nEOF", 'Ran python3'],
    ['node --test tests/a.test.mjs', 'Ran node a.test.mjs'],
    ["node -e 'run(1)'", 'Ran node -e'],
    ['files=(a.ts "b c.ts"); docker run --rm mysql:8.4', 'Ran docker run'],
    ['if rg -q foo src; then echo yes; fi # check; git push', 'Searched once'],
  ]) assert.equal(await shellSummary(command), summary, command);
  const waiting = async (command, timeout) => {
    now += 1000;
    await emit('message_start', {message: assistant([], 'Next', now)});
    const part = {type: 'toolCall', id: `wait-${now}`, name: 'bash', arguments: {command, timeout}};
    await emit('message_start', {message: assistant([part])});
    const row = create(part);
    const running = text(row, 160).trim().split(/\n\s*/);
    await finish(row, part.id);
    return [...running, text(row, 160).trim()];
  };
  const poll = "for i in {1..190}; do grep -q '^exit ' /tmp/claude/all.log && break; sleep 10; done; rg '^FAIL' /tmp/claude/all.log";
  const then = "then $ rg '^FAIL' /tmp/claude/all.log";
  assert.deepEqual(await waiting(poll, 1930), ['● Waiting…', `⎿  Waiting for all.log, up to 31m 40s, ${then}`, 'Searched once']);
  assert.match((await waiting(poll, 300))[1], /up to 5m 0s/, 'the timeout ends a longer loop first');
  assert.deepEqual(await waiting('cd /tmp && sleep 240; git status'), ['● Waiting…', '⎿  Waiting 4m 0s, then $ git status', 'Ran git status']);
  assert.equal((await waiting('until curl -s localhost:3000/health; do sleep 1; done'))[1], '⎿  Waiting for localhost:3000');
  assert.equal((await waiting('sleep 1; git status'))[0], '● Running git status…', 'a short pause is not a wait');
  assert.match((await waiting('for f in a b; do bun test $f; sleep 20; done'))[0], /Running bun test/, 'a loop that never breaks does work');
  const logFolder = mkdtempSync('/tmp/clean-tui-');
  now += 1000;
  await emit('message_start', {message: assistant([], 'Next', now)});
  const audit = {type: 'toolCall', id: 'audit', name: 'bash', arguments: {command: `run-audit > ${logFolder}/audit.log 2>&1; echo "exit $?"`}};
  await emit('message_start', {message: assistant([audit])});
  const auditRow = create(audit);
  await emit('tool_execution_start', {toolCallId: 'audit', toolName: 'bash', args: audit.arguments});
  now += 312000;
  assert.match(text(auditRow, 160), /⎿  5m 12s · \$ run-audit .*\n\s*No output yet$/, 'a long call shows how long it has run, and that it printed nothing');
  writeFileSync(`${logFolder}/audit.log`, 'one\ntwo\nthree\nfour\n');
  now += 1000;
  assert.match(text(auditRow, 160), /5m 13s · .*\n\s*Output goes to .*audit.log\n\s*two\n\s*three\n\s*four$/, 'output sent to a file is read from there');
  auditRow.updateResult({content: [{type: 'text', text: 'printed'}], isError: false}, true);
  assert.match(text(auditRow, 160), /5m 13s · .*\n\s*printed$/, 'what the command prints itself comes first');
  click(auditRow);
  clickLine(auditRow, 2);
  assert.match(text(auditRow, 160), /5m 13s · Bash[\s\S]*run-audit[\s\S]*⎿  printed\s*$/, 'an opened running call shows its output so far');
  rmSync(logFolder, {recursive: true});
  const looping = {type: 'toolCall', id: 'looping', name: 'codemode', arguments: {code: 'run()'}};
  now += 1000;
  await emit('message_start', {message: assistant([], 'Next', now)});
  await emit('message_start', {message: assistant([looping])});
  const loopingRow = create(looping);
  await emit('tool_execution_start', {toolCallId: 'looping/1', toolName: 'bash', args: {command: 'bun test'}, parentToolCallId: 'looping'});
  await emit('tool_execution_update', {toolCallId: 'looping/1', toolName: 'bash', args: {command: 'bun test'}, partialResult: {content: [{type: 'text', text: '3 pass'}]}});
  assert.match(text(loopingRow), /⎿  \$ bun test\n\s*3 pass$/, 'a command inside a script shows its output too');
  console.log('PASS shell commands are summarized by what they do, and waits by what they wait for');

  entries = [];
  components = [];
  await emit('session_start');
  const edit = {type: 'toolCall', id: 'edit', name: 'edit', arguments: {path: '/tmp/src/app.ts', edits: [{oldText: 'b', newText: 'B'}]}};
  const script = {type: 'toolCall', id: 'script', name: 'codemode', arguments: {code: 'await tools.read({path: "x"})'}};
  const readBefore = call('read-before');
  await emit('message_start', {message: assistant([readBefore, edit, script])});
  const [rb, e, sc] = [readBefore, edit, script].map((part) => create(part));
  assert.match(text(rb), /Reading 1 file, running 1 script…$/m, 'edits are shown, not counted; an idle script counts as a script');
  assert.match(text(e), /● Update\(src\/app.ts\)$/, 'a running edit shows its path while collapsed');
  const editResult = {role: 'toolResult', toolCallId: 'edit', toolName: 'edit', timestamp: now, isError: false, content: [{type: 'text', text: 'ok'}], details: {diff: ' 1 a\n-2 b\n+2 B\n 3 c'}};
  await emit('tool_execution_end', {toolCallId: 'edit', toolName: 'edit', result: editResult, isError: false});
  e.updateResult(editResult);
  assert.match(text(e), /● Update\(src\/app.ts\)\n.*⎿  Added 1 line, removed 1 line\n\s*1  a\n\s*2 -b\s*\n\s*2 \+B\s*\n\s*3  c$/, 'a finished edit shows its diff with line numbers while collapsed');
  const editLines = e.render(80);
  assert.match(editLines.find((line) => strip(line).includes('2 -b')), /\x1b\[48;2;/, 'a removed line sits on a background');
  assert.ok(editLines.every((line) => visibleWidth(line) <= 80), 'diff rows fill the width without passing it');
  await emit('tool_execution_start', {toolCallId: 'script/1', toolName: 'read', args: {path: 'x'}, parentToolCallId: 'script'});
  await emit('tool_execution_start', {toolCallId: 'script/2', toolName: 'edit', args: {path: '/tmp/lib.ts', edits: [{oldText: 'x', newText: 'y'}]}, parentToolCallId: 'script'});
  assert.match(text(sc), /● Update\(lib.ts\)$/, 'a running edit inside codemode shows its path straight away');
  await emit('tool_execution_end', {toolCallId: 'script/2', toolName: 'edit', result: {content: [], details: {diff: '-7 x\n+7 y'}}, isError: false, parentToolCallId: 'script'});
  assert.match(text(rb), /Reading 2 files… · 1 of 3 done$/m, "a script is described by the calls it made");
  assert.match(text(sc), /Update\(lib.ts\)\n.*Added 1 line, removed 1 line\n\s*7 -x\s*\n\s*7 \+y/, 'an edit inside codemode shows its diff under the hidden script');
  assert.doesNotMatch(text(sc), /codemode|tools\.read/, 'the script itself stays hidden');
  const scriptResult = {role: 'toolResult', toolCallId: 'script', toolName: 'codemode', timestamp: now, isError: false, content: [{type: 'text', text: 'done'}], details: {calls: []},
    nestedCalls: {complete: true, calls: [{id: 'script/1', name: 'read', arguments: {path: 'x'}, status: 'ok'}, {id: 'script/2', name: 'edit', arguments: {path: '/tmp/lib.ts', edits: [{oldText: 'x', newText: 'y'}]}, status: 'ok'}]}};
  await emit('message_end', {message: scriptResult});
  sc.updateResult(scriptResult);
  assert.equal((text(sc).match(/Update\(lib.ts\)/g) ?? []).length, 1, 'the record on the result does not repeat live edits');
  click(rb);
  assert.match(text(e), /Update\(src\/app.ts\)\n.*Added 1 line[\s\S]*2 -b/, 'opening the group keeps the diff view for edits');
  assert.match(text(rb), /● Script\(Read 1 file\)/, 'opening the group summarizes the script');
  assert.match(text(sc), /Update\(lib.ts\)[\s\S]*7 \+y\s*$/, 'and still shows its edits');
  ctx.ui.setToolsExpanded(true);
  assert.doesNotMatch(text(e), /Update\(src\/app.ts\)/, 'Ctrl+O hands edits back to Pi\'s own renderer');
  ctx.ui.setToolsExpanded(false);

  entries = [assistant([script], '', 1000), {...scriptResult, timestamp: 3000}].map(entry);
  components = [];
  await emit('session_start');
  const resumed = create(script);
  resumed.updateResult(scriptResult);
  assert.match(text(resumed), /Read 1 file\n\n.*Update\(lib.ts\)\n.*Added 1 line, removed 1 line\n\s*-x\s*\n\s*\+y/, 'a resumed script rebuilds its edits from the recorded arguments');
  assert.doesNotMatch(text(resumed), /\d x|\d y/, 'rebuilt diffs have no line numbers, since they would count from the replaced text');
  const write = {type: 'toolCall', id: 'write', name: 'write', arguments: {path: '/tmp/new.ts', content: 'a\nb\nc\n'}};
  entries = [assistant([write], '', 1000), {role: 'toolResult', toolCallId: 'write', toolName: 'write', timestamp: 1000, isError: false, content: [{type: 'text', text: 'ok'}]}].map(entry);
  await emit('session_start');
  const w = create(write);
  w.updateResult({content: [{type: 'text', text: 'ok'}], isError: false});
  assert.match(text(w), /● Write\(new.ts\)\n.*⎿  Wrote 3 lines\n\s*1 a\n\s*2 b\n\s*3 c$/);

  const tabbed = {...scriptResult, nestedCalls: {complete: false, calls: [
    {id: 'script/1', name: 'edit', arguments: {path: '/tmp/tabs.ts', edits: [{oldText: '\t\tbar();', newText: '\t\tbaz();'}]}, status: 'ok'},
    {id: 'script/2', name: 'write', argumentsBytes: 20480, status: 'ok'},
    {id: 'script/3', name: 'edit', arguments: {path: '/tmp/late.ts', edits: []}, status: 'unfinished'},
  ]}};
  entries = [assistant([script], '', 1000), {...tabbed, timestamp: 3000}].map(entry);
  await emit('session_start');
  const rebuilt = create(script);
  rebuilt.updateResult(tabbed);
  assert.match(text(rebuilt), /-( {6})bar\(\);\s*\n\s*\+ {6}baz\(\);/, 'rebuilt diffs keep tab indentation');
  assert.match(text(rebuilt), /Write\(path not recorded\)/, 'a nested call too large to record says so instead of showing no path');
  assert.match(text(rebuilt), /● Update\(late.ts\)\n.*⎿  Still running when the script finished/, 'an edit still running when the script finished is not shown as applied');
  click(rebuilt);
  assert.match(text(rebuilt), /Update\(late.ts\)\n.*Still running when the script finished/, 'opening the group still shows why');

  const failing = {type: 'toolCall', id: 'failing', name: 'edit', arguments: {path: '/tmp/a.ts', edits: [{oldText: 'q', newText: 'r'}]}};
  const nextEdit = {type: 'toolCall', id: 'second-edit', name: 'edit', arguments: {path: '/tmp/b.ts', edits: [{oldText: 'q', newText: 'r'}]}};
  entries = [assistant([failing, nextEdit], '', 1000)].map(entry);
  await emit('session_start');
  const [f, s2] = [failing, nextEdit].map((part) => create(part));
  f.updateResult({content: [{type: 'text', text: 'Could not find the exact text in /tmp/a.ts.'}], isError: true});
  s2.updateResult({content: [{type: 'text', text: 'ok'}], isError: false, details: {diff: '-1 q\n+1 r'}});
  assert.match(text(f), /● Update\(a.ts\)\n.*⎿  Could not find the exact text in \/tmp\/a.ts.$/, 'a failed edit shows the first line of its error');
  assert.match(text(s2), /^\n.*Update\(b.ts\)/, 'each edit row starts with its own blank line');
  click(f);
  assert.match(text(f), /Update\(a.ts\)\n.*Could not find the exact text/, 'opening the group still shows why an edit failed');
  for (const width of [80, 20, 4, 1]) assert.ok([...e.render(width), ...sc.render(width)].every((line) => visibleWidth(line) <= width));
  console.log('PASS edits and writes stay visible as diffs, including inside codemode and after resume');

  const clickOn = (component, pattern) => {
    const lines = component.render(80);
    const y = lines.findIndex((line) => pattern.test(strip(line)));
    assert.notEqual(y, -1, `${pattern} is on screen`);
    return component.handleMouse({type: 'click', button: 'left', x: 1, y, screenX: 1, screenY: y, width: 80, height: lines.length, shift: false, alt: false, ctrl: false, clickCount: 1})?.handled ?? false;
  };
  const numbered = (count) => Array.from({length: count}, (_, i) => `line${i + 1}`);
  const editOf = (id) => ({type: 'toolCall', id, name: 'edit', arguments: {path: `/tmp/${id}.txt`, edits: []}});
  const longEdit = editOf('long');
  const longWrite = {type: 'toolCall', id: 'long-write', name: 'write', arguments: {path: '/tmp/long-write.txt', content: numbered(14).join('\n')}};
  const longScript = {type: 'toolCall', id: 'long-script', name: 'codemode', arguments: {code: 'edit()'}};
  const scriptEdits = {...result('long-script'), nestedCalls: {complete: true, calls: ['one', 'two'].map((name) => ({id: `long-script/${name}`, name: 'write', arguments: {path: `/tmp/${name}.txt`, content: numbered(12).join('\n')}, status: 'ok'}))}};
  const longResult = (diff) => ({content: [{type: 'text', text: 'ok'}], isError: false, details: {diff}});
  const shortWrite = {type: 'toolCall', id: 'short', name: 'write', arguments: {path: '/tmp/short.txt', content: 'a\nb'}};
  entries = [assistant([longEdit, longWrite, longScript, shortWrite], '', 1000), scriptEdits].map(entry);
  components = [];
  await emit('session_start');
  const [le, lw, ls, short] = [longEdit, longWrite, longScript, shortWrite].map((part) => create(part));
  short.updateResult({content: [{type: 'text', text: 'ok'}], isError: false});
  le.updateResult(longResult(numbered(43).map((line, i) => `+${String(i + 1).padStart(2)} ${line}`).join('\n')));
  lw.updateResult({content: [{type: 'text', text: 'ok'}], isError: false});
  ls.updateResult(scriptEdits);
  assert.match(text(le), /line30\s*\n\s*… \+13 lines \(click to show\)$/, 'a long diff is cut at 30 lines and says how to see the rest');
  assert.equal(clickOn(le, /click to show/), true);
  assert.match(text(le), /line43\s*$/, 'a click shows the whole diff');
  assert.match(text(lw), /line10\s*\n\s*… \+4 lines \(click to show\)$/, 'other changes stay cut');
  le.invalidate();
  assert.match(text(le), /line43\s*$/, 'an opened diff stays open when its row is drawn again');
  assert.equal(clickOn(le, /line43/), true);
  assert.doesNotMatch(text(le), /line31/, 'a second click cuts it again');
  clickOn(lw, /Write\(long-write/);
  assert.match(text(lw), /line14\s*$/, 'a click shows a whole write');
  clickOn(ls, /Write\(two/);
  assert.match(text(ls), /one.txt[\s\S]*\+2 lines \(click to show\)[\s\S]*two.txt[\s\S]*line12\s*$/, 'changes inside one script open separately');
  ctx.ui.setToolsExpanded(true);
  lw.render(80);
  ctx.ui.setToolsExpanded(false);
  assert.doesNotMatch(text(lw), /line14/, 'Ctrl+O and back leaves every change cut');
  const shortBefore = text(short);
  clickOn(short, /Write\(short/);
  assert.equal(text(short), shortBefore, 'a change already shown whole looks the same after a click');
  console.log('PASS a click opens one long diff or write and leaves the others');

  const longLine = `start ${'word '.repeat(40)}end`;
  const proseEdit = editOf('prose');
  entries = [assistant([proseEdit], '', 1000)].map(entry);
  components = [];
  await emit('session_start');
  const prose = create(proseEdit);
  prose.updateResult(longResult(` 1 ${longLine}\n-2 ${longLine} old path\n+2 ${longLine} new path`));
  const proseRows = () => text(prose).split('\n');
  assert.equal(proseRows().findIndex((line) => /2 -start/.test(line)) - proseRows().findIndex((line) => /1 {2}start/.test(line)), 1, 'a long unchanged line takes one row');
  assert.match(proseRows().find((line) => /1 {2}start/.test(line)), /…$/);
  assert.match(text(prose), /old path\s*\n\s*2 \+start[\s\S]*new path\s*$/, 'changed lines wrap in full');
  clickOn(prose, /1 {2}start/);
  assert.match(text(prose), /1 {2}start[\s\S]*end\s*\n\s*2 -start/, 'a click wraps the unchanged line too');
  for (const width of [80, 20, 4, 1]) assert.ok([le, lw, ls, prose].every((component) => component.render(width).every((line) => visibleWidth(line) <= width)));
  console.log('PASS long unchanged lines take one row');

  const agesEdit = editOf('ages');
  entries = [assistant([agesEdit], '', 1000)].map(entry);
  components = [];
  await emit('session_start');
  const ages = create(agesEdit);
  ages.updateResult(longResult('     ...\n 230 a\n-231 b\n+231 B\n 232 c\n-233 d\n-234 e\n 235 f\n     ...\n 240 g\n-241 h\n+239 H\n 242 i\n     ...'));
  assert.deepEqual(text(ages).split('\n').slice(3).map((line) => line.trim()), ['230  a', '231 -b', '231 +B', '232  c', '233 -d', '234 -e', '233  f', '...', '238  g', '241 -h', '239 +H', '240  i'],
    'unchanged lines are numbered by the new file, and only gaps inside the diff are shown');
  console.log('PASS diff line numbers follow the new file');

  const wordEdit = {...editOf('words'), arguments: {path: '/tmp/words.ts', edits: []}};
  entries = [assistant([wordEdit], '', 1000)].map(entry);
  components = [];
  await emit('session_start');
  const marked = (diff) => {
    const component = create(wordEdit);
    component.updateResult(longResult(diff));
    const output = component.render(80).join('\n');
    return [...output.matchAll(/\x1b\[48;2;(?:4;71;0|92;2;0)m([\s\S]*?)\x1b\[48;/g)].map((match) => strip(match[1]));
  };
  assert.deepEqual(marked('-1 const path = "lib/twilio.ts";\n+1 const path = "spam/twilio.ts";'), ['lib', 'spam'], 'only the words that differ are marked');
  assert.deepEqual(marked('-1 const a = one;\n-2 const b = two;\n+1 const a = uno;\n+2 const b = dos;'), ['one', 'two', 'uno', 'dos'], 'lines replaced one for one are compared in order');
  assert.deepEqual(marked('-1 const total = add(a, b);\n+1 return null;'), [], 'a rewritten line is not marked');
  assert.deepEqual(marked('-1 const a = 1;\n+1 const a = 2;\n+2 const b = 3;'), [], 'uneven replacements are not marked');
  assert.deepEqual(marked(`-1 ${longLine} old\n+1 ${longLine} new`), ['old', 'new'], 'a mark on a wrapped row does not run into the space after it');
  console.log('PASS changed words are marked inside a replaced line');

  const failedAttempt = (errorMessage) => stripZones(new AssistantMessageComponent({...assistant([]), stopReason: 'error', errorMessage}).render(80).join('\n'));
  const stripZones = (rendered) => strip(rendered).replace(/\x1b\][^\x07]*\x07/g, '');
  const dropped = failedAttempt('Claude Code upstream connection lost before a response (status unknown, capture incomplete, relay failure Error: ssl/tls alert bad record mac (ERR_SSL_SSL/TLS_ALERT_BAD_RECORD_MAC))');
  assert.equal(dropped.trim(), '↻ Connection lost before a response', 'a failure Pi retries shows as one short dim line');
  assert.match(failedAttempt(`503 service unavailable ${'x'.repeat(200)}`).trim(), /^↻ 503 service unavailable x+…$/, 'a long retried error is cut to one row');
  assert.doesNotMatch(dropped, /^\s*Error: |bad record mac/m, 'only the start of a retried error shows, without Pi\'s red line');
  assert.match(failedAttempt('invalid x-api-key'), /Error: invalid x-api-key/, 'a failure Pi will not retry keeps its red error');
  const pipe = {...assistant([], '', 123), stopReason: 'error', errorMessage: 'Connection error.: write EPIPE'};
  const lost = {...pipe, timestamp: 456, errorMessage: 'Claude Code upstream connection lost before a response (status unknown)'};
  const failure = new AssistantMessageComponent(pipe);
  await emit('message_end', {message: pipe});
  assert.deepEqual(failure.render(80), [], 'no retry row while waiting');
  await emit('message_end', {message: assistant([], 'Recovered')});
  await emit('agent_settled');
  assert.deepEqual(failure.render(80), [], 'recovered attempt stays hidden');
  await emit('message_end', {message: lost});
  await emit('agent_settled');
  assert.match(text(new AssistantMessageComponent(lost)), /Connection lost/, 'terminal failure remains visible');
  entries = [pipe, lost, assistant([], 'Recovered')].map(entry);
  await emit('session_start');
  for (const message of [pipe, lost]) assert.deepEqual(new AssistantMessageComponent(message).render(80), []);
  entries = [pipe, lost].map(entry);
  await emit('session_start');
  assert.match(text(new AssistantMessageComponent(lost)), /Connection lost/, 'terminal failure survives reload');
  console.log('PASS retried connection failures are quiet; final errors stay visible');

  entries = [];
  components = [];
  await emit('session_start');
  const search = {type: 'toolCall', id: 'search', name: 'web_search', arguments: {query: 'x'}};
  await emit('message_start', {message: assistant([search])});
  const ws = create(search);
  ws.updateResult({content: [{type: 'text', text: 'Open the curator manually: http://127.0.0.1:9/x'}], isError: false}, true);
  assert.match(text(ws), /http:\/\/127\.0\.0\.1:9\/x/, 'a running package tool shows its progress while the group is collapsed');
  ws.updateResult({content: [{type: 'text', text: 'final results'}], isError: false});
  assert.doesNotMatch(text(ws), /final results|127\.0\.0\.1/, 'its finished output folds away again');
  console.log('PASS package tools show progress while running');

  const headings = (markdown, isStreaming = false) => extension.markdownTransformer.transformer(markdown, {isStreaming, messageType: 'assistant'}).replaceAll('\u2060', '');
  const sections = new AssistantMessageComponent(assistant([], 'Done.\n\n**Removed**\n- one\n\n**Tests:** it builds.\n\n## Next\n\nMore.'), false, undefined, undefined, 1, [extension.markdownTransformer.transformer]);
  assert.deepEqual(stripZones(sections.render(40).join('\n')).split('\n').map((line) => line.trim()), ['', '● Done.', '', 'Removed', '- one', '', 'Tests', 'It builds.', '', 'Next', 'More.'], 'a heading sits right on top of its section');
  assert.equal(headings('Done.\n\n**Removed**\n- **Docs:** two\n\n**Tests:** it builds:\n- one'), 'Done.\n\n## Removed\n\n- **Docs:** two\n\n## Tests\n\nIt builds:\n- one', 'labels that start a section become headings');
  assert.equal(headings('### Next'), '## Next');
  for (const same of ['**Two files** changed.', '**A:** one\n**B:** two', '```\n\n**Raw**\n```', 'text\n**Label:** more']) assert.equal(headings(same), same);
  assert.equal(headings('**Removed**', true), '**Removed**', 'a label still streaming waits for the rest of its line');
  console.log('PASS section labels in replies are drawn as headings');

  let footerFactory;
  const footerCtx = {
    ...ctx, cwd: '/tmp', model: {id: 'local-model', contextWindow: 1000},
    getContextUsage: () => undefined,
    sessionManager: {...ctx.sessionManager, getEntries: () => [], getSessionName: () => undefined},
    ui: {...ctx.ui, setFooter(factory) { footerFactory = factory; }},
  };
  entries = [];
  await emit('session_start', {}, footerCtx);
  const footer = footerFactory({requestRender() {}}, theme, {onBranchChange: () => () => {}, getGitBranch: () => undefined, getExtensionStatuses: () => new Map()});
  const speedLine = (width = 100) => strip(footer.render(width)[0]);
  async function reply({output, milliseconds, usage, timings, stopReason = 'stop'}) {
    const message = assistant([], 'hi');
    message.usage.output = output;
    message.stopReason = stopReason;
    await emit('turn_start');
    await emit('message_start', {message});
    await emit('message_update', {message});
    now += milliseconds;
    if (timings) await emit('provider_stream_event', {data: {choices: [{delta: {}, finish_reason: 'stop'}], timings}});
    if (usage) await emit('provider_stream_event', {data: {choices: [], usage}});
    await emit('message_end', {message});
  }
  const reported = (cached, prompt, output) => ({prompt_tokens: 5000, prompt_tokens_details: {cached_tokens: cached}, prompt_tokens_per_second: prompt, generation_tokens_per_second: output});
  assert.doesNotMatch(speedLine(), /tok\/s/, 'no speed shows before the first reply');
  await reply({output: 40, milliseconds: 1000, usage: reported(0, 463.5, 51.2)});
  assert.match(speedLine(), /prompt 464 · 51 tok\/s  local-model\s*$/, 'the rates the server reports show beside the model');
  await reply({output: 40, milliseconds: 1000, usage: reported(4990, 43, 60)});
  assert.match(speedLine(), /prompt 464 · 60 tok\/s/, 'a mostly cached prompt keeps the last prompt rate');
  await reply({output: 900, milliseconds: 1000, stopReason: 'aborted'});
  assert.match(speedLine(), /prompt 464 · 60 tok\/s/, 'an aborted reply is ignored');
  assert.match(speedLine(25), /local-model/, 'a narrow footer keeps the model');
  assert.doesNotMatch(speedLine(25), /tok\/s/, 'a narrow footer drops the speed');
  await emit('model_select');
  assert.doesNotMatch(speedLine(), /tok\/s/, 'changing model clears the speed');
  await reply({output: 160, milliseconds: 2000});
  assert.match(speedLine(), /  80 tok\/s  local-model/, 'without reported rates the output rate is measured');
  await reply({output: 160, milliseconds: 10});
  assert.match(speedLine(), /  80 tok\/s/, 'a buffered reply is not measured');
  await reply({output: 22, milliseconds: 10, timings: {prompt_n: 7054, cache_n: 0, prompt_per_second: 812.4, predicted_per_second: 95.3}, usage: {prompt_tokens: 7054, prompt_tokens_details: {cached_tokens: 0}}});
  assert.match(speedLine(), /prompt 812 · 95 tok\/s/, 'Splash timings show beside the model');
  footerCtx.model = {id: 'claude-opus-5-5', provider: 'claude-code', contextWindow: 1000};
  assert.match(speedLine(), /opus-5\.5\s*$/, 'the subscription has no label');
  footerCtx.model = {...footerCtx.model, provider: 'anthropic'};
  assert.match(speedLine(), /opus-5\.5 · api\s*$/, 'paid API credits are labelled');
  footer.dispose();
  await emit('session_shutdown');
  console.log('PASS footer shows reply speed and API billing');

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  const imageCall = call('image');
  entries = [entry(assistant([imageCall], '', 1000), 0)];
  await emit('session_start');
  setCapabilities({images: 'kitty', trueColor: true, hyperlinks: true});
  const image = create(imageCall, {showImages: true});
  image.updateResult({content: [{type: 'image', data: png, mimeType: 'image/png'}], isError: false});
  assert.ok(image.render(80).join('\n').includes('\x1b_G'), 'Stock Pi renders images outside custom tool renderers');
  resetCapabilitiesCache();
  console.log('CONFIRMED LIMIT: native inline images remain visible when a group is collapsed');

  const messages = [
    {role: 'user', content: 'Check the prototype.', timestamp: 1000},
    assistant([call('fixture-a'), call('fixture-b', 'bash'), call('fixture-c'), call('fixture-d')], '', 2000),
    result('fixture-a', 20000), result('fixture-b', 33000, true), result('fixture-c', 21000), result('fixture-d', 22000),
    assistant([], 'Finished. The grouped output is display-only.', 34000),
  ];
  const fixture = [{type: 'session', version: 3, id: 'compact-group-prototype', timestamp: new Date(1000).toISOString(), cwd: '/tmp'}, ...messages.map((message, i) => ({...entry(message, i), parentId: i ? `entry-${i-1}` : null}))];
  writeFileSync('/tmp/pi-clean-tui-fixture.jsonl', fixture.map((row) => JSON.stringify(row)).join('\n') + '\n');
  console.log('Fixture ready: /tmp/pi-clean-tui-fixture.jsonl');
} finally {
  Date.now = realNow;
  resetCapabilitiesCache();
}
