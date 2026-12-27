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

/** Loads a TypeScript module from src/ with its imports answered from `stubs`. */
function load(file, stubs) {
  const source = readFileSync(path.join(root, file), 'utf8');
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

// ---- /btw and /megaswarm command parsing ---------------------------------------------------------

const commands = load('src/lib/commands.ts', {
  './computer/host': { computerHostAvailable: () => true },
  './plugins/catalog': { pluginOfTool: () => undefined, pluginTools: () => [] },
  './quotes': { splitQuotes: (text) => ({ quotes: [], text }) },
  './study': { studyAvailable: () => true },
});

test('/btw parses a side question and leaves other messages alone', () => {
  assert.deepEqual(commands.btwCommand('/btw why does this retry?'), { question: 'why does this retry?' });
  assert.deepEqual(commands.btwCommand('  /BTW   spaced  '), { question: 'spaced' });
  assert.deepEqual(commands.btwCommand('/btw'), { question: '' });
  assert.equal(commands.btwCommand('/btwx nope'), null);
  assert.equal(commands.btwCommand('tell me /btw later'), null);
  assert.equal(commands.btwCommand('hello'), null);
});

test('/megaswarm parses a goal and allows an empty one for the setup sheet', () => {
  assert.deepEqual(commands.megaSwarmCommand('/megaswarm refactor the parser'), { goal: 'refactor the parser' });
  assert.deepEqual(commands.megaSwarmCommand('/MEGASWARM'), { goal: '' });
  assert.equal(commands.megaSwarmCommand('/megaswarmish no'), null);
  assert.equal(commands.megaSwarmCommand('/btw /megaswarm'), null);
});

test('/plan takes a task, or switches plan mode on and off', () => {
  assert.deepEqual(commands.planCommand('/plan'), { on: true });
  assert.deepEqual(commands.planCommand('/plan on'), { on: true });
  assert.deepEqual(commands.planCommand(' /PLAN Exit '), { off: true });
  assert.deepEqual(commands.planCommand('/plan off the record notes'), { task: 'off the record notes' });
  assert.deepEqual(commands.planCommand('/plan rename\nthe files'), { task: 'rename\nthe files' });
  assert.equal(commands.planCommand('/planet'), null);
  assert.equal(commands.planCommand('see /plan'), null);
});

test('/model asks for the selector and keeps what follows it', () => {
  assert.deepEqual(commands.modelCommand('/model'), { rest: '' });
  assert.deepEqual(commands.modelCommand('/Model  explain this '), { rest: 'explain this' });
  assert.equal(commands.modelCommand('/models'), null);
  assert.equal(commands.modelCommand('use /model'), null);
});

test('both commands are offered with descriptions and icons', () => {
  const names = commands.availableCommands().map((c) => c.name);
  assert.ok(names.includes('btw'));
  assert.ok(names.includes('megaswarm'));
  for (const name of ['btw', 'megaswarm']) {
    const c = commands.COMMANDS.find((x) => x.name === name);
    assert.ok(c.description.length > 10);
    assert.ok(c.icon);
  }
});

// ---- Side-chat effort is per thread --------------------------------------------------------------

const zustand = nodeRequire('zustand');
const sideStore = load('src/store/sideChats.ts', {
  zustand,
  '@/lib/attachments': { deleteAttachment: () => {} },
  '@/lib/chatIndex': { interruptContent: (c) => c },
  '@/lib/mirror': { mirror: () => {} },
  '@/lib/storage': { uid: (() => { let n = 0; return () => `id${++n}`; })() },
  './chats': { imagesOf: () => [] },
  './workbench': { useWorkbench: { getState: () => ({ key: 'chat:c1' }) } },
});
const { useSideChats } = sideStore;

test('reasoning effort is kept per side thread, not globally', () => {
  const s = useSideChats.getState();
  s.add('c1', { role: 'user', content: [{ type: 'text', text: 'q1' }], status: 'done' });
  s.add('c2', { role: 'user', content: [{ type: 'text', text: 'q2' }], status: 'done' });
  s.setEffort('c1', 'high');
  s.setEffort('c2', 'low');
  assert.equal(useSideChats.getState().chats.c1.effort, 'high');
  assert.equal(useSideChats.getState().chats.c2.effort, 'low');
  // Clearing the override falls back to the model's own setting.
  s.setEffort('c1', undefined);
  assert.equal(useSideChats.getState().chats.c1.effort, undefined);
  assert.equal(useSideChats.getState().chats.c2.effort, 'low');
});

// ---- sideChat uses the thread's effort level when asking ------------------------------------------

const calls = [];
let hookAsk = null;
let hookOpen = null;
let openTabs = [];
const settingsState = {
  endpoints: [{ id: 'e1', type: 'openai', name: 'E', baseUrl: 'http://x', models: ['m'], efforts: { m: ['low', 'medium', 'high'] } }],
  efforts: { 'e1/m': 'low' },
  tools: true,
  maxSteps: null,
  compression: { trigger: 80, target: 50 },
  sideModel: null,
  subagentParallelism: 4,
};
let sideSeq = 0;
const sideState = {
  chats: {
    c1: { messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: 'question' }], createdAt: 1, status: 'done' }], quotes: [], effort: 'high', updatedAt: 1 },
    c2: { messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: 'question' }], createdAt: 1, status: 'done' }], quotes: [], updatedAt: 1 },
  },
  add: (chatId, m) => {
    const id = `a${chatId}-${++sideSeq}`;
    const cur = sideState.chats[chatId] ?? { messages: [], quotes: [], updatedAt: 0 };
    sideState.chats[chatId] = { ...cur, messages: [...cur.messages, { ...m, id, createdAt: Date.now() }] };
    return id;
  },
  update: () => {},
  setEffort: (chatId, effort) => {
    const cur = sideState.chats[chatId] ?? { messages: [], quotes: [], updatedAt: 0 };
    sideState.chats[chatId] = { ...cur, effort };
  },
  save: () => {},
};
const fakeSide = { useSideChats: { getState: () => sideState } };
const sideChat = load('src/lib/sideChat.ts', {
  '@/store/chats': {
    messageText: (m) => m.content.map((p) => (p.type === 'text' ? p.text : '')).join(''),
    useChats: { getState: () => ({ conversations: { c1: { id: 'c1', endpointId: 'e1', model: 'm', messages: [] }, c2: { id: 'c2', endpointId: 'e1', model: 'm', messages: [] } } }) },
    withDrafts: (c) => c,
    withReasoning: (c) => c,
    withText: (c) => c,
  },
  '@/platform/link': { engineSync: (_name, fn) => fn },
  '@/store/localModels': { localToolsOn: () => true },
  '@/store/settings': {
    resolveBudget: () => 1000,
    resolveEffort: (s, ref) => ({ levels: ['low', 'medium', 'high'], level: s.efforts[`${ref.endpointId}/${ref.model}`] ?? 'low' }),
    resolveTaskModel: () => null,
    useSettings: { getState: () => settingsState, subscribe: () => () => {} },
  },
  '@/store/sideChats': fakeSide,
  '@/store/workbench': { useWorkbench: { getState: () => ({ openTab: (tab) => { openTabs.push(tab); return 't1'; } }) } },
  './btwBridge': { setBtwHooks: (h) => { hookAsk = h.ask; hookOpen = h.open; } },
  './abort': { untilAborted: (p) => p },
  './attachments': { readAttachmentBase64: async () => null },
  './uploads': { uploadOf: () => undefined, stillUploading: () => false },
  './chat': { ANSWER_NOW: 'ANSWER_NOW', draftInput: () => ({}), withRequest: (m) => m },
  './chatIndex': { interruptContent: (c) => c, isDraft: () => false },
  './commands': { SIDE_TOOLS: ['read_file'] },
  './context': { buildWire: async () => [], historyUnits: () => [], unitsOf: () => [] },
  './contextSize': { CALL_CUT_OFF: 'cut', cutOff: () => null, OUTPUT_CUT_OFF: 'cut', WINDOW_FULL: 'full' },
  './cutThinking': load('src/lib/cutThinking.ts', {}),
  './mentions': { resolveMentions: () => ({ mentions: [], grants: [] }) },
  './providers': {
    getAdapter: () => ({
      stream: async (opts) => {
        calls.push(opts.effort);
        opts.onToken('answer');
        return { toolCalls: [], usage: { input: 10, output: 2 } };
      },
    }),
  },
  './paint': { painted: async () => {} },
  './providers/modelOptions': { modelMediaInputs: () => [], optionsForModel: () => ({}) },
  './remote/chat': { isRemoteChat: () => false },
  './stats': { replyStats: () => ({}), stepStats: () => null },
  './storage': { apiKeys: { get: async () => 'k' }, uid: () => 'u1' },
  './tools': { availableTools: () => [], executeTool: async () => ({ output: '' }) },
  './tools/prompt': { systemPrompt: () => 'sys' },
  './view': { currentView: () => ({ active: { endpointId: 'e1', model: 'm' } }) },
});

test('the side chat panel is registered for /btw and opens the side tab', () => {
  assert.equal(typeof hookAsk, 'function');
  assert.equal(typeof hookOpen, 'function');
  openTabs = [];
  hookOpen();
  assert.deepEqual(openTabs, [{ kind: 'side' }]);
});

test('askSide answers with the thread effort override, or the model setting without one', async () => {
  calls.length = 0;
  await sideChat.askSide('c1', 'why?');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls, ['high']);
  calls.length = 0;
  sideState.chats.c2.effort = undefined;
  await sideChat.askSide('c2', 'why?');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls, ['low']);
  calls.length = 0;
  await sideChat.askSide('c2', 'why harder?', [], { effort: 'high' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(calls, ['high']);
  assert.equal(sideState.chats.c2.effort, 'high');
});
