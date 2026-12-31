// Memory: what every chat is told, what is found by words and by meaning, and how it reaches the model.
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

/** Loads a TypeScript module from src. `stubs` answer its imports; `loose` stands in for any other. */
function load(file, stubs = {}, loose = false) {
  const code = ts.transpileModule(readFileSync(path.join(root, 'src', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    if (name.startsWith('zustand')) return nodeRequire(name);
    if (loose) return new Proxy({}, { get: (_, key) => (key === '__esModule' ? true : () => undefined) });
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const rank = load('lib/memoryRank.ts');
const wav = load('lib/speech/wav.ts');
const context = load('lib/context.ts', {}, true);

const FACTS = {
  gpu: 'Has a local AI box with two Radeon AI PRO R9700 cards and 96 GB of RAM',
  tea: 'Grows green tea on the balcony',
  course: 'Is taking an Applied Deep Learning course at a polytechnic',
  todo: 'Todoist is their task manager',
  game: 'Plays Deadlock on weekends',
  bath: 'Is interested in making homemade bath bombs',
};
// Enough others that not everything fits in a prompt.
const FILLER = Array.from({ length: 60 }, (_, i) => `Project note ${i}: folder number ${i} holds the archive of quarter ${i}, kept for the yearly audit of department ${i} and nothing else`);

/** Embeddings by topic, so "graphics card" is close to the Radeon with no word in common. */
const TOPICS = [/radeon|graphics|gpu/i, /tea|drink/i, /course|exam|study/i, /todoist|task/i, /deadlock|game/i, /bath/i, /project note/i];
const embedding = (text) => TOPICS.map((t, i) => (t.test(text) ? 1 : 0.05 + 0.01 * ((text.length + i) % 3)));

function app({ model = true, fail = false, base } = {}) {
  let ids = 0;
  let clock = 1000;
  const files = new Map();
  const storage = {
    jsonFileStorage: { getItem: (k) => files.get(k) ?? null, setItem: (k, v) => void files.set(k, v), removeItem: (k) => void files.delete(k) },
    uid: () => `m${++ids}`,
    apiKeys: { get: async () => null },
  };
  const memoryStore = load('store/memory.ts', { '@/lib/memoryRank': rank, '@/lib/mirror': { mirror: () => {} }, '@/lib/storage': storage });
  const settings = { memory: true, endpoints: [{ id: 'box', type: 'openai', models: [] }], embeddingModel: model ? { endpointId: 'box', model: 'embed' } : null };
  const useSettings = { getState: () => settings };
  const calls = [];
  const server = { fail };
  const providers = {
    canEmbed: () => true,
    embedTexts: async ({ texts, use }) => {
      calls.push({ use, texts });
      if (server.fail) throw new Error('unreachable');
      return texts.map(embedding);
    },
    getAdapter: () => ({ stream: async ({ messages, onToken }) => onToken(server.reply?.(messages[0].text) ?? '{}') }),
  };
  const index = load('lib/memoryIndex.ts', {
    '@/platform/link': { engineAsync: (_, fn) => fn },
    '@/store/memory': memoryStore,
    '@/store/settings': { useSettings },
    './memoryRank': rank,
    './providers': providers,
    './speech/wav': wav,
    './storage': storage,
  });
  const messageText = (m) => m.content.map((p) => p.text ?? '').join('');
  const chat = { id: 'c', messages: [], notes: {}, ...(base ? { memoryBase: base } : {}) };
  const conversations = { c: chat };
  const useChats = {
    getState: () => ({
      conversations,
      setMemoryBase: (_, b) => (chat.memoryBase = b),
      setNote: (_, key, note) => (chat.notes = { ...chat.notes, [key]: note }),
      updateMessage: (_, id, patch) => Object.assign(chat.messages.find((m) => m.id === id), patch),
    }),
  };
  const memory = load(
    'lib/memory.ts',
    {
      '@/platform/link': { engineAsync: (_, fn) => fn },
      '@/store/chats': { messageText, useChats, withAllChats: (f) => f() },
      '@/store/memory': memoryStore,
      '@/store/settings': { useSettings, resolveTaskModel: () => null, thinkingEffort: () => undefined },
      '@/store/ui': { useUI: { getState: () => ({}) } },
      './context': {},
      './memoryIndex': index,
      './memoryRank': rank,
      './projects': { canSee: (_, c) => !c.apart, memoryPool: () => undefined },
      './providers': providers,
      './storage': storage,
      './tools/describe': {},
    }
  );
  const useMemory = memoryStore.useMemory;
  const add = (text, always) => {
    const id = useMemory.getState().add(text, 'user', undefined, undefined, always);
    useMemory.setState((s) => ({ memories: s.memories.map((m) => (m.id === id ? { ...m, updatedAt: ++clock } : m)) }));
    return id;
  };
  const say = (id, text, extra = {}) => chat.messages.push({ id, role: 'user', content: [{ type: 'text', text }], ...extra });
  return { memory, memoryStore, useMemory, index, add, say, chat, calls, server, settings, useChats, files };
}

function filled(opts) {
  const a = app(opts);
  const ids = Object.fromEntries(Object.entries(FACTS).map(([k, text]) => [k, a.add(text)]));
  ids.rule = a.add('Does not want the assistant to commit or push without asking');
  for (const text of FILLER) a.add(text);
  return { ...a, ids };
}

// ---- what every chat is told -------------------------------------------------------------------

test('standing preferences are told apart from facts by their wording, unless set by hand', () => {
  for (const text of ['Prefers metric units', "User's name is Sam", 'Never wants emoji', 'Does not want the assistant to push on its own', 'Wants explanations with pictures', 'Expects changelog updates with code changes', 'Likes to learn by doing', 'In quizzes, the user wants to mark questions as unsure', 'When they ask about exams they also mean projects', 'Total beginner in statistics']) {
    assert.equal(rank.isAlways({ text }), true, text);
  }
  for (const text of [...Object.values(FACTS), 'Wants the collapsed view to show the current step', 'Is comparing two GPUs']) {
    assert.equal(rank.isAlways({ text }), false, text);
  }
  assert.equal(rank.isAlways({ text: 'Prefers tea', always: false }), false);
  assert.equal(rank.isAlways({ text: 'Has a cat', always: true }), true);
});

test('a small pool goes in the prompt whole; a big one only with what is for every chat', () => {
  const small = app();
  small.add(FACTS.gpu);
  small.add('Prefers metric units');
  assert.equal(rank.promptMemories(small.useMemory.getState().memories).length, 2);

  const { useMemory, ids } = filled();
  assert.deepEqual(rank.promptMemories(useMemory.getState().memories).map((m) => m.id), [ids.rule]);
});

test('the prompt stays within its size, with memories set by hand first', () => {
  const pool = Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, text: `Prefers ${'x'.repeat(290)}`, createdAt: i, updatedAt: i }));
  pool[0].always = true;
  const got = rank.promptMemories(pool);
  assert.ok(got.reduce((n, m) => n + m.text.length, 0) <= rank.PROMPT_CHARS);
  assert.equal(got[0].id, 'p0', 'the oldest stays, being set by hand');
  assert.equal(got.at(-1).id, 'p59');
});

test('limits: far more fits than before, a full memory says so, and trimming one over the limit works', () => {
  const { useMemory, memoryStore } = app();
  const store = () => useMemory.getState();
  const text = (i) => `${i} `.padEnd(500, 'y');
  for (let i = 0; i < 200; i++) store().add(text(i), 'user');
  assert.throws(() => store().add('One more', 'user'), memoryStore.MemoryFullError);
  // As a sync may leave it: over the limit.
  useMemory.setState((s) => ({ memories: [...s.memories, { id: 'synced', text: text(999), createdAt: 1, updatedAt: 1, source: 'user' }] }));
  store().update('synced', 'Short now');
  assert.throws(() => store().update('synced', 'A little longer than that'), memoryStore.MemoryFullError);

  const other = app();
  for (let i = 0; i < 12; i++) other.useMemory.getState().add(text(i), 'user', undefined, undefined, true);
  assert.throws(() => other.useMemory.getState().add(text(50), 'user', undefined, undefined, true), /included in every chat/);
  other.useMemory.getState().add(text(50), 'user');
});

// ---- by words ----------------------------------------------------------------------------------

test('words: endings and case don’t matter, rare words count for more, filler finds nothing', () => {
  const memories = Object.entries(FACTS).map(([id, text]) => ({ id, text }));
  assert.equal(rank.rankByWords('which CARD is in my r9700 box', memories)[0].id, 'gpu');
  assert.equal(rank.rankByWords('my courses', memories)[0].id, 'course');
  assert.deepEqual(rank.rankByWords('ok thanks, can you do that for me', memories), []);
  assert.equal(rank.rankByWords('東京の天気', [{ id: 'x', text: '東京に住んでいる' }]).length, 1);
  assert.deepEqual(rank.terms('building builds built').slice(0, 2), ['build', 'build']);
  assert.deepEqual(rank.terms('GPUs R9700s'), ['gpu', 'r9700']);
  assert.deepEqual(rank.terms('planning plans'), ['plan', 'plan']);
});

// ---- by meaning --------------------------------------------------------------------------------

test('quantized embeddings keep their order, survive storage, and different sizes never match', () => {
  const v = rank.quantize([0.5, -1, 0.25]);
  assert.deepEqual([...v], [64, -127, 32]);
  const back = new Int8Array(wav.bytesFromBase64(wav.base64FromBytes(new Uint8Array(v.buffer))).buffer);
  assert.deepEqual([...back], [...v]);
  assert.ok(rank.cosine(v, back) > 0.9999);
  assert.equal(rank.cosine(v, rank.quantize([1, 2])), 0);
  assert.deepEqual([...rank.quantize([0, 0])], [0, 0]);
});

test('a memory is found by meaning with no word in common, and only by words without a model', async () => {
  const a = filled();
  assert.equal(await a.index.buildIndex(), Object.keys(FACTS).length + 1 + FILLER.length);
  assert.equal((await a.memory.searchMemories('c', 'graphics upgrade', 5))[0].id, a.ids.gpu);
  const b = filled({ model: false });
  assert.deepEqual(await b.memory.searchMemories('c', 'graphics upgrade', 5), []);
  assert.equal((await b.memory.searchMemories('c', 'radeon', 5))[0].id, b.ids.gpu);
  assert.equal(b.calls.length, 0);
});

test('the index embeds only what is new or changed, drops what is gone, and starts over for another model', async () => {
  const a = filled();
  await a.index.buildIndex();
  const count = () => a.calls.filter((c) => c.use === 'document').reduce((n, c) => n + c.texts.length, 0);
  const first = count();
  a.useMemory.getState().update(a.ids.tea, 'Grows black tea');
  a.useMemory.getState().remove(a.ids.bath);
  assert.equal(await a.index.buildIndex(), first - 1);
  assert.equal(count(), first + 1);
  a.settings.embeddingModel = { endpointId: 'box', model: 'another' };
  await a.index.buildIndex();
  assert.equal(count(), first + 1 + (first - 1));
  assert.equal(a.files.get('memory-index').state.source, 'box/another');
});

test('a server that is away costs one try, then words alone do', async () => {
  const a = filled();
  await a.index.buildIndex();
  a.server.fail = true;
  const before = a.calls.length;
  assert.equal((await a.memory.searchMemories('c', 'radeon', 5))[0].id, a.ids.gpu);
  await a.memory.searchMemories('c', 'radeon', 5);
  assert.equal(a.calls.length, before + 1);
});

// ---- recall ------------------------------------------------------------------------------------

test('recall brings what bears on the message, not what the prompt already has', async () => {
  const a = filled();
  await a.index.buildIndex();
  a.memory.ensureMemoryBase('c');
  assert.deepEqual(a.chat.memoryBase.map((m) => m.id), [a.ids.rule]);
  a.say('u1', 'Which graphics settings should I pick?');
  const found = await a.memory.recallFor('c', 'u1');
  assert.equal(found[0].id, a.ids.gpu);
  a.say('u2', 'commit and push it');
  assert.ok(!(await a.memory.recallFor('c', 'u2')).some((m) => m.id === a.ids.rule));
});

test('recall: chatter finds nothing, a short answer goes by the message before, app messages are skipped', async () => {
  const a = filled({ model: false });
  a.memory.ensureMemoryBase('c');
  a.say('u0', 'hi there');
  assert.deepEqual(await a.memory.recallFor('c', 'u0'), []);
  a.say('u1', 'Tell me about my Radeon cards please');
  a.say('u2', 'yes, go on');
  assert.equal((await a.memory.recallFor('c', 'u2'))[0].id, a.ids.gpu);
  a.say('u3', 'Reports about the Radeon box', { auto: 'agents' });
  assert.deepEqual(await a.memory.recallFor('c', 'u3'), []);
  a.say('u4', 'Check the Radeon box', { auto: 'schedule' });
  assert.equal((await a.memory.recallFor('c', 'u4'))[0].id, a.ids.gpu);
});

test('recall is capped in number and size', () => {
  const { memory } = app();
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, text: 'z'.repeat(100) }));
  assert.equal(memory.fitRecall(many, new Set()).length, 8);
  assert.equal(memory.fitRecall(many, new Set(['0'])).at(0).id, '1');
  assert.equal(memory.fitRecall(many.map((m) => ({ ...m, text: 'z'.repeat(450) })), new Set()).length, 4);
});

