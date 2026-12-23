import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);

/** The real store, over a page storage that outlives it when passed on (a reload). */
function start(data = new Map()) {
  const source = readFileSync(new URL('../src/store/workbench.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} };
  const bindings = { zustand: require('zustand'), '@/lib/storage': { uid: () => Math.random().toString(36).slice(2) } };
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  new Function('require', 'module', 'exports', 'localStorage', outputText)((name) => bindings[name], module, module.exports, storage);
  const wb = module.exports.useWorkbench.getState;
  return { wb, data, go: (key, carry = false) => wb().show(key, carry, true) };
}

/** Chat a open with a pinned terminal. */
function pinnedInA() {
  const app = start();
  app.go('chat:a');
  const tab = app.wb().openTab({ kind: 'terminal' });
  app.wb().setPinned(tab, true);
  return { ...app, tab };
}

test('with a pinned tab, an open sidebar stays open in other chats and new ones', () => {
  const { wb, go } = pinnedInA();
  for (const key of ['chat:b', 'new', 'project:p', 'chat:a']) {
    go(key);
    assert.equal(wb().open, true, key);
  }
});

test('without a pinned tab each chat keeps its own', () => {
  const { wb, go } = start();
  go('chat:a');
  wb().openTab({ kind: 'terminal' });
  go('chat:b');
  assert.equal(wb().open, false);
  go('chat:a');
  assert.equal(wb().open, true);
});

test('hidden by the user, it stays hidden in chats that had not opened it', () => {
  const { wb, go } = pinnedInA();
  go('chat:b');
  wb().setOpen(false);
  go('chat:c');
  assert.equal(wb().open, false);
});

test('chats passed through are folded again once nothing is pinned, and are not saved', () => {
  const { wb, go, tab, data } = pinnedInA();
  go('chat:b');
  go('chat:c');
  wb().openTab({ kind: 'browser' });
  go('chat:a');
  wb().setPinned(tab, false);
  assert.deepEqual(Object.keys(JSON.parse(data.get('clanker-workbench')).boards).sort(), ['chat:a', 'chat:c']);
  go('chat:b');
  assert.equal(wb().open, false);
  go('chat:c');
  assert.equal(wb().open, true, 'opened something there itself');
});

test('a new chat that gets its id keeps the sidebar as it was, also after unpinning', () => {
  const { wb, go, tab } = pinnedInA();
  go('new');
  go('chat:n', true);
  assert.equal(wb().open, true);
  go('new');
  wb().setPinned(tab, false);
  go('chat:m', true);
  assert.equal(wb().open, true);
});

test('a reload keeps it open for a pinned tab', () => {
  const { go, data } = pinnedInA();
  go('chat:b');
  const again = start(data);
  again.go('chat:b');
  assert.equal(again.wb().open, true);
});

test('a tab pinned in a floating window holds nothing open, nor does a page over the chat', () => {
  const { wb, go, tab } = pinnedInA();
  wb().show('chat:b', false);
  assert.equal(wb().open, false);
  go('chat:a');
  wb().detachTab(tab, { x: 0, y: 0, w: 300, h: 300 });
  go('chat:c');
  // It docks in chats where it wasn't floating, so there the sidebar does stay open.
  assert.equal(wb().open, true);
  wb().detachTab(tab, { x: 0, y: 0, w: 300, h: 300 });
  go('chat:a');
  go('chat:c');
  assert.equal(wb().open, false);
});
