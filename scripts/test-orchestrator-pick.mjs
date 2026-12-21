import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

/**
 * The Orchestrator a chat runs on: what the store keeps (Conversation.orchestratorId, Message.
 * orchestration, the roles' step numbers), what sending goes by (lib/view), and what the composer
 * and pickers say about it. No native storage, no provider calls.
 */

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');
const src = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const compile = (code) =>
  ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;

/** One top-level function from a component file, which pulls in React and the app when loaded whole. */
function slice(file, name, end, bindings = {}) {
  const text = src(file);
  const from = text.indexOf(`export function ${name}`);
  assert.ok(from >= 0, `${file} has ${name}`);
  const to = text.indexOf(end, from);
  assert.ok(to > from, `${name} isn't followed by ${end}`);
  return load(compile(text.slice(from, to)), bindings);
}

/** A compiled snippet run with its imports supplied as bindings. */
function load(code, bindings = {}) {
  const exports = {};
  new Function('exports', ...Object.keys(bindings), code)(exports, ...Object.values(bindings));
  return exports;
}

/** A src module, with every `@/` import answered from `stubs` and packages taken from node_modules. */
function loadSrc(spec, stubs) {
  const file = spec.replace(/^@\//, 'src/') + '.ts';
  const module = { exports: {} };
  const require = (name) => {
    const nested = name.startsWith('./') ? path.posix.join(path.posix.dirname(spec), name) : name;
    if (nested in stubs) return stubs[nested];
    if (name in stubs) return stubs[name];
    if (name.startsWith('@/') || name.startsWith('.')) throw new Error(`${spec} imports ${name}, which the test doesn't stub`);
    return nodeRequire(name);
  };
  vm.runInThisContext(`(function(require,module,exports){${compile(src(file))}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

// ---- the chats store keeps the Orchestrator with the chat ---------------------------------------

let ids = 0;
const chats = loadSrc('@/store/chats', {
  react: { useMemo: (fn) => fn() },
  '@/lib/attachments': { deleteAttachment: () => {} },
  '@/lib/chatIndex': { interruptContent: (c) => c, isDraft: () => false, previewOf: () => '', summarize: () => ({}), waitingOn: () => undefined },
  '@/lib/chatWire': { chatWire: () => ({}) },
  '@/lib/mirror': { mirror: () => () => {} },
  '@/lib/devices/passing': { CHAT_ACTIONS: {}, tellOwner: () => {} },
  '@/lib/presence': { chatInFront: () => true },
  '@/lib/storage': {
    isStub: (c) => !!c?.stub,
    loadStub: () => {},
    restub: (c, summary) => ({ ...c, ...summary }),
    splitJsonFileStorage: () => ({ getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }),
    stubLoaded: () => true,
    stubSummary: () => undefined,
    uid: () => `id${++ids}`,
  },
  '@/lib/workspace': { chatWorkspace: () => ({ remove: () => {} }) },
  '@/lib/remote/cache': { removeRemoteCache: () => {} },
  '@/platform/desktop': { isWebClient: () => false },
});
const state = () => chats.useChats.getState();
const chat = (id) => state().conversations[id];

test('a chat keeps the Orchestrator it was started on, and loses it when a model is picked', () => {
  const withPair = state().create('e1', 'strong', { orchestratorId: 'o1' });
  assert.equal(chat(withPair).orchestratorId, 'o1');
  const alone = state().create('e1', 'strong');
  assert.equal(alone.orchestratorId, undefined);

  // Switching to another pair, from the picker or from sending, moves the chat along with it.
  state().setModel(withPair, 'e1', 'strong', 'o2');
  assert.deepEqual({ endpointId: chat(withPair).endpointId, model: chat(withPair).model, orchestratorId: chat(withPair).orchestratorId }, {
    endpointId: 'e1',
    model: 'strong',
    orchestratorId: 'o2',
  });
  // A plain model picked: the fourth argument is what the pickers give then, and it takes the chat
  // off orchestration rather than leaving the old pair behind.
  for (const off of [undefined, null]) {
    state().setModel(withPair, 'e1', 'cheap', off);
    assert.equal(chat(withPair).model, 'cheap');
    assert.equal(chat(withPair).orchestratorId, undefined, `setModel(..., ${String(off)})`);
  }
});

test('a chat Clanker does not run keeps its own model and pair when the page switches', () => {
  const remoteChat = state().create('e1', 'strong', { backendId: 'bridge-1', orchestratorId: 'o1' });
  state().setModel(remoteChat, 'e2', 'other', 'o9');
  assert.equal(chat(remoteChat).endpointId, 'e1');
  assert.equal(chat(remoteChat).model, 'strong');
  assert.equal(chat(remoteChat).orchestratorId, 'o1');
});

test('a reply remembers which role answered it, and each step which model ran it', () => {
  const id = state().create('e1', 'strong', { orchestratorId: 'o1' });
  const reply = state().addMessage(id, { role: 'assistant', content: [], status: 'streaming', model: 'strong' });
  state().updateMessage(id, reply, { orchestration: { role: 'planner', model: 'strong', reason: 'Planning', name: 'Mix' } });
  assert.deepEqual(chat(id).messages[0].orchestration, { role: 'planner', model: 'strong', reason: 'Planning', name: 'Mix' });
  // Control passing to the executor rewrites it, so the reply says what answered each part of it.
  state().updateMessage(id, reply, { orchestration: { role: 'executor', model: 'cheap', reason: 'Executing plan', name: 'Mix' } });
  assert.equal(chat(id).messages[0].orchestration.role, 'executor');
  assert.equal(chat(id).messages[0].orchestration.model, 'cheap');
  // The numbers of a step on the other model belong to that model, not to the chat's own.
  state().updateMessage(id, reply, {
    steps: [{ tokens: 10, ms: 20, model: 'cheap', endpointId: 'e2', role: 'executor', reason: 'Executing plan' }],
  });
  const step = chat(id).messages[0].steps[0];
  assert.equal(step.model, 'cheap');
  assert.equal(step.endpointId, 'e2');
  assert.equal(step.role, 'executor');
  assert.equal(step.reason, 'Executing plan');
});

// ---- sending goes by the calling page's pick, or by the chat's own -------------------------------

const picked = { active: { endpointId: 'e1', model: 'strong' }, activeOrchestratorId: 'o1' };
let views = null;
const view = loadSrc('@/lib/view', {
  '@/platform/link': { setViews: (v) => (views = v) },
  '@/store/backends': { useBackends: { getState: () => ({ selected: 'local', device: null }) } },
  '@/store/settings': { useSettings: { getState: () => picked } },
  '@/store/ui': { useUI: { getState: () => ({ newChatMemoryOff: false, newChatProjectId: null }) } },
});

test('a new chat is started on the Orchestrator the page picked', () => {
  assert.equal(view.currentView().activeOrchestratorId, 'o1');
  // The page registers its view, so the web version's picks travel with each of its calls.
  assert.equal(views.current, view.currentView);
  const page = { ...view.currentView(), activeOrchestratorId: 'o2' };
  const seen = view.underView(page, () => view.currentView());
  assert.equal(seen.activeOrchestratorId, 'o2');
  assert.equal(view.currentView().activeOrchestratorId, 'o1', 'back to this page’s own afterwards');
});

test('a background chat turn keeps its own Orchestrator, not another chat’s', () => {
  // What carryOn (lib/chat) builds for a chat not on screen: the chat's own model and pair.
  const background = { id: 'c', endpointId: 'e9', model: 'slow', orchestratorId: 'o7' };
  const viewOfChat = { ...view.currentView(), active: { endpointId: background.endpointId, model: background.model }, activeOrchestratorId: background.orchestratorId };
  view.underView(viewOfChat, () => {
    const v = view.currentView();
    assert.deepEqual(v.active, { endpointId: 'e9', model: 'slow' });
    assert.equal(v.activeOrchestratorId, 'o7');
  });
  // A chat on one model says so, which is what clears the pair off it when it sends.
  const plain = { ...view.currentView(), activeOrchestratorId: undefined };
  assert.equal(view.underView(plain, () => view.currentView().activeOrchestratorId), undefined);
});

// ---- what the composer and its card say ---------------------------------------------------------

const { resolveEffort, orchestratorStatus, findOrchestrator } = loadSrc('@/store/settings', {
  react: { useMemo: (fn) => fn() },
  '@/lib/providers': { defaultEffort: (levels) => levels[Math.floor(levels.length / 2)], isSubscriptionType: () => false },
  '@/lib/speech/models': { DEFAULT_SPEECH_MODEL: 'speech', isSpeechModelId: () => false },
  '@/lib/swarm/core': { DEFAULT_SWARM_LEAD: 'lead', SWARM_ROLES: ['planner', 'worker', 'verifier'], swarmLeadNameError: () => undefined },
  '@/lib/mirror': { mirror: () => () => {} },
  '@/lib/secrets': { endpointHeaderSecrets: { attach: () => {} }, persistedEndpoint: (e) => e },
  // The settings store uses this as its persist storage directly, so it has to be the store itself.
  '@/lib/storage': {
    apiKeys: { get: () => undefined },
    jsonFileStorage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
  },
  '@/lib/subscriptions/credentials': { subscriptionAuth: { accountIds: () => [] } },
  '@/platform/desktop': { isDesktop: () => false },
  './subscriptionUsage': { useSubscriptionUsage: { getState: () => ({}) } },
});
const { turnEffort } = slice('src/components/ComposerDock.tsx', 'turnEffort', '\nconst styles', { resolveEffort });
const { orchestratorLabel } = slice('src/components/ModelPicker.tsx', 'orchestratorLabel', '\n/**');
const { restorePick } = slice('src/components/ChatScreen.tsx', 'restorePick', '\n/**', { findOrchestrator });

const pair = {
  id: 'o1',
  name: 'Think then do',
  planner: { endpointId: 'e1', model: 'strong', effort: 'high' },
  executor: { endpointId: 'e2', model: 'cheap' },
};
const settings = {
  endpoints: [
    { id: 'e1', name: 'One', type: 'openai', models: ['strong'], efforts: { strong: ['off', 'low', 'high'] } },
    { id: 'e2', name: 'Two', type: 'gemini', models: ['cheap'], efforts: { cheap: ['low', 'high'] } },
  ],
  efforts: { 'e1|strong': 'low', 'e2|cheap': 'high' },
  orchestrators: [pair],
};

test('the gauge shows the level the turn actually asks for, and only moves what it can', () => {
  // A single model: the level saved for it.
  assert.deepEqual(turnEffort(settings, { endpointId: 'e1', model: 'strong' }), { levels: ['off', 'low', 'high'], level: 'low' });
  // Its planner's level belongs to the pair while the model still takes it: the composer reports
  // that one, and lib/chat sends the same.
  assert.equal(turnEffort(settings, pair.planner).level, 'high');
  // A level the model no longer takes is dropped for the saved one rather than sent anyway.
  assert.equal(turnEffort(settings, { ...pair.planner, effort: 'ultra' }).level, 'low');
  // A model with nothing to choose has no gauge at all.
  assert.equal(turnEffort(settings, { endpointId: 'e2', model: 'gone' }), null);
});

test('the model card names both models, or what is missing from them', () => {
  const label = (id) => orchestratorLabel(orchestratorStatus(settings, id));
  assert.equal(label(undefined), undefined, 'a chat on one model says nothing about pairs');
  assert.deepEqual(label('o1'), { planner: 'strong', executor: 'cheap', note: undefined });
  // One of its models deleted: the pair is still named, and says which side needs choosing.
  const half = { ...settings, orchestrators: [{ ...pair, executor: { endpointId: 'e2', model: 'ghost' } }] };
  assert.deepEqual(orchestratorLabel(orchestratorStatus(half, 'o1')), {
    planner: 'strong',
    executor: 'ghost',
    note: 'Needs a new executor model. Pick one in Settings.',
  });
  // The pair itself deleted: say that, and let the picker below take the chat off it.
  assert.deepEqual(orchestratorLabel(orchestratorStatus(settings, 'gone')), {
    note: 'Its Orchestrator was deleted. Pick a pair or a single model below.',
  });
});

// ---- reopening a chat puts its own pick back on the page ----------------------------------------

const endpoints = settings.endpoints;
const orchestrators = settings.orchestrators;
const onModel = { endpointId: 'e1', model: 'strong' };

test('a chat on an Orchestrator gets that pair back, wherever the page is', () => {
  const chat = { endpointId: 'e1', model: 'strong', orchestratorId: 'o1' };
  // Another chat left a different pair picked. Setting the pair is enough: picking it brings its
  // planner in as the model, so the chat's history is answered by the pair it was started on.
  const page = { active: { endpointId: 'e2', model: 'cheap' }, activeOrchestratorId: 'other' };
  assert.deepEqual(restorePick(chat, page, { endpoints, orchestrators }), { activeOrchestratorId: 'o1' });
  // Already the page's pick, so reopening the same chat changes nothing (and doesn't re-render).
  assert.deepEqual(restorePick(chat, { active: onModel, activeOrchestratorId: 'o1' }, { endpoints, orchestrators }), {});
  // Its planner no longer set up here: the pair still comes back, since it's the pair that needs
  // fixing in Settings rather than some other model that happens to be picked.
  const orphan = { endpointId: 'e9', model: 'ghost', orchestratorId: 'o1' };
  assert.deepEqual(restorePick(orphan, page, { endpoints, orchestrators }), { activeOrchestratorId: 'o1' });
});

test('a chat whose pair was deleted goes back to its own model, not to another chat’s pick', () => {
  const chat = { endpointId: 'e1', model: 'strong', orchestratorId: 'deleted' };
  const page = { active: { endpointId: 'e2', model: 'cheap' }, activeOrchestratorId: undefined };
  // The model first, since picking a pair moves the model; then the pair's id, so the composer can
  // say the pair is gone instead of naming a model the chat never ran on.
  assert.deepEqual(restorePick(chat, page, { endpoints, orchestrators }), { active: onModel, activeOrchestratorId: 'deleted' });
});

test('a chat on one model goes back to that model, which takes the page off any pair', () => {
  const chat = { endpointId: 'e1', model: 'strong' };
  const page = { active: { endpointId: 'e2', model: 'cheap' }, activeOrchestratorId: 'o1' };
  assert.deepEqual(restorePick(chat, page, { endpoints, orchestrators }), { active: onModel });
  assert.deepEqual(restorePick(chat, { active: onModel }, { endpoints, orchestrators }), {});
  // Its model isn't set up here: picking a new one is the user's, so the page is left alone.
  assert.deepEqual(restorePick({ endpointId: 'e9', model: 'ghost' }, page, { endpoints, orchestrators }), {});
});
