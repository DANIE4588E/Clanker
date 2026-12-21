import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(file, bindings = {}, source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)(
    (name) => {
      if (name in bindings) return bindings[name];
      throw new Error(`Unexpected import ${name} in ${file}`);
    }, module, module.exports,
  );
  return module.exports;
}

// Usage kept per model. An orchestrated reply is worked by two roles on two models, so each
// response is credited to the one that ran it (lib/stats) and the chat's usage shows one line per
// model (lib/chatIndex) — while every total stays the sum of the same responses.

const notes = load('src/lib/notes.ts');
const streamParts = load('src/lib/streamParts.ts', { './notes': notes, './sources': { sourcesOf: () => [], sitesOf: () => ({ sites: [], searched: false }) } });
const orchestration = load('src/lib/orchestration.ts');
const view = load('src/lib/orchestrationView.ts', { './orchestration': orchestration, './streamParts': streamParts });

const usage = (input, cached, output) => ({ input, cached, output, decodeMs: 1000 });
const step = (model, tokens, ms, extra = {}) => ({ model, tokens, ms, ...extra });

// ---------------------------------------------------------------- what made a response

const stats = load('src/lib/stats.ts', {
  '@/store/chats': { useChats: () => ({}) },
  './context': { CHARS_PER_TOKEN: 4 },
  './orchestrationView': view,
});
const { stepStats, replyStats, recordStep } = stats;

test('a response records its numbers, and nothing for who ran it', () => {
  // Who ran it comes with recordStep, so a plain run's steps stay exactly as they always were.
  assert.deepEqual(stepStats(usage(1000, 800, 120), 400, 1500), { tokens: 120, ms: 1000, input: 1000, cached: 800 });
  // The server's count wins; time is only kept for a response that could be timed.
  assert.deepEqual(stepStats({ output: 5 }, 40, 10), { tokens: 5, ms: 0 });
  assert.equal(stepStats(undefined, 0, 10), null);
});

/** A chat whose replies are the given messages; every write to one is recorded. */
function chat(messages) {
  const written = [];
  const state = {
    conversations: { c: { messages } },
    updateMessage: (_c, id, patch) => {
      written.push(patch);
      Object.assign(messages.find((m) => m.id === id), patch);
    },
  };
  const useChats = () => ({});
  useChats.getState = () => state;
  return { useChats, written, reply: messages[messages.length - 1] };
}

test('the speed shown belongs to one model, while the reply keeps every response', () => {
  const reply = {
    id: 'r', role: 'assistant', content: [{ type: 'text', text: 'done' }], createdAt: 1000, status: 'streaming', model: 'strong',
    steps: [step('strong', 100, 1000, { input: 1000, cached: 500 }), step('cheap', 20, 1000, { input: 900, cached: 450 })],
  };
  const c = chat([reply]);
  const statsMod = load('src/lib/stats.ts', { '@/store/chats': { useChats: c.useChats }, './context': { CHARS_PER_TOKEN: 4 }, './orchestrationView': view });
  statsMod.recordStep('c', 'r', { tokens: 20, ms: 1000, input: 900, cached: 900, model: 'cheap', role: 'executor', reason: 'Executing plan' });
  const patch = c.written.at(-1);
  // 100 tok/s from the strong model and 20 from the cheap one: neither answer is the blend of both.
  assert.equal(patch.stats.tokensPerSec, 20, JSON.stringify(patch.stats));
  assert.equal(patch.stats.cacheHit, 0.75, 'the cached share of the same model\'s prompts only');
  assert.equal(patch.steps.length, 3, 'the reply still holds all three responses');
  assert.equal(patch.steps.reduce((n, s) => n + s.tokens, 0), 140, 'and their tokens add up to the whole reply');
});

test('a step is credited to the run the reply is on when the caller says nothing', () => {
  const reply = {
    id: 'r', role: 'assistant', content: [], createdAt: 1000, status: 'streaming', model: 'strong',
    steps: [step('strong', 10, 1000)],
    orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Demo Duo' },
  };
  const c = chat([reply]);
  const statsMod = load('src/lib/stats.ts', { '@/store/chats': { useChats: c.useChats }, './context': { CHARS_PER_TOKEN: 4 }, './orchestrationView': view });
  statsMod.recordStep('c', 'r', { tokens: 30, ms: 1000 });
  assert.deepEqual({ ...c.written.at(-1).steps.at(-1) }, { tokens: 30, ms: 1000, model: 'cheap', role: 'executor', reason: 'Executing plan' });
  assert.equal(c.written.at(-1).stats.tokensPerSec, 30, 'only the cheap model\'s response counts towards its speed');
});

