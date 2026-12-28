// What keeps an Orchestrator's planner cheap: the executor's work in brief, and a prompt cache it can
// still read after the executor's turns.
//
// Runs with: node --test scripts/test-orchestrator-savings.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const lib = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib');
const stubs = {
  '@/store/chats': { messageText: () => 'Build it', useChats: { getState: () => ({ conversations: {} }) } },
  './tools/describe': { describeCall: (name) => name },
  './http': {},
};
const loaded = new Map();
function load(file) {
  if (loaded.has(file)) return loaded.get(file);
  const exports = {};
  loaded.set(file, exports);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const require = (key) => {
    if (stubs[key]) return stubs[key];
    const to = key.startsWith('.') && `${path.resolve(path.dirname(file), key)}.ts`;
    return to && existsSync(to) ? load(to) : {};
  };
  new Function('exports', 'require', outputText)(exports, require);
  return exports;
}
const { buildWire, unitsOf, visibleTokens } = load(path.join(lib, 'context.ts'));
const { buildAnthropicBody, cacheEndOf, keepCacheEnd } = load(path.join(lib, 'providers', 'anthropic.ts'));

const PLANNER = JSON.stringify(['a', 'strong']);
const EXECUTOR = JSON.stringify(['b', 'cheap']);
const LONG = `START ${'x'.repeat(20_000)} END`;
let serial = 0;
const call = (role, name, input, output) => ({
  type: 'tool', id: `c${++serial}`, step: `s${serial}`, name, input, output, status: 'done', role,
  orchestratorSource: role === 'planner' ? PLANNER : EXECUTOR,
});
const chat = (...content) => [
  { id: 'u', role: 'user', status: 'done', content: [{ type: 'text', text: 'Build it' }] },
  { id: 'r', role: 'assistant', status: 'done', content },
];
const wire = (messages, brief, source = PLANNER) =>
  buildWire(unitsOf(messages), [], {
    endpointType: 'anthropic', withTools: true, tagged: true, orchestratorSource: source, brief: brief === PLANNER ? 'planner' : brief === EXECUTOR ? 'executor' : undefined, readBase64: async () => null,
  });

test('each role sees its own full work, shared decisions and compact peer receipts even with the same model', async () => {
  const messages = chat(
    call('planner', 'read_file', { path: 'a' }, LONG),
    call('planner', 'orchestrator_handoff', { summary: 'Integrate' }, 'ok'),
    { ...call('executor', 'write_file', { path: 'game.html', content: LONG }, 'Written'), orchestratorSource: PLANNER },
    { ...call('executor', 'run_shell', { command: 'test' }, LONG), status: 'error', images: [{ file: 'skip' }] },
    call('executor', 'ask_user', {}, 'Blue'),
    call('executor', 'orchestrator_handoff', { summary: 'Blocked' }, 'ok'),
  );
  const seen = await wire(messages, PLANNER);
  const calls = seen.flatMap(m => m.toolCalls ?? []);
  assert.deepEqual(calls.map(c => c.name), ['read_file', 'orchestrator_handoff', 'ask_user', 'orchestrator_handoff']);
  assert.ok(seen[2].results[0].output.includes(LONG));
  assert.match(JSON.stringify(seen), /m4.*game.html.*m5.*run_shell error.*END.*Blue.*Blocked/);
  const other = await wire(messages, EXECUTOR, EXECUTOR);
  assert.equal(other.flatMap(m => m.toolCalls ?? []).find(c => c.name === 'write_file').input.content, LONG);
  assert.match(other[1].text, /m2.*read_file a/);
  assert.match(JSON.stringify(other), /Integrate/);
  assert.equal(messages[1].content[2].input.content, LONG);
  const units = unitsOf(messages);
  for (const [role, min] of [['planner', 9500], ['executor', 4800]]) {
    assert.ok(visibleTokens(units, []) - visibleTokens(units, [], undefined, role) > min);
  }
  assert.equal((await wire(messages)).flatMap(m => m.toolCalls ?? []).length, 6);
});

const endpoint = { id: 'a', type: 'claude', baseUrl: 'https://api.anthropic.com', models: [] };
const body = (messages, more = {}) =>
  buildAnthropicBody({ endpoint, model: 'claude-opus-5-6', messages, system: 'You are Clanker.', systemPrefix: 'Prefix.', ...more });
const marks = (b) => b.messages.flatMap((m, i) => (m.content.some((c) => c.cache_control) ? [i] : []));
const breakpoints = (b) => [...b.system, ...b.messages.flatMap((m) => m.content)].filter((c) => c.cache_control);

test('the planner marks where its last request ended, however much the executor added', async () => {
  const work = (n) => Array.from({ length: n }, () => call('executor', 'run_shell', { command: 'x' }, 'ok'));
  const start = [call('planner', 'read_file', { path: 'a' }, 'a'), call('planner', 'orchestrator_handoff', { summary: 'Go' }, 'ok')];
  const first = await wire(chat(start[0]), PLANNER);
  const sent = body(first);
  assert.deepEqual(marks(sent), [0, 2]);
  keepCacheEnd('c:planner', first);
  assert.equal(cacheEndOf('c:planner'), 0);
  assert.equal(cacheEndOf('c:executor'), undefined);

  const later = await wire(chat(...start, ...work(30)), PLANNER);
  const back = body(later, { cacheEnd: cacheEndOf('c:planner') });
  assert.equal(later.length, 6, '30 peer steps share one receipt message');
  assert.deepEqual(marks(back), [0, 4, 5]);
  // Up to that entry, the request is the one that wrote it.
  assert.deepEqual(back.messages[0], sent.messages[0]);
  assert.equal(breakpoints(back).length, 4, 'the API takes four at most');
});

test('a long cache is asked for of Anthropic itself only, on every breakpoint alike', async () => {
  const messages = await wire(chat(call('planner', 'read_file', { path: 'a' }, 'a')), PLANNER);
  const ttls = (b) => [...new Set(breakpoints(b).map((c) => c.cache_control.ttl))];
  assert.deepEqual(ttls(body(messages, { longCache: true })), ['1h']);
  assert.deepEqual(ttls(body(messages)), [undefined]);
  assert.deepEqual(ttls(body(messages, { longCache: true, endpoint: { ...endpoint, baseUrl: 'https://proxy.test' } })), [undefined]);
});
