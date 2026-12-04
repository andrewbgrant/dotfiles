import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadExtensions } from '/Users/andrewgrant/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js';
import { withBuiltInRenderers } from '/Users/andrewgrant/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/core/tools/renderers/index.js';
import { ToolExecutionComponent } from '/Users/andrewgrant/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/tool-execution.js';
import { initTheme } from '/Users/andrewgrant/.bun/install/global/node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js';
import { setCapabilities, resetCapabilitiesCache, visibleWidth } from '/Users/andrewgrant/.bun/install/global/node_modules/@earendil-works/pi-tui/dist/index.js';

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
    setHiddenThinkingLabel() {},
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
    : withBuiltInRenderers(part.name, undefined);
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
  assert.equal(a.render(80).length, 2);
  assert.match(text(a), /Working for 0s · 2 tool calls/);
  assert.deepEqual(b.render(80), []);
  now = 4000;
  await finish(b, second.id, true);
  assert.match(text(a), /Working for 3s · 2 tool calls · 1 failed$/);
  now = 5000;
  await finish(a, first.id);
  assert.match(text(a), /▸ Worked for 4s · 2 tool calls · 1 failed$/);
  assert.doesNotMatch(text(a), /first output|second output/);
  assert.deepEqual(b.render(80), []);
  click(a);
  assert.match(text(a), /▾ Worked.*\n.*read first.txt/);
  assert.match(text(b), /bash.*printf hello/);
  assert.match(text(b), /second output/);
  assert.doesNotMatch(text(a), /first output/);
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
  assert.match(text(a), /3 tool calls/);
  now = 8000;
  await finish(c, third.id);
  assert.match(text(a), /Worked for 7s · 3 tool calls · 1 failed$/);
  await emit('tool_execution_start', {toolCallId: 'third/0', toolName: 'bash', args: {}, parentToolCallId: third.id});
  assert.match(text(a), /3 tool calls/);
  now = 9000;
  await emit('message_start', {message: assistant([], 'A visible answer', now)});
  const fourth = call('fourth');
  await emit('message_start', {message: assistant([fourth])});
  const d = create(fourth);
  now = 10000;
  await finish(d, fourth.id);
  assert.match(text(d), /Worked for 1s · 1 tool call$/);
  assert.match(text(a), /Worked for 7s · 3 tool calls/);
  console.log('PASS tool-only turns and hidden thinking share a group; visible prose breaks it; nested calls excluded');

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
  assert.match(text(ha), /Worked for 6s · 3 tool calls · 1 failed$/);
  assert.deepEqual(hb.render(80), []);
  assert.deepEqual(hc.render(80), []);
  assert.match(text(aborted), /Worked for 2s · 1 tool call · 1 failed$/);
  assert.doesNotMatch(text(aborted), /Operation aborted/);
  click(aborted);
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
    assert.match(text(restored), /Worked for 3s · 1 tool call/);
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
  assert.match(text(retiring), /Worked for 3s · 1 tool call/);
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
  assert.match(text(fresh), /Working for 0s · 1 tool call/);
  assert.doesNotMatch(text(fresh), /retiring/);
  assert.doesNotThrow(() => retiring.render(80));
  console.log('PASS stale-context rendering, shutdown, and fresh-session tool grouping');

  entries = [];
  components = [];
  await emit('session_start');
  const bash = (id, command) => ({type: 'toolCall', id, name: 'bash', arguments: {command}});
  const look = call('look');
  const spawn = bash('spawn', `rex window new scout --focus=false -c "$PWD" -- pi \\\n  --model claude-code/claude-opus-5-5 \\\n  "You are subagent 'scout'. Orchestrator pane: $REX_BLOCK.\nTask: find the auth code\nReport file paths."`);
  const tell = bash('tell', 'rex send -w scout "[from orchestrator] also check migrations" && rex send-key -w scout enter');
  const report = bash('report', 'rex send -b block:01a2 "[from scout] done, see /tmp/scout.md" && rex send-key -b block:01a2 enter');
  const close = bash('close', 'rex window close scout');
  await emit('message_start', {message: assistant([look, spawn, tell, report, close])});
  const [l, s, t, r, x] = [look, spawn, tell, report, close].map((part) => create(part));
  assert.match(text(l), /Working for 0s · 5 tool calls$/);
  assert.match(text(s), /^\s+· ⏵ scout find the auth code$/);
  await finish(s, spawn.id);
  assert.match(text(s), /^\s+⏵ scout find the auth code$/);
  assert.match(text(t), /· → scout also check migrations$/);
  assert.match(text(r), /· → orchestrator done, see \/tmp\/scout.md$/);
  assert.deepEqual(x.render(80), []);
  const both = create(bash('both', 'rex window new a -- pi "Task: one" & rex window new b -- pi "Task: two"'));
  click(l);
  assert.match(text(both), /· ⏵ a one\n\s+· ⏵ b two$/);
  const transform = extension.markdownTransformer.transformer;
  assert.equal(transform('[from scout] done', {messageType: 'user'}), '**← scout** done');
  assert.equal(transform('see [from scout] above', {messageType: 'user'}), 'see [from scout] above');
  console.log('PASS subagent spawn and message rows stay visible in a collapsed group; incoming messages are labelled');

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
  writeFileSync('/tmp/pi-compact-groups-fixture.jsonl', fixture.map((row) => JSON.stringify(row)).join('\n') + '\n');
  console.log('Fixture ready: /tmp/pi-compact-groups-fixture.jsonl');
} finally {
  Date.now = realNow;
  resetCapabilitiesCache();
}