test('what the step says about itself wins over what the reply moved on to', () => {
  const reply = {
    id: 'r', role: 'assistant', content: [], createdAt: 1000, status: 'streaming', model: 'strong',
    steps: [step('strong', 10, 1000)],
    orchestration: { role: 'planner', model: 'strong', reason: 'Reviewing report', name: 'Demo Duo' },
  };
  const c = chat([reply]);
  const statsMod = load('src/lib/stats.ts', { '@/store/chats': { useChats: c.useChats }, './context': { CHARS_PER_TOKEN: 4 }, './orchestrationView': view });
  statsMod.recordStep('c', 'r', { tokens: 30, ms: 1000, model: 'cheap', role: 'executor', reason: 'Executing plan' }, { model: 'other', role: 'planner' });
  const added = c.written.at(-1).steps.at(-1);
  assert.equal(added.model, 'cheap', 'the loop that ran it knows best');
  assert.equal(added.role, 'executor');
  assert.equal(added.reason, 'Executing plan');
});

test('speed and cache share are kept for the steps of one model', () => {
  const mixed = [step('strong', 100, 1000, { input: 1000, cached: 0 }), step('cheap', 10, 1000, { input: 100, cached: 100 })];
  assert.deepEqual(replyStats(mixed), { tokensPerSec: 55, cacheHit: 100 / 1100 });
  assert.deepEqual(replyStats(mixed.filter((s) => s.model === 'cheap')), { tokensPerSec: 10, cacheHit: 1 });
});

// ---------------------------------------------------------------- the chat's usage by model

const index = load('src/lib/chatIndex.ts');
const { usageBuckets } = index;
const SPAN = index.USAGE_SPAN;
const at = (n) => n * SPAN + 123; // anywhere inside one span

const assistant = (id, steps, extra = {}) => ({ id, role: 'assistant', content: [{ type: 'text', text: 'answer' }], createdAt: at(1), model: 'strong', ...extra, ...(steps ? { steps } : {}) });

test('each model a reply ran on gets its own line, and the parts add up to the reply', () => {
  const steps = [step('strong', 100, 1000, { input: 1000, cached: 500 }), step('cheap', 20, 500, { input: 400, cached: 400 }), step('strong', 50, 500, { input: 200, cached: 0 })];
  const buckets = usageBuckets([assistant('r1', steps)]);
  assert.deepEqual(buckets, [
    [at(1) - 123, 'strong', 1200, 150, 500, 1200, 2],
    [at(1) - 123, 'cheap', 400, 20, 400, 400, 1],
  ], JSON.stringify(buckets));
  const total = buckets.reduce((n, b) => [n[0] + b[2], n[1] + b[3], n[2] + b[4], n[3] + b[5]], [0, 0, 0, 0]);
  assert.deepEqual(total, [1600, 170, 900, 1600], 'the same responses, counted once each');
});

test('a reply on one model, and one from before steps were credited, look as they always did', () => {
  assert.deepEqual(usageBuckets([assistant('r1', [step(undefined, 30, 1000, { input: 100, cached: 50 })])]), [[at(1) - 123, 'strong', 100, 30, 50, 100, 1]]);
  assert.deepEqual(usageBuckets([assistant('r1', [{ tokens: 30, ms: 1000, model: 'strong' }, { tokens: 5, ms: 100, model: 'strong' }])]), [[at(1) - 123, 'strong', 0, 35, 0, 0, 2]]);
  // No per-response numbers at all (a reply from another device): output guessed from its text.
  assert.deepEqual(usageBuckets([assistant('r1', null)]), [[at(1) - 123, 'strong', 0, 2, 0, 0, 1]]);
});

test('a model that did part of a reply is missing from no total, and appears only once', () => {
  const messages = [
    assistant('r1', [step('strong', 100, 1000), step('cheap', 20, 1000)]),
    assistant('r2', [step('cheap', 7, 1000)], { model: 'cheap' }),
  ];
  const buckets = usageBuckets(messages);
  assert.deepEqual(buckets.map((b) => [b[1], b[3], b[6]]), [['strong', 100, 1], ['cheap', 27, 2]]);
});

test('replies in different spans stay in different lines', () => {
  const buckets = usageBuckets([assistant('r1', [step('strong', 10, 1000)]), assistant('r2', [step('strong', 20, 1000)], { createdAt: at(4) })]);
  assert.deepEqual(buckets.map((b) => [b[0], b[1], b[3]]), [[at(1) - 123, 'strong', 10], [at(4) - 123, 'strong', 20]]);
});
