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

test('never types passwords or card numbers', () => {
  assert.equal(policy.evaluate({ kind: 'type', text: 'hunter2' }, obs({ focused: { role: 'Edit', name: 'Password', isPassword: true } }), { mode: 'auto' }).verdict, 'block');
  const card = policy.evaluate({ kind: 'type', text: '4111 1111 1111 1111' }, obs(), { mode: 'auto' });
  assert.equal(card.verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'click', element: 3 }, obs(), { mode: 'auto' }).verdict, 'block');
  assert.equal(policy.evaluate({ kind: 'type', text: 'Order 66 ships today' }, obs(), { mode: 'auto' }).verdict, 'allow');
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
