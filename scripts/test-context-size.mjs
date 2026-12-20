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

const size = load('contextSize.ts', {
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
  // Another model's tokens don't count the same.
  assert.equal(size.realTokens('chat', 'other', 145_000), 145_000);
});

test('the scale is bounded, and an overestimate never shrinks growth', () => {
  size.recordMeasure('wild', 'qwen', 1_000, 50_000);
  assert.equal(size.realTokens('wild', 'qwen', 2_000), 50_000 + 1_000 * 3);
  size.recordMeasure('over', 'qwen', 100_000, 80_000);
  assert.equal(size.realTokens('over', 'qwen', 110_000), 90_000);
});

test('a seed only stands in until there is a measure', () => {
  size.seedMeasure('seeded', 'qwen', 100_000, 150_000);
  size.seedMeasure('seeded', 'qwen', 100_000, 999_999);
  assert.equal(size.realTokens('seeded', 'qwen', 100_000), 150_000);
  size.forgetMeasure('seeded');
  assert.equal(size.realTokens('seeded', 'qwen', 100_000), 100_000);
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
