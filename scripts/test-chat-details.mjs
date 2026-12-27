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
const { agentDetails, chatDetails, spanText } = module.exports;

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
  assert.equal(d.agents.length, 8);
  assert.equal(d.agents.reduce((n, a) => n + a.tokens, 0), 404);
});

test('each subagent has its own numbers, and the key the Subagents tab finds it by', () => {
  const nested = call('spawn_agent', 1, { id: 'n', agent: { model: 'tiny', depth: 2, startedAt: 6, steps: [{ tokens: 1, ms: 1 }], content: [] } });
  const run = {
    model: 'small', depth: 1, startedAt: 5, content: [call('read_file', 300), nested],
    steps: [{ tokens: 10, ms: 100, input: 90, cached: 45, at: 5, wait: 50, took: 150 }, { tokens: 30, ms: 100, input: 110, cached: 105, at: 500, wait: 150, took: 250 }],
  };
  const d = chatDetails({ messages: [reply(1, [{ tokens: 7, ms: 1, input: 1 }], [call('spawn_agent', 1, { id: 's', agent: run })])] });
  assert.deepEqual(d.agents.map((a) => [a.key, a.tokens]), [['r1/s', 240], ['r1/s/n', 1]]);
  assert.equal(d.tokens, 7, 'the chat leaves them out');
  const own = agentDetails(run);
  assert.deepEqual([own.input, own.tokens, own.cached, own.cacheHit, own.firstToken], [200, 40, 150, 0.75, 100]);
  assert.deepEqual(own.time, { waiting: 200, writing: 200, tools: 301, you: 0 });
  assert.deepEqual(own.points.map((p) => p.input), [90, 110]);
  assert.equal(own.models[0].model, 'small');
});

test('an orchestrated chat splits its numbers between the planner and the executor', () => {
  const planner = { role: 'planner', model: 'big', endpointId: 'e' };
  const executor = { role: 'executor', model: 'small', endpointId: 'e' };
  const source = (r) => ({ orchestratorSource: JSON.stringify([r.endpointId, r.model]) });
  const d = chatDetails({
    messages: [
      reply(1, [{ tokens: 5, ms: 10, input: 50 }]),
      reply(2, [
        { tokens: 10, ms: 100, input: 100, cached: 50, ...planner },
        { tokens: 20, ms: 100, input: 200, cached: 200, ...executor },
        { tokens: 30, ms: 100, input: 300, cached: 150, ...planner },
      ], [
        call('read_file', 100, source(planner)),
        call('run_shell', 900, { ...source(executor), role: 'executor' }),
        call('edit_file', 50, source(executor)),
      ], { orchestration: { role: 'planner', model: 'big', reason: '', name: 'Duo' } }),
    ],
  });
  assert.deepEqual(d.orchestrators.map((o) => [o.name, o.roles.map((r) => [r.role, r.model, r.details.input])]), [['Duo', [['planner', 'big', 400], ['executor', 'small', 200]]]]);
  assert.deepEqual(d.points.map((p) => !!p.switched), [false, true, false, false], 'handing over is not a switch, leaving the plain model is');
  assert.deepEqual(d.roles.map((r) => [r.role, r.details.responses, r.details.input, r.details.tokens, r.details.cacheHit]), [['planner', 2, 400, 40, 0.5], ['executor', 1, 200, 20, 1]]);
  assert.deepEqual(d.roles.map((r) => r.details.tools.map((t) => t.label)), [['read_file'], ['run_shell', 'edit_file']]);
  assert.deepEqual(d.roles.map((r) => r.details.points.map((p) => p.input)), [[100, 300], [200]]);
  assert.equal(d.responses, 4, 'the chat still counts everything');
  assert.deepEqual(chatDetails({ messages: [reply(1, [{ tokens: 5, ms: 10 }])] }).roles, []);
});

test('each Orchestrator the chat moved between keeps its own numbers', () => {
  const step = (role, model, input, orchestrator) => ({ tokens: 1, ms: 1, input, role, model, endpointId: 'e', ...(orchestrator ? { orchestrator } : {}) });
  const by = (role, model) => ({ role, orchestratorSource: JSON.stringify(['e', model]) });
  const on = (name) => ({ orchestration: { role: 'planner', model: 'x', reason: '', name } });
  const d = chatDetails({
    messages: [
      reply(1, [step('planner', 'a', 1), step('executor', 'b', 2)], [call('one', 1, by('planner', 'a')), call('two', 1, by('executor', 'b'))], on('First')),
      // Cut off on First, carried on by Second, whose executor is First's too.
      reply(2, [step('planner', 'a', 4, 'First'), step('planner', 'c', 8, 'Second'), step('executor', 'b', 16, 'Second')], [call('three', 1, by('planner', 'c')), call('four', 1, by('executor', 'b'))], on('Second')),
      // Second given another planner in Settings.
      reply(3, [step('planner', 'd', 32)], [], on('Second')),
      reply(4, [{ tokens: 1, ms: 1, input: 64 }]),
      reply(5, [{ tokens: 1, ms: 1, input: 128, model: 'other' }]),
    ],
  });
  assert.deepEqual(d.orchestrators.map((o) => [o.name, o.roles.map((r) => [r.role, r.model, r.details.input, r.details.tools.map((t) => t.label).join()])]), [
    ['Second', [['planner', 'c', 8, 'three'], ['planner', 'd', 32, ''], ['executor', 'b', 16, 'four']]],
    ['First', [['planner', 'a', 5, 'one'], ['executor', 'b', 2, 'two']]],
  ]);
  assert.deepEqual(d.points.map((p) => !!p.switched), [false, false, false, true, false, true, true, true]);
  assert.deepEqual(d.roles[0].details.points.map((p) => !!p.switched), [false, false, true, true]);
});

test('two roles on one model are told apart by the role alone', () => {
  const step = (role) => ({ tokens: 1, ms: 1, role, model: 'big', endpointId: 'e' });
  const source = { orchestratorSource: JSON.stringify(['e', 'big']) };
  const d = chatDetails({
    messages: [reply(1, [step('planner'), step('executor'), step('planner')], [call('read_file', 1, source), call('run_shell', 1, { ...source, role: 'executor' })])],
  });
  assert.deepEqual(d.roles.map((r) => r.details.tools.map((t) => t.label)), [[], ['run_shell']], 'a call that could be either is left out');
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
