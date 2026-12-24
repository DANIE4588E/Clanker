import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/lib/chatDetails.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const withAbsorbed = (blocks) => (blocks ?? []).flatMap((b) => [...withAbsorbed(b.children), b]);
const module = { exports: {} };
new Function('require', 'module', 'exports', outputText)((name) => {
  if (name === './context') return { withAbsorbed };
  throw new Error(`Unexpected import ${name}`);
}, module, module.exports);
const { chatDetails, spanText } = module.exports;

const user = (createdAt) => ({ id: `u${createdAt}`, role: 'user', content: [], createdAt, status: 'done' });
const reply = (createdAt, steps, content = [], more) => ({ id: `r${createdAt}`, role: 'assistant', model: 'big', content, createdAt, status: 'done', steps, ...more });
const call = (name, durationMs, more) => ({ type: 'tool', id: name, name, input: {}, status: 'done', durationMs, ...more });
const block = (createdAt, more) => ({ id: `b${createdAt}`, start: 'a', end: 'b', summary: 's', createdAt, ...more });

test('time is split between waiting, writing, tools and the user', () => {
  const d = chatDetails({
    messages: [
      user(0),
      reply(1, [
        { tokens: 100, ms: 2000, input: 1000, cached: 0, at: 1, wait: 500, took: 2600 },
        { tokens: 50, ms: 1000, input: 3000, cached: 2000, at: 9000, wait: 1500, took: 2500 },
      ], [
        call('run_shell', 9000, { waitedMs: 6000 }),
        call('ask_user', 20_000),
        call('read_file', 100, { status: 'error' }),
        call('read_file', 200),
        { type: 'tool', id: 'x', name: 'read_file', input: {}, status: 'running' },
      ]),
    ],
  });
  assert.deepEqual(d.time, { waiting: 2000, writing: 3100, tools: 3300, you: 26_000 });
  assert.equal(d.firstToken, 1000);
  assert.equal(d.untimed, 0);
  assert.deepEqual(d.tools.map((t) => [t.label, t.calls, t.failed, t.ms]), [['run_shell', 1, 0, 3000], ['read_file', 2, 1, 300], ['ask_user', 1, 0, 0]]);
  assert.deepEqual([d.input, d.tokens, d.cached, d.cacheHit], [4000, 150, 2000, 0.5]);
});

test('older replies count the time they recorded, and say what is missing', () => {
  const d = chatDetails({ messages: [reply(1, [{ tokens: 100, ms: 2000, input: 1000 }, { tokens: 5, ms: 0 }])] });
  assert.deepEqual(d.time, { waiting: 0, writing: 2000, tools: 0, you: 0 });
  assert.equal(d.untimed, 2);
  assert.equal(d.cacheHit, undefined);
  assert.equal(d.points.length, 1, 'a response with no size has no place on the chart');
  assert.equal(d.points[0].at, 1);
});

test('subagents started together take as long as the longest of them', () => {
  const run = { steps: [{ tokens: 10, ms: 1, input: 90 }], content: [{ type: 'tool', id: 'n', name: 'spawn_agent', input: {}, status: 'done', agent: { steps: [{ tokens: 1, ms: 1 }], content: [] } }] };
  const spawn = (ms, step) => call('spawn_agent', ms, { step, agent: run });
  const d = chatDetails({ messages: [reply(1, [], [spawn(5000, 's1'), spawn(8000, 's1'), spawn(6000, 's1'), spawn(1000, 's2')])] });
  assert.equal(d.time.tools, 9000);
  assert.equal(d.tools[0].ms, 20_000, 'the tool list still adds them up');
  assert.deepEqual(d.agents, { count: 8, tokens: 404 });
});

test('a response is counted under the model that made it', () => {
  const d = chatDetails({
    messages: [
      reply(1, [{ tokens: 100, ms: 1000, input: 10, cached: 5 }, { tokens: 30, ms: 100, input: 10, model: 'small' }]),
      reply(2, [{ tokens: 100, ms: 3000, input: 10, cached: 10 }]),
    ],
  });
  assert.deepEqual(d.models, [
    { model: 'big', responses: 2, input: 20, tokens: 200, speed: 50, cacheHit: 0.75 },
    { model: 'small', responses: 1, input: 10, tokens: 30, speed: 300 },
  ]);
});

test('compressions land on the first request sent after them', () => {
  const step = (at, input) => ({ tokens: 1, ms: 1, input, at, took: 1 });
  const messages = [reply(100, [step(100, 10), step(200, 20), step(300, 8)]), user(400), reply(500, [step(500, 9)])];
  const d = chatDetails({
    messages,
    // Two blocks made in one go, one since absorbed, and a /compact between the replies.
    compressions: [block(450, { compacted: 9, children: [block(250, { saved: 5 }), block(250, { saved: 7 })] }), block(900, { auto: true })],
  });
  assert.deepEqual(d.compressions, [{ at: 250, by: 'model', saved: 12 }, { at: 450, by: 'you' }, { at: 900, by: 'app' }]);
  assert.deepEqual(d.points.map((p) => p.folds.map((f) => f.at)), [[], [], [250], [450]]);
});

test('in older replies they land where the context dropped', () => {
  const step = (input) => ({ tokens: 1, ms: 1, input });
  const messages = [reply(100, [step(10), step(30), step(12), step(14)]), reply(500, [{ ...step(16), at: 500 }])];
  const folds = (compressions) => chatDetails({ messages, compressions }).points.findIndex((p) => p.folds.length);
  assert.equal(folds([block(250, { auto: true })]), 2, 'not on the newer reply, though only that one says when it was sent');
  assert.equal(chatDetails({ messages: [reply(100, [step(10), step(12)])], compressions: [block(250)] }).points.some((p) => p.folds.length), false);
  assert.doesNotThrow(() => chatDetails({ messages: [], compressions: [block(1)] }));
});

test('spans read naturally', () => {
  assert.deepEqual([0, 400, 9940, 9960, 59_600, 60_000, 185_000, 3_600_000, 4_800_000].map(spanText), ['0s', '0.4s', '9.9s', '10s', '1m', '1m', '3m 5s', '1h', '1h 20m']);
});