test('a chat without tools gets what its message brought up in the system prompt', async () => {
  const a = filled({ model: false });
  a.say('u1', 'Is my Radeon box fast enough?');
  await a.memory.prepareRecall('c');
  assert.deepEqual(new Set(a.memory.memoriesNow('c').map((m) => m.id)), new Set([a.ids.gpu, a.ids.rule]));
  a.say('u2', 'And what about something else entirely, like opera singers?');
  await a.memory.prepareRecall('c');
  assert.deepEqual(a.memory.memoriesNow('c').map((m) => m.id), [a.ids.rule]);
});

test('changes since the chat began: new ones for every chat, and shown ones that changed or went', () => {
  const a = filled();
  a.memory.ensureMemoryBase('c');
  assert.equal(a.memory.memoryDiff(a.chat), '');
  a.add('Has a new bicycle');
  assert.equal(a.memory.memoryDiff(a.chat), '', 'a fact for later isn’t announced');
  const added = a.add('Prefers short answers');
  const seen = new Map([[a.ids.gpu, a.useMemory.getState().memories.find((m) => m.id === a.ids.gpu).updatedAt], [a.ids.tea, 5]]);
  a.useMemory.getState().remove(a.ids.gpu);
  a.useMemory.getState().update(a.ids.rule, 'Is fine with commits');
  assert.deepEqual(a.memory.memoryDiff(a.chat, seen).split('\n').sort(), [
    `+ [${added}] Prefers short answers`,
    `- [${a.ids.gpu}] forgotten`,
    `~ [${a.ids.rule}] Is fine with commits`,
    `~ [${a.ids.tea}] ${FACTS.tea}`,
  ].sort());
});

