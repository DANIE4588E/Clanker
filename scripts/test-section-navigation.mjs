import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const { StackRouter } = require('../node_modules/expo-router/build/react-navigation/routers/StackRouter.js');

function load(file, bindings) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'localStorage', outputText)((name) => {
    if (name in bindings) return bindings[name];
    throw new Error(`Unexpected import ${name} in ${file}`);
  }, module, module.exports, undefined);
  return module.exports;
}

// Run the production section hook, UI store and layer hook with Expo's actual stack reducer.
// The only simulated pieces are React mounting and the imperative action queue.
function harness() {
  let serial = 0;
  const { useUI } = load('src/store/ui.ts', {
    zustand: require('zustand'), '@/lib/storage': { uid: () => `layer-${++serial}` },
  });
  const conversations = { main: {}, projectChat: { projectId: 'project' }, otherChat: {}, agentChat: { agent: { role: 'thread' } } };
  let cleanup;
  const { useChatLayer } = load('src/lib/useChatLayer.ts', {
    react: { useLayoutEffect: (effect) => { cleanup = effect(); } },
    '@/store/ui': { useUI }, '@/store/chats': { useChats: { getState: () => ({ conversations }) } },
  });
  const stack = StackRouter({ initialRouteName: '(drawer)' });
  const names = ['(drawer)', 'projects/[id]', 'projects/chat', 'schedules/index', 'schedules/edit', 'library/index', 'settings/index', 'settings/general', 'settings/providers', 'skills/index', 'agent/index'];
  const options = { routeNames: names, routeParamList: {}, routeGetIdList: {} };
  let state = { key: 'test-stack', stale: false, type: 'stack', index: 0, routeNames: names, routeKeySeq: 1, routes: [{ key: 'drawer', name: '(drawer)' }] };
  const mounted = new Map();
  const queue = [];
  function flush() {
    for (const action of queue.splice(0)) {
      const next = stack.getStateForAction(state, action, options).state;
      assert.ok(next, `Unhandled ${action.type}`);
      const keys = new Set(next.routes.map((r) => r.key));
      // Native transitions can unmount removed layers in either order.
      for (const r of state.routes) {
        if (!keys.has(r.key)) { mounted.get(r.key)?.(); mounted.delete(r.key); }
      }
      const previous = new Set(state.routes.map((r) => r.key));
      state = next;
      for (const r of state.routes) {
        if (previous.has(r.key)) continue;
        if (r.name === 'projects/[id]' || r.name === 'projects/chat') {
          useChatLayer({ currentId: r.params?.chat ?? null, newChatProjectId: r.params?.chat ? null : r.params?.project ?? r.params?.id });
          mounted.set(r.key, cleanup);
        }
      }
    }
  }
  const router = {
    dismiss: (count) => queue.push({ type: 'POP', payload: { count } }),
    push: (href) => {
      const pathname = typeof href === 'string' ? href : href.pathname;
      const name = pathname.slice(1) + (['/schedules', '/library', '/settings', '/skills', '/agent'].includes(pathname) ? '/index' : '');
      queue.push({ type: 'PUSH', payload: { name, params: href.params } });
    },
  };
  const layout = load('src/lib/layout.ts', {
    // Expo SDK 58 wraps the app stack in a synthetic __root navigator. A flat mock
    // hides bugs where section navigation mistakenly inspects that outer stack.
    'expo-router': { router, useNavigationContainerRef: () => ({ getRootState: () => ({
      index: 0, routes: [{ name: '__root', state }],
    }) }) },
    react: { useCallback: (callback) => callback }, 'react-native': {},
  });
  const openSection = layout.useOpenSection();
  const useChats = { getState: () => ({ conversations }) };
  const workbench = { key: null, open: false, setOpen: (open) => { workbench.open = open; } };
  const sections = load('src/lib/sections.ts', {
    'expo-router': {}, react: { useCallback: (callback) => callback }, '@/lib/layout': { ...layout, useWideLayout: () => false },
    '@/store/agent': { useAgent: { getState: () => ({ agents: { a: { state: { threadId: 'agentChat' } } } }) } }, '@/store/chats': { useChats }, '@/store/ui': load('src/store/ui.ts', {
      zustand: { create: () => () => useUI }, '@/lib/storage': {},
    }),
  });
  const { useOpenChat } = load('src/components/openChat.ts', {
    react: { useCallback: (callback) => callback }, 'react-native': { Dimensions: { get: () => ({ width: 400 }) }, Platform: { OS: 'android' } },
    '@/lib/layout': layout, '@/lib/sections': sections, '@/store/chats': { useChats }, '@/store/ui': { useUI }, '@/store/workbench': { useWorkbench: { getState: () => workbench } },
    './ProjectMenu': { openProjectChat: (projectId, chat) => {
      router.push({ pathname: '/projects/[id]', params: { id: projectId } });
      router.push({ pathname: '/projects/chat', params: { project: projectId, chat } });
    } },
  });
  const openChat = useOpenChat();
  useUI.getState().openMain('main');
  return {
    useUI, conversations, openSection, flush, workbench,
    openTab(id) { sections.useOpenTab()(id); flush(); },
    /** As a tapped notification does. */
    openChat(id) { const found = openChat(id); flush(); return found; },
    get top() { return state.routes[state.index].name; },
    section(href, opts) { openSection(href, opts); flush(); },
    project(chat = 'projectChat') {
      router.push({ pathname: '/projects/[id]', params: { id: 'project' } });
      router.push({ pathname: '/projects/chat', params: { project: 'project', ...(chat ? { chat } : {}) } });
      flush();
    },
    push(href) { router.push(href); flush(); },
    back() { router.dismiss(1); flush(); },
    get state() { return state; },
  };
}

