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

function load(file, stubs = {}) {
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

const types = load('computer/types.ts');
const policy = load('computer/policy.ts', { './types': types });

const listing = [
  'App: Untitled - Notepad (notepad.exe) · 1920×1200 px at (0, 0)',
  'Focus: Edit "Text editor"',
  '[1] Button "Save" @(340,220)',
  '[2] Button "Send \\"now\\"" @(400,230)',
  '[3] Edit "Password" @(500,300) edit password',
  '[4] MenuItem "Delete" @(120,-40)',
].join('\n');

const obs = (over = {}) => ({
  seq: 1,
  app: { title: 'Untitled - Notepad', process: 'notepad.exe', pid: 1, windowId: 2 },
  screen: { x: 0, y: 0, width: 1920, height: 1200, scale: 1, monitors: 1, virtX: 0, virtY: 0, virtWidth: 1920, virtHeight: 1200 },
  listing,
  elements: 4,
  truncated: false,
  focused: { role: 'Edit', name: 'Text editor', isPassword: false },
  cursor: { x: 0, y: 0 },
  locked: false,
  secureDesktop: false,
  stopRequested: false,
  takeover: false,
  screenshot: null,
  ...over,
});

test('parseListing reads roles, escaped names, flags and negative coordinates', () => {
  const els = types.parseListing(listing);
  assert.equal(els.length, 4);
  assert.deepEqual(els[0], { index: 1, role: 'Button', name: 'Save', flags: [], x: 340, y: 220 });
  assert.equal(els[1].name, 'Send "now"');
  assert.deepEqual(els[2].flags, ['edit', 'password']);
  assert.equal(els[3].y, -40);
  assert.equal(types.parseListing('Some other text\n[9] Broken').length, 0);
});

test('elementOf finds an element by number or returns null', () => {
  assert.equal(types.elementOf(2, obs()).name, 'Send "now"');
  assert.equal(types.elementOf(99, obs()), null);
  assert.equal(types.elementOf(1, null), null);
});

test('describeAction describes clicks by element, typing and keys', () => {
  assert.equal(types.describeAction({ kind: 'click', element: 1 }, obs()), 'Click Button "Save"');
  assert.equal(types.describeAction({ kind: 'click', x: 10, y: 20 }, obs()), 'Click (10, 20)');
  assert.equal(types.describeAction({ kind: 'type', text: 'hello\nworld' }), 'Type "hello world"');
  assert.equal(types.describeAction({ kind: 'key', combo: 'ctrl+s' }), 'Press ctrl+s');
  assert.equal(types.describeAction({ kind: 'wait', ms: 500 }), 'Wait 500 ms');
});

test('mode off blocks everything; observe allows only annotate and wait', () => {
  assert.equal(policy.evaluate({ kind: 'wait', ms: 10 }, obs(), { mode: 'off' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'click', element: 1 }, obs(), { mode: 'observe' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'type', text: 'x' }, obs(), { mode: 'observe' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'annotate', marks: [{ element: 1 }] }, obs(), { mode: 'observe' }).verdict, 'allow');
  assert.equal(policy.evaluate({ kind: 'wait', ms: 5 }, obs(), { mode: 'observe' }).verdict, 'allow');
});

test('hard blocks: lock screen, secure desktop, UAC, takeover and stop', () => {
  for (const action of [{ kind: 'click', element: 1 }, { kind: 'type', text: 'hi' }]) {
    assert.equal(policy.evaluate(action, obs({ locked: true }), { mode: 'auto' }).verdict, 'block');
    assert.equal(policy.evaluate(action, obs({ secureDesktop: true }), { mode: 'auto' }).verdict, 'block');
    assert.equal(policy.evaluate(action, obs({ takeover: true }), { mode: 'auto' }).verdict, 'block');
    assert.equal(policy.evaluate(action, obs({ stopRequested: true }), { mode: 'auto' }).verdict, 'block');
  }
  const uac = obs({ app: { title: 'User Account Control', process: 'consent.exe', pid: 9, windowId: 9 } });
  assert.equal(policy.evaluate({ kind: 'click', x: 1, y: 2 }, uac, { mode: 'auto' }).verdict, 'block');
  const lock = obs({ app: { title: 'Lock', process: 'LockApp.exe', pid: 9, windowId: 9 } });
  assert.equal(policy.evaluate({ kind: 'key', combo: 'enter' }, lock, { mode: 'auto' }).verdict, 'block');
});

test('own window: clicking or typing inside Clanker is blocked, annotating is fine', () => {
  const own = obs({ app: { title: 'Clanker', process: 'clanker-desktop.exe', pid: 3, windowId: 4 } });
  assert.equal(policy.evaluate({ kind: 'click', x: 5, y: 5 }, own, { mode: 'auto' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'type', text: 'x' }, own, { mode: 'auto' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'annotate', marks: [{ x: 1, y: 1 }] }, own, { mode: 'auto' }).verdict, 'allow');
});

test('types passwords but never card numbers', () => {
  const pw = obs({ focused: { role: 'Edit', name: 'Password', isPassword: true } });
  assert.equal(policy.evaluate({ kind: 'type', text: 'hunter2' }, pw, { mode: 'auto' }).verdict, 'allow');
  assert.equal(policy.evaluate({ kind: 'click', element: 3 }, obs(), { mode: 'auto' }).verdict, 'allow');
  assert.equal(policy.evaluate({ kind: 'type', text: 'Order 66 ships today' }, obs(), { mode: 'auto' }).verdict, 'allow');
  const card = policy.evaluate({ kind: 'type', text: '4111 1111 1111 1111' }, obs(), { mode: 'auto' });
  assert.equal(card.verdict, 'block');
});

test('a single character goes through computer_type, not computer_key, in a password field', () => {
  const pw = obs({ focused: { role: 'Edit', name: 'Password', isPassword: true } });
  assert.equal(policy.evaluate({ kind: 'key', combo: 'a' }, pw, { mode: 'auto' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'key', combo: 'Enter' }, pw, { mode: 'auto' }).verdict, 'allow');
  assert.equal(policy.evaluate({ kind: 'key', combo: 'Tab' }, pw, { mode: 'auto' }).verdict, 'allow');
  assert.equal(policy.evaluate({ kind: 'key', combo: 'ctrl+a' }, pw, { mode: 'auto' }).verdict, 'allow');
  assert.equal(policy.evaluate({ kind: 'key', combo: 'a' }, obs(), { mode: 'auto' }).verdict, 'allow');
});

test('the password a session types is kept out of captions, and only what the user gave goes in', async () => {
  const acts = [];
  const NOT_GIVEN = 'The user never gave that text in this chat.';
  const creds = { NOT_GIVEN, givenByUser: (id, text) => text === 'hunter2' };
  const pw = obs({ focused: { role: 'Edit', name: 'Password', isPassword: true } });
  let screen = pw;
  const { useComputerSession: store } = load('../store/computer.ts', {
    zustand: nodeRequire('zustand'),
    '@/lib/computer/host': {
      hostComputerSession: async () => ({ since: 0 }),
      hostComputerEvents: () => new Promise(() => {}),
      hostComputerObserve: async () => screen,
      hostComputerStop: async () => ({}),
      hostComputerCaption: async () => ({}),
      hostComputerResume: async () => ({}),
      hostComputerAct: async (action) => {
        acts.push(action);
        return { status: `Typed "${action.text}"`, observation: screen };
      },
      computerErrorText: (e) => e.message,
    },
    '@/lib/computer/orb': { startOrb() {}, stopOrb() {} },
    '@/lib/computer/overlay': { hideOrb() {}, hideOverlay() {}, orbShowing: () => false, showOrb() {}, syncOverlay() {}, hideMainForRun() {} },
    '@/lib/computer/policy': policy,
    '@/lib/computer/types': types,
    '@/lib/credentials': creds,
    '@/lib/storage': { uid: () => 'session' },
    '@/platform/desktop': { isDesktop: () => true },
    '@/store/asks': {},
    '@/store/settings': { useSettings: { getState: () => ({ computer: { mode: 'auto' } }) } },
  });
  await store.getState().begin('a', 'shell');
  await store.getState().observe();
  await assert.rejects(store.getState().run({ kind: 'type', text: 'guess123' }, { conversationId: 'a' }), /never gave/);
  assert.deepEqual(acts, [], 'nothing was sent to the host');
  const res = await store.getState().run({ kind: 'type', text: 'hunter2' }, { conversationId: 'a' });
  assert.equal(acts[0].secret, true, 'the host is told it is a password');
  assert.equal(res.status, 'Typed the password or code.');
  assert.equal(store.getState().actions.at(-1).status, 'Typed the password or code.');
  assert.equal(store.getState().caption, 'Typed the password or code.');
  // Text into an ordinary field keeps the host's own words.
  screen = obs();
  await store.getState().observe();
  const plain = await store.getState().run({ kind: 'type', text: 'hello' }, { conversationId: 'a' });
  assert.equal(plain.status, 'Typed "hello"');
  assert.notEqual(acts.at(-1).secret, true);
  const shown = JSON.stringify([store.getState().actions, store.getState().caption]);
  assert.ok(!shown.includes('hunter2') && !shown.includes('guess123'), 'the password never shows');
  await store.getState().stop();
});

test('describeAction keeps a typed password out of the caption', () => {
  const pw = obs({ focused: { role: 'Edit', name: 'Password', isPassword: true } });
  assert.equal(types.describeAction({ kind: 'type', text: 'hunter2', secret: true }, obs()), 'Type the password or code');
  assert.equal(types.describeAction({ kind: 'type', text: 'hunter2' }, pw), 'Type the password or code');
  assert.equal(types.describeAction({ kind: 'type', text: 'hunter2' }, obs()), 'Type "hunter2"');
});

test('consequential clicks ask in ask mode, once per session when allowed', () => {
  const del = policy.evaluate({ kind: 'click', element: 4 }, obs(), { mode: 'ask' });
  assert.equal(del.verdict, 'confirm');
  assert.ok(del.reason.includes('MenuItem Delete'));
  const send = policy.evaluate({ kind: 'click', element: 2 }, obs(), { mode: 'ask' });
  assert.equal(send.verdict, 'confirm');
  assert.equal(policy.evaluate({ kind: 'click', element: 1 }, obs(), { mode: 'ask' }).verdict, 'allow');
  // Allowing for the session stops the same question.
  const allowed = new Set([del.key, send.key]);
  assert.equal(policy.evaluate({ kind: 'click', element: 4 }, obs(), { mode: 'ask', allowedKeys: allowed }).verdict, 'allow');
  // Auto skips the question.
  assert.equal(policy.evaluate({ kind: 'click', element: 4 }, obs(), { mode: 'auto' }).verdict, 'allow');
});

test('isConsequential matches risky words and not ordinary ones', () => {
  for (const w of ['Button Send', 'MenuItem Delete', 'Button Pay now', 'Button Submit', 'Button Log out', 'Button Install']) {
    assert.equal(policy.isConsequential(w), true, w);
  }
  for (const w of ['Button Save', 'Edit Notes', 'Button Next', 'MenuItem Open', 'TabItem Settings']) {
    assert.equal(policy.isConsequential(w), false, w);
  }
});

test('computer turns cannot fall back to the shell or delegate desktop control', () => {
  const check = (tool, phase, task = false, chat = 'a') =>
    policy.computerToolRefusal(tool, chat, task, { phase, conversationId: 'a' });
  for (const tool of ['run_shell', 'spawn_agent', 'message_agent']) {
    for (const phase of ['starting', 'running', 'awaiting_user', 'paused_takeover']) {
      assert.ok(check(tool, phase));
      assert.equal(check(tool, phase, false, 'b'), null);
    }
    assert.ok(check(tool, 'idle', true));
    assert.ok(check(tool, 'stopped', true));
    assert.equal(check(tool, 'idle'), null);
  }
  assert.ok(check('computer_window', 'running', true, 'b'));
  assert.equal(check('computer_window', 'running'), null);
  assert.equal(check('computer_observe', 'paused_takeover'), null);
});

test('resume requires host success and invalidates pre-takeover element numbers', async () => {
  let fail = true;
  let actions = 0;
  const host = {
    hostComputerResume: async () => {
      if (fail) throw new Error('host unavailable');
    },
    computerErrorText: (e) => e.message,
    hostComputerAct: async () => {
      actions++;
      return { status: 'Focused existing window', observation: obs() };
    },
  };
  const { useComputerSession: store } = load('../store/computer.ts', {
    zustand: nodeRequire('zustand'),
    '@/lib/computer/host': host,
    '@/lib/computer/orb': {},
    '@/lib/computer/overlay': {},
    '@/lib/computer/policy': policy,
    '@/lib/computer/types': types,
    '@/lib/credentials': { NOT_GIVEN: 'The user never gave that text in this chat.', givenByUser: () => true },
    '@/lib/storage': {},
    '@/platform/desktop': {},
    '@/store/asks': {},
    '@/store/settings': { useSettings: { getState: () => ({ computer: { mode: 'ask' } }) } },
  });
  store.setState({ phase: 'paused_takeover', sessionId: 'test', observation: obs({ takeover: true }) });
  await store.getState().resume();
  assert.equal(store.getState().phase, 'paused_takeover');
  await assert.rejects(store.getState().run({ kind: 'open_app', app: 'excel' }), /Resume/);
  fail = false;
  await store.getState().resume();
  assert.equal(store.getState().phase, 'running');
  assert.equal(store.getState().observation, null);
  await assert.rejects(store.getState().run({ kind: 'click', element: 1 }), /Observe/);
  await store.getState().run({ kind: 'open_app', app: 'excel' });
  assert.equal(actions, 1);
});

test('computer_stop disarms only the owning session, without observing or restarting', async () => {
  const calls = [];
  const host = {
    hostComputerStop: async () => calls.push('stop'),
    hostComputerSession: async (armed) => calls.push({ armed }),
  };
  const session = load('../store/computer.ts', {
    zustand: nodeRequire('zustand'),
    '@/lib/computer/host': host,
    '@/lib/computer/orb': { stopOrb: () => calls.push('orb') },
    '@/lib/computer/overlay': { hideOrb() {}, hideOverlay() {} },
    '@/lib/computer/policy': policy,
    '@/lib/computer/types': types,
    '@/lib/credentials': { NOT_GIVEN: 'The user never gave that text in this chat.', givenByUser: () => true },
    '@/lib/storage': {},
    '@/platform/desktop': {},
    '@/store/asks': {},
    '@/store/settings': {},
  });
  const { COMPUTER_TOOLS } = load('tools/computer.ts', {
    '@/lib/computer/host': host,
    '@/lib/attachments': {},
    '@/lib/storage': {},
    // No desktop config: the OS-specific examples fall back to their neutral wording.
    '@/platform/desktop': { desktopConfig: () => null },
    '@/store/computer': session,
  });
  const stop = COMPUTER_TOOLS.find((tool) => tool.name === 'computer_stop');
  const store = session.useComputerSession;
  const run = (conversationId) => stop.run({}, { conversationId });
  await run('a');
  store.setState({ phase: 'running', conversationId: 'a', sessionId: 'test' });
  await assert.rejects(run('b'), /Another session/);
  assert.deepEqual(calls, []);
  assert.match((await run('a')).output, /stopped/);
  assert.equal(store.getState().phase, 'stopped');
  await assert.rejects(store.getState().observe(false), /ended/);
  await run('a');
  assert.deepEqual(calls, ['stop', { armed: false }, 'orb']);
});

test('chat, dictation and live sessions minimize only the main window when requested and the orb is available', async () => {
  const calls = [];
  let failOrb = false;
  const overlay = load('computer/overlay.ts', {
    '@/platform/tauri': {
      hasTauri: () => true,
      invoke: async (cmd) => {
        calls.push(cmd);
        if (failOrb && cmd === 'orb_show') throw new Error('orb unavailable');
      },
    },
  });
  const computer = { mode: 'ask', minimize: false, limitMinutes: 10 };
  const { useComputerSession: store } = load('../store/computer.ts', {
    zustand: nodeRequire('zustand'),
    '@/lib/computer/host': {
      hostComputerSession: async () => ({ since: 0 }),
      hostComputerEvents: () => new Promise(() => {}),
    },
    '@/lib/computer/orb': { startOrb() {}, stopOrb() {} },
    '@/lib/computer/overlay': overlay,
    '@/lib/computer/policy': policy,
    '@/lib/computer/types': types,
    '@/lib/credentials': { NOT_GIVEN: 'The user never gave that text in this chat.', givenByUser: () => true },
    '@/lib/storage': { uid: () => 'session' },
    '@/platform/desktop': { isDesktop: () => true },
    '@/store/asks': {},
    '@/store/settings': { useSettings: { getState: () => ({ computer }) } },
  });
  for (const driver of ['shell', 'voice', 'live']) {
    for (const minimize of [false, true]) {
      computer.minimize = minimize;
      await store.getState().begin('chat', driver);
      assert.equal(overlay.orbShowing(), true);
      await store.getState().end();
      assert.deepEqual(calls.splice(0), minimize
        ? ['orb_show', 'computer_minimize_main', 'orb_hide', 'computer_show_main']
        : ['orb_show', 'orb_hide']);
    }
  }
  failOrb = true;
  await store.getState().begin('chat', 'voice');
  await store.getState().end();
  assert.deepEqual(calls, ['orb_show']);
});