test('the context note shows a recalled memory once, and only after a user message', async () => {
  const a = filled({ model: false });
  a.memory.ensureMemoryBase('c');
  const units = [];
  const prompt = load(
    'lib/tools/prompt.ts',
    {
      '../memory': a.memory,
      '@/store/chats': { useChats: a.useChats },
      '../context': { historyUnits: () => [...units], compressedKeys: () => new Set(), historyTokens: () => 1, tokensOf: () => 1, formatTokens: String },
      '../projects': { workspaceFor: () => ({ walkAsync: async () => [] }) },
      '../permissions': { MODE_LABEL: {}, chatMode: () => 'auto' },
      '../jobs': { jobsOf: () => [], describeJob: () => '', markTold: () => {} },
      './agents': { workingAgentLines: () => [] },
    },
    true
  );
  const write = (key, kind) => {
    units.push({ key, kind });
    return prompt.writeContextNote({ conversationId: 'c', replyId: 'r', budget: 1000 });
  };
  a.say('u1', 'How fast is my Radeon box?');
  await write('u1', 'user');
  assert.match(a.chat.notes.u1.text, /may bear on this message:\n- \[\w+\] Has a local AI box/);
  assert.deepEqual(Object.keys(a.chat.notes.u1.recalled), [a.ids.gpu]);
  await write('r:0', 'step');
  assert.doesNotMatch(a.chat.notes['r:0'].text, /bear on this message/);
  a.say('u2', 'And with both Radeon cards of the box?');
  await write('u2', 'user');
  assert.doesNotMatch(a.chat.notes.u2.text, /Has a local AI box/);
  a.useMemory.getState().remove(a.ids.gpu);
  await write('r2:0', 'step');
  assert.match(a.chat.notes['r2:0'].text, new RegExp(`- \\[${a.ids.gpu}\\] forgotten`));
});