for (const project of [false, true]) {
  test(`${project ? 'project' : 'main'} chat → schedules → chat restores the same screen`, () => {
    const h = harness();
    if (project) h.project();
    const chatRoute = h.state.routes[h.state.index];
    const chatId = h.useUI.getState().currentId;
    h.section('/schedules');
    h.section('/');
    assert.equal(h.useUI.getState().currentId, chatId);
    assert.equal(h.state.routes[h.state.index], chatRoute, 'keep the screen instance and its local state');
    if (project) {
      h.back();
      assert.equal(h.state.routes[h.state.index].name, 'projects/[id]');
      h.back();
      assert.equal(h.useUI.getState().currentId, 'main', 'normal project back behaviour remains intact');
    }
  });
}

test('switching through multiple sections does not pile pages above the last chat', () => {
  const h = harness();
  h.project();
  const chatRoute = h.state.routes[h.state.index];
  for (const href of ['/schedules', '/library', '/settings', '/skills', '/schedules']) {
    h.section(href);
    assert.equal(h.state.routes.length, 4);
    assert.equal(h.state.routes[2], chatRoute);
    assert.equal(h.useUI.getState().currentId, 'projectChat');
  }
  h.section('/');
  assert.equal(h.state.routes.length, 3);
});

test('nested section pages dismiss only as far as the chat', () => {
  const h = harness();
  h.project();
  h.section('/schedules');
  h.push('/schedules/edit');
  h.section('/library');
  assert.deepEqual(h.state.routes.map((r) => r.name), ['(drawer)', 'projects/[id]', 'projects/chat', 'library/index']);
  h.back();
  assert.equal(h.useUI.getState().currentId, 'projectChat');
});

test('a new chat inside a project keeps its project and temporary-chat selection', () => {
  const h = harness();
  h.project(null);
  h.useUI.getState().setNewChatMemoryOff(true);
  h.section('/schedules');
  h.section('/');
  const ui = h.useUI.getState();
  assert.equal(ui.currentId, null);
  assert.equal(ui.newChatProjectId, 'project');
  assert.equal(ui.newChatMemoryOff, true);
});

test('a chat started on a project screen returns to its new id rather than the original empty route', () => {
  const h = harness();
  h.project(null);
  h.useUI.getState().open('projectChat');
  h.section('/library');
  h.section('/');
  assert.equal(h.useUI.getState().currentId, 'projectChat');
});

for (const id of [null, 'otherChat']) {
  test(`explicit ${id ? 'chat selection' : 'new chat'} resets project layers without reviving the old chat`, () => {
    const h = harness();
    h.project();
    h.section('/schedules');
    h.openSection('/', { resetChat: true });
    // Sidebar updates the main chat before Expo flushes queued route removals.
    h.useUI.getState().openMain(id);
    h.flush();
    assert.equal(h.state.routes.length, 1);
    assert.equal(h.useUI.getState().currentId, id);
    assert.equal(h.useUI.getState().layers.length, 0);
  });
}

