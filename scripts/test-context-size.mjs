import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

function load(file, stubs) {
  const source = readFileSync(path.join(root, 'src/lib', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const ratios = load('../store/tokenRatios.ts', {
  zustand: nodeRequire('zustand'),
  'zustand/middleware': { persist: (make) => make },
  '@/lib/mirror': { mirror: () => {} },
  '@/lib/storage': {},
});
const size = load('contextSize.ts', {
  '@/store/tokenRatios': ratios,
  './providers/modelOptions': { optionsForModel: (endpoint, model) => endpoint.modelOptions?.[model] },
  './providers/types': {},
});

// The endpoint of the chat this came from: a 256K window, the budget set to all of it.
const WINDOW = 262_144;
const llamaSwap = { contexts: { qwen: WINDOW }, modelOptions: {} };
const capped = { contexts: { qwen: WINDOW }, modelOptions: { qwen: { maxOutputTokens: 49_000 } } };

test('without a measure, the estimate stands as it is', () => {
  assert.equal(size.realTokens('none', 'qwen', 100_000), 100_000);
  assert.equal(size.estimateFor('none', 'qwen', 100_000), 100_000);
});

test('estimates are read against what the server counted', () => {
  // A request Clanker put at 145K that the server counted as 204K.
  size.recordMeasure('chat', 'qwen', 145_000, 204_000);
  assert.equal(size.realTokens('chat', 'qwen', 145_000), 204_000);
  // Growth since then is scaled the same way.
  const grown = size.realTokens('chat', 'qwen', 155_000);
  assert.ok(grown > 204_000 + 10_000, `${grown}`);
  // And back: the estimate at which the request would really be at a trigger.
  const at = size.estimateFor('chat', 'qwen', 157_286);
  assert.ok(Math.abs(size.realTokens('chat', 'qwen', at) - 157_286) <= 1);
  assert.ok(at < 145_000);
});

test('a model new to the chat goes by its usual ratio, else by the ratio of the one before it', () => {
  // The chat this came from: Opus counted 295K where the estimate said 181K.
  size.recordMeasure('switched', 'opus', 181_000, 295_000);
  assert.equal(size.realTokens('switched', 'newcomer', 181_000), 295_000);
  assert.ok(Math.abs(size.estimateFor('switched', 'newcomer', 295_000) - 181_000) < 1);
  // Once it has answered in any chat, its own ratio wins.
  size.recordMeasure('elsewhere', 'newcomer', 100_000, 140_000);
  assert.equal(size.realTokens('switched', 'newcomer', 181_000), Math.round(181_000 * 1.4));
  // Other chats of a model that never answered stay at the estimate.
  assert.equal(size.realTokens('fresh', 'unheard', 181_000), 181_000);
  // Small requests don't teach it, and later ones weigh more than early ones.
  size.recordMeasure('small', 'newcomer', 100, 300);
  assert.equal(ratios.learnedRatio('newcomer'), 1.4);
  for (let i = 0; i < 100; i++) ratios.learnRatio('newcomer', 100_000, 120_000);
  assert.ok(Math.abs(ratios.learnedRatio('newcomer') - 1.2) < 0.01);
});

test('the scale is bounded, and an overestimate never shrinks growth', () => {
  size.recordMeasure('wild', 'qwen', 1_000, 50_000);
  assert.equal(size.realTokens('wild', 'qwen', 2_000), 50_000 + 1_000 * 3);
  size.recordMeasure('over', 'qwen', 100_000, 80_000);
  assert.equal(size.realTokens('over', 'qwen', 110_000), 90_000);
});

test('a seed only stands in until there is a measure', () => {
  const reply = (model, actual, more) => ({ role: 'assistant', status: 'done', model, steps: [{ estimate: 100_000, input: actual }], ...more });
  size.seedMeasure('seeded', 'a', [reply('a', 150_000), reply('b', 200_000)]);
  size.seedMeasure('seeded', 'a', [reply('a', 999_999)]);
  assert.equal(size.realTokens('seeded', 'a', 100_000), 150_000);
  size.forgetMeasure('seeded');
  assert.equal(size.realTokens('seeded', 'a', 100_000), 100_000);
  // With no count of its own, the latest of any model; a reply still being written doesn't count.
  size.seedMeasure('seeded', 'c', [reply('a', 150_000), reply('b', 200_000), reply('c', 300_000, { status: 'streaming' })]);
  assert.equal(size.realTokens('seeded', 'c', 100_000), 200_000);
  // Seeds are old counts: they teach nothing.
  assert.equal(ratios.learnedRatio('b'), undefined);
});

test('the last writers are those of the latest reply that got an answer', () => {
  const messages = [
    { role: 'assistant', model: 'old', endpointId: 'x', steps: [{}] },
    { role: 'assistant', model: 'opus', endpointId: 'x', steps: [{}, { model: 'cheap', endpointId: 'y' }, { model: 'other' }] },
    { role: 'user' },
    { role: 'assistant', model: 'qwen', status: 'error' },
  ];
  assert.deepEqual(size.lastWriters(messages), [
    { model: 'opus', endpointId: 'x' }, { model: 'cheap', endpointId: 'y' }, { model: 'other', endpointId: undefined },
  ]);
  assert.deepEqual(size.lastWriters([]), []);
});

test('the trigger leaves room in the window for the response', () => {
  // A budget of the whole window, with the trigger set high: capped where the response still fits.
  const high = size.compressionLimits(llamaSwap, 'qwen', WINDOW, { trigger: 95, target: 90 });
  assert.equal(high.trigger, WINDOW - 32_768);
  assert.ok(high.target <= high.trigger);
  // The defaults are under the cap already.
  const usual = size.compressionLimits(llamaSwap, 'qwen', WINDOW, { trigger: 60, target: 30 });
  assert.equal(usual.trigger, WINDOW * 0.6);
  assert.equal(usual.target, WINDOW * 0.3);
  // A model's own output cap is the room kept.
  assert.equal(size.compressionLimits(capped, 'qwen', WINDOW, { trigger: 95, target: 50 }).trigger, WINDOW - 49_000);
  // Without a known window, the budget alone decides.
  assert.equal(size.compressionLimits({}, 'qwen', 100_000, { trigger: 90, target: 40 }).trigger, 90_000);
});

test('a response that stopped at the end of the window is told apart from one at the output cap', () => {
  const at = (input, output, truncated = 'length') => ({ toolCalls: [], truncated, usage: { input, output } });
  // The four replies that stopped mid-thought in the chat this came from.
  for (const [input, output] of [[261_711, 433], [260_606, 1_538], [261_320, 824], [261_934, 210]]) {
    assert.equal(size.cutOff(at(input, output), llamaSwap, 'qwen'), 'context');
  }
  assert.equal(size.cutOff({ toolCalls: [] }, llamaSwap, 'qwen'), undefined);
  // Well short of the window: the server's own cap.
  assert.equal(size.cutOff(at(10_000, 8_192), llamaSwap, 'qwen'), 'output');
  // At the cap that was asked for.
  assert.equal(size.cutOff(at(10_000, 49_000), capped, 'qwen'), 'output');
  // Short of the cap asked for and of the window set here: the server's window is smaller.
  assert.equal(size.cutOff(at(120_000, 8_000), capped, 'qwen'), 'context');
  // Nothing counted and no cap asked for: the window.
  assert.equal(size.cutOff({ toolCalls: [], truncated: 'length' }, {}, 'qwen'), 'context');
  // Providers that know say so.
  assert.equal(size.cutOff(at(1, 1, 'output'), llamaSwap, 'qwen'), 'output');
  assert.equal(size.cutOff(at(1, 1, 'context'), llamaSwap, 'qwen'), 'context');
});

test('context reuses settled units but renumbers after edits and preserves compression costs', () => {
  const ctx = load('context.ts', {
    './orchestration': { HANDOFF: 'orchestrator_handoff' },
    '@/store/chats': { messageText: (m) => m.content.map((p) => p.type === 'text' ? p.text : '').join('') },
    './tools/describe': {},
  });
  const text = (text) => ({ type: 'text', text });
  const user = { id: 'u', role: 'user', status: 'done', content: [text('hello')] };
  const tool = { id: 'a', role: 'assistant', status: 'done', content: [
    { type: 'thought', text: 'test' }, { type: 'tool', id: 'call', input: {}, reasoningField: 'reasoning' }, text('end'),
  ] };
  const live = { id: 'z', role: 'assistant', status: 'streaming', content: [text('go')] };
  const first = ctx.historyUnits({ messages: [user, tool, live] }, 'z');
  const next = ctx.historyUnits({ messages: [user, tool, { ...live, content: [text('going')] }] }, 'z');
  assert.equal(first[1], next[1]);
  assert.equal(next.at(-1).text, 'going');
  assert.deepEqual(next.map((u) => u.ref), [1, 2, null, null]);
  const notes = { u: { text: 'note' } };
  assert.equal(ctx.visibleTokens(next, [], notes), next.reduce((n, u) => n + u.tokens, 1));
  assert.equal(ctx.visibleTokens(next, [{ start: 'u', end: 'a:call', summary: 'four' }], notes), 19);
  for (const messages of [[tool, live], [user, { ...user, id: 'v' }, tool], [user, tool], [{ ...user, content: [text('longer!')] }, tool]]) {
    assert.deepEqual(ctx.historyUnits({ messages }), ctx.unitsOf(messages.filter((m) => m.status === 'done')));
  }
  assert.equal(first[1].ref, 2);
});

test('a handover sums up everything before the message being answered, and marks the reply', () => {
  let conversation;
  const ctx = load('context.ts', {
    './orchestration': { HANDOFF: 'orchestrator_handoff' },
    '@/store/chats': {
      messageText: (m) => m.content.map((p) => p.text ?? '').join(''),
      useChats: { getState: () => ({ conversations: { c: conversation }, setCompressions: (_, blocks) => (conversation = { ...conversation, compressions: blocks }) }) },
    },
    './tools/describe': {},
  });
  const message = (id, role, status = 'done') => ({ id, role, status, content: [{ type: 'text', text: id.repeat(4000) }] });
  conversation = { messages: [message('q', 'user'), message('a', 'assistant'), message('n', 'user'), { ...message('r', 'assistant', 'streaming'), content: [] }] };
  const end = ctx.compactEnd('c', 'r');
  assert.equal(end, 'a:t0');
  ctx.compactHistory('c', end, 'What happened so far', 'r');
  const [block] = conversation.compressions;
  assert.deepEqual([block.start, block.end, block.summary, block.reply, block.compacted, block.auto], ['q', 'a:t0', 'What happened so far', 'r', undefined, undefined]);
  assert.ok(ctx.historyTokens('c', 'r') < 1100);
  // Nothing before the message, or all of it summed up already: nothing to do.
  assert.equal(ctx.compactEnd('c', 'r'), null);
  conversation = { messages: [message('n', 'user')] };
  assert.equal(ctx.compactEnd('c', 'r'), null);
});