test('with all memories sent to every chat, open chats get them once and nothing is looked up', async () => {
  const a = filled({ model: false });
  const count = a.useMemory.getState().memories.length;
  a.memory.ensureMemoryBase('c');
  a.settings.memoryAll = true;
  const seen = new Map([[a.ids.gpu, a.useMemory.getState().memories.find((m) => m.id === a.ids.gpu).updatedAt]]);
  // All but the one in the snapshot and the one an earlier note showed.
  assert.equal(a.memory.memoryDiff(a.chat, seen).split('\n').length, count - 2);
  a.say('u1', 'How fast is my Radeon box?');
  assert.deepEqual(await a.memory.recallFor('c', 'u1'), []);
  assert.equal(a.memory.memoriesNow('c').length, count);
  a.chat.memoryBase = undefined;
  a.memory.ensureMemoryBase('c');
  assert.equal(a.chat.memoryBase.length, count);
  // Turned off again, nothing the chat was told is taken for forgotten.
  a.settings.memoryAll = false;
  assert.equal(a.memory.memoryDiff(a.chat), '');
});

// ---- saving ------------------------------------------------------------------------------------

test('saving points out memories that say much the same', async () => {
  const a = filled({ model: false });
  const id = a.add('Has a local AI box with four Radeon AI PRO R9700 cards');
  assert.deepEqual((await a.memory.similarMemories('c', id)).map((m) => m.id), [a.ids.gpu]);
  assert.deepEqual(await a.memory.similarMemories('c', a.add('Went sailing in Norway')), []);
});