test('a new chat on the main screen asks for the cursor, and opening another chat drops that', () => {
  const h = harness();
  const focus = () => h.useUI.getState().focusNewChat;
  assert.equal(focus(), false);
  h.project();
  h.openSection('/', { resetChat: true });
  h.useUI.getState().openMain(null);
  h.flush();
  assert.equal(focus(), true, 'kept until the pages over it are gone');
  h.useUI.getState().openMain('otherChat');
  assert.equal(focus(), false);
  h.useUI.getState().openMain(null);
  h.useUI.getState().open('main');
  assert.equal(focus(), false);
});

test('explicitly selecting another project chat replaces rather than nests the old one', () => {
  const h = harness();
  h.project();
  h.section('/schedules');
  h.section('/', { resetChat: true });
  h.project('otherChat');
  assert.equal(h.state.routes.length, 3);
  assert.equal(h.useUI.getState().layers.length, 2);
  assert.equal(h.useUI.getState().currentId, 'otherChat');
  h.back();
  h.back();
  assert.equal(h.useUI.getState().currentId, 'main');
});

test('already on the chat: returning is a no-op', () => {
  const h = harness();
  h.project();
  const before = h.state;
  h.section('/');
  assert.equal(h.state, before);
});

for (const project of [false, true]) {
  test(`Settings back to ${project ? 'project' : 'main'} chat works through Expo's outer navigator`, () => {
    const h = harness();
    if (project) h.project();
    const chatRoute = h.state.routes[h.state.index];
    const chatId = h.useUI.getState().currentId;
    h.section('/settings');
    h.section('/settings/general');
    h.section('/settings/providers');
    assert.equal(h.state.routes.length, project ? 4 : 2, 'Settings tabs replace each other');
    h.section('/');
    assert.equal(h.state.routes[h.state.index], chatRoute);
    assert.equal(h.useUI.getState().currentId, chatId);
  });
}

// ---- Opening a chat from a notification ------------------------------------------------------------

for (const [from, go] of Object.entries({
  'the chat itself': () => {},
  'another main chat': (h) => h.useUI.getState().openMain('otherChat'),
  'a page over it': (h) => h.section('/settings'),
  'pages piled up over it': (h) => (h.section('/schedules'), h.push('/schedules/edit')),
  'the agent’s page': (h) => h.section('/agent'),
  'a project chat': (h) => h.project('otherChat'),
  'a page over a project chat': (h) => (h.project('otherChat'), h.section('/library')),
})) {
  for (const [id, project] of [['main', false], ['projectChat', true], ['agentChat', false]]) {
    test(`a notification opens ${id} from ${from}`, () => {
      const h = harness();
      go(h);
      h.useUI.getState().setDrawerOpen(true);
      assert.equal(h.openChat(id), true);
      assert.equal(h.top, project ? 'projects/chat' : '(drawer)');
      assert.equal(h.state.routes.length, project ? 3 : 1);
      assert.equal(h.useUI.getState().currentId, id);
      assert.equal(h.useUI.getState().drawerOpen, false);
    });
  }
}

test('a notification for the project chat under other pages returns to that screen', () => {
  const h = harness();
  h.project();
  const chatRoute = h.state.routes[h.state.index];
  h.section('/settings');
  h.openChat('projectChat');
  assert.equal(h.state.routes[h.state.index], chatRoute);
});

test('a phone’s workbench over the chat is put away, and a chat that isn’t here opens nothing', () => {
  const h = harness();
  Object.assign(h.workbench, { key: 'chat:main', open: true });
  h.section('/settings');
  assert.equal(h.openChat('gone'), false);
  assert.equal(h.top, 'settings/index');
  assert.equal(h.workbench.open, true);
  h.openChat('main');
  assert.equal(h.workbench.open, false);
});

test('Home goes back to the chat from before the agent’s notification', () => {
  const h = harness();
  h.openChat('agentChat');
  h.openTab('home');
  assert.equal(h.useUI.getState().currentId, 'main');
});
