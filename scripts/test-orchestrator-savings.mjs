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
    endpointType: 'anthropic', withTools: true, tagged: true, orchestratorSource: source, brief, readBase64: async () => null,
  });

test('the planner gets long executor calls shortened, and everything else whole', async () => {
  const messages = chat(
    call('planner', 'read_file', { path: 'a' }, LONG),
    call('planner', 'orchestrator_handoff', { summary: LONG }, 'ok'),
    call('executor', 'write_file', { path: 'game.html', content: LONG }, 'Written'),
    call('executor', 'run_shell', { command: 'test' }, LONG),
    call('executor', 'orchestrator_handoff', { summary: LONG }, 'ok'),
  );
  const seen = await wire(messages, PLANNER);
  const calls = seen.flatMap((m) => m.toolCalls ?? []);
  const results = seen.flatMap((m) => m.results ?? []);
  assert.ok(results[0].output.includes(LONG), 'its own reading');
  assert.equal(calls[1].input.summary, LONG);
  assert.equal(calls[2].input.path, 'game.html');
  assert.ok(calls[2].input.content.length < 500);
  assert.match(calls[2].input.content, /^START[\s\S]*characters left out[\s\S]*END$/);
  assert.ok(results[3].output.length < 1100);
  assert.match(results[3].output, /retrieve_output, ref m5, has it whole/);
  assert.match(results[3].output, /END$/, 'the end of a test run is where its verdict is');
  assert.equal(calls[4].input.summary, LONG, 'reports arrive whole');

  // The executor has it all, and nothing stored was changed.
  const own = await wire(messages, undefined, EXECUTOR);
  assert.equal(own.flatMap((m) => m.toolCalls ?? [])[2].input.content, LONG);
  assert.equal(messages[1].content[2].input.content, LONG);

  // The size estimate goes by what is sent.
  const units = unitsOf(messages);
  const saved = visibleTokens(units, []) - visibleTokens(units, [], undefined, PLANNER);
  assert.ok(saved > 9000 && saved < 10_100, `${saved}`);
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
  assert.deepEqual(marks(back), [0, later.length - 3, later.length - 1]);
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