test('the after-reply pass sees the closest memories, skips near-copies and reports a full memory', async () => {
  const a = filled({ model: false });
  a.say('u1', 'I sold the Radeon cards');
  a.chat.messages.push({ id: 'r1', role: 'assistant', content: [{ type: 'text', text: 'Noted.' }] });
  let asked = '';
  a.server.reply = (text) => {
    if (text.includes('Judge each one')) return '{}';
    asked = text;
    return JSON.stringify({ add: ['Is interested in making homemade bath bombs!', 'Sold their graphics cards'], update: [], remove: [a.ids.gpu] });
  };
  await a.memory.extractMemories('c', 'r1', { type: 'openai', id: 'box' }, undefined, 'm');
  assert.match(asked, /those closest to the exchange/);
  assert.match(asked, /Radeon AI PRO/);
  assert.doesNotMatch(asked, /bath bombs/);
  const reply = a.chat.messages[1];
  assert.deepEqual(reply.memorySaved, ['Sold their graphics cards', `Forgot: ${FACTS.gpu}`]);
  assert.equal(reply.memoryFull, undefined);

  for (let i = 0; ; i++) {
    try {
      a.useMemory.getState().add(`${i} `.padEnd(500, 'q'), 'user');
    } catch {
      break;
    }
  }
  a.server.reply = () => JSON.stringify({ add: ['Moved to a flat near the river, with '.padEnd(480, 'w')] });
  await a.memory.extractMemories('c', 'r1', { type: 'openai', id: 'box' }, undefined, 'm');
  assert.equal(reply.memoryFull, true);
});

// ---- sensitive memories --------------------------------------------------------------------------

test('a WhatsApp run is told, recalls and finds only shared memories', async () => {
  const a = app({ model: false });
  const add = (text, sensitive) => a.useMemory.getState().add(text, 'user', undefined, undefined, undefined, sensitive);
  add('Plays Deadlock on weekends', false);
  add('Plays Deadlock with an ex', true);
  add('Plays Deadlock at the clinic');
  assert.equal(a.memory.currentMemories('c').length, 3);
  a.chat.memory = false;
  assert.equal(a.memory.memoryReads('c'), false);
  a.chat.agent = { role: 'run', about: 'ann' };
  assert.equal(a.memory.memoryOn('c'), false);
  assert.equal(a.memory.memoryReads('c'), true);
  const section = a.memory.sharedMemorySection('c', true);
  assert.match(section, /on weekends/);
  assert.doesNotMatch(section, /an ex|clinic/);
  assert.deepEqual((await a.memory.searchMemories('c', 'Deadlock', 50)).map((m) => m.text), ['Plays Deadlock on weekends']);
  for (const text of FILLER) add(text, false);
  a.say('w', 'Ann: does anyone here play Deadlock at the clinic', { auto: 'wake' });
  assert.deepEqual((await a.memory.recallFor('c', 'w')).map((m) => m.text), ['Plays Deadlock on weekends']);
  a.settings.memory = false;
  assert.equal(a.memory.sharedMemorySection('c', true), '');
  assert.deepEqual(await a.memory.recallFor('c', 'w'), []);
});

test('new text has a shared memory judged again, and a model never shares a sensitive one', () => {
  const { useMemory, memory } = app();
  const get = (id) => useMemory.getState().memories.find((m) => m.id === id);
  const id = useMemory.getState().add('Has a cat', 'user', undefined, undefined, undefined, false);
  useMemory.getState().update(id, 'Has a cat', true);
  assert.equal(get(id).sensitive, false);
  useMemory.getState().update(id, 'Has a cat and a debt');
  assert.equal(get(id).sensitive, undefined);
  const before = get(id).updatedAt;
  useMemory.getState().setSensitive({ [id]: true });
  assert.deepEqual([get(id).sensitive, get(id).updatedAt], [true, before + 1]);
  assert.equal(memory.judged(false, get(id)), true);
  assert.equal(memory.judged(false), false);
  assert.equal(memory.judged('no'), undefined);
});

test('memories nobody judged are sorted after a reply, and what the model leaves out stays private', async () => {
  const a = app({ model: false });
  const [cat, debt, odd] = ['Has a cat', 'Is in debt', 'Likes odd things'].map((t) => a.add(t));
  a.say('u1', 'I now play the piano');
  a.chat.messages.push({ id: 'r1', role: 'assistant', content: [{ type: 'text', text: 'Nice.' }] });
  let sorts = 0;
  a.server.reply = (text) => {
    if (!text.includes('Judge each one')) return JSON.stringify({ add: [{ text: 'Plays the piano', sensitive: false }] });
    sorts++;
    return JSON.stringify({ sensitive: [debt], shared: [cat, debt] });
  };
  const run = () => a.memory.extractMemories('c', 'r1', { type: 'openai', id: 'box' }, undefined, 'm');
  await run();
  const marks = Object.fromEntries(a.useMemory.getState().memories.map((m) => [m.text, m.sensitive]));
  assert.deepEqual(marks, { 'Has a cat': false, 'Is in debt': true, 'Likes odd things': true, 'Plays the piano': false });
  assert.ok(odd);
  await run();
  assert.equal(sorts, 1);
  // One that fails isn't tried again after every reply.
  a.add('Owns a boat');
  a.server.reply = (text) => (text.includes('Judge each one') ? (sorts++, 'sorry') : '{}');
  await run();
  await run();
  assert.equal(sorts, 2);
  assert.equal(a.useMemory.getState().memories.at(-1).sensitive, undefined);
});

// ---- providers ---------------------------------------------------------------------------------

test('embedding requests in each provider’s own form, checked and in order', async () => {
  const sent = [];
  let answer;
  const embed = load('lib/providers/embed.ts', {
    './http': {
      joinUrl: (a, b) => `${a}/${b}`,
      ProviderError: class extends Error {},
      request: async (url, init) => (sent.push({ url, ...init }), { json: async () => answer }),
      getJson: async () => ({}),
    },
  });
  const run = (type, model, use = 'query') => embed.embed({ endpoint: { type, baseUrl: 'http://x' }, apiKey: 'k', model, texts: ['a', 'b'], use });
  answer = { data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] };
  assert.deepEqual(await run('openai', 'bge-m3'), [[1], [2]]);
  assert.equal(sent[0].url, 'http://x/embeddings');
  assert.deepEqual(sent[0].body.input, ['a', 'b']);
  answer = { embeddings: [[1], [2]] };
  await run('ollama', 'nomic-embed-text', 'document');
  assert.equal(sent[1].url, 'http://x/api/embed');
  assert.deepEqual(sent[1].body.input, ['search_document: a', 'search_document: b']);
  answer = { embeddings: [{ values: [1] }, { values: [2] }] };
  assert.deepEqual(await run('gemini', 'gemini-embedding-001'), [[1], [2]]);
  assert.match(sent[2].url, /gemini-embedding-001:batchEmbedContents$/);
  assert.equal(sent[2].headers['x-goog-api-key'], 'k');
  assert.equal(sent[2].body.requests[0].taskType, 'RETRIEVAL_QUERY');
  assert.equal(sent[2].body.requests[0].content.parts[0].text, 'a');
  await run('gemini', 'gemini-embedding-2');
  assert.equal(sent[3].body.requests[0].taskType, undefined);
  assert.equal(sent[3].body.requests[0].content.parts[0].text, 'task: search result | query: a');
  answer = { data: [{ embedding: [1] }] };
  await assert.rejects(run('openai', 'chatty'), /didn’t return embeddings/);
  for (const name of ['text-embedding-3-small', 'Qwen3-Embedding-0.6B', 'bge-m3', 'intfloat/e5-large']) assert.ok(embed.looksLikeEmbedding(name), name);
  for (const name of ['qwen3.8-flash-next', 'bge-reranker-v2', 'gpt-realtime']) assert.ok(!embed.looksLikeEmbedding(name), name);
});

test('read_chat opens a chat walled off by its project only when the user mentioned it', () => {
  const { memory, useChats } = app();
  useChats.getState().conversations.far = { id: 'far', title: 'Benchmarks', apart: true, createdAt: 0, messages: [{ role: 'user', status: 'done', createdAt: 0, content: [{ type: 'text', text: 'Run it' }] }] };
  assert.throws(() => memory.readChat('c', 'far', 0), /walled off/);
  assert.match(memory.readChat('c', 'far', 0, ['far']), /Run it/);
});
