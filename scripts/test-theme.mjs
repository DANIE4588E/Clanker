import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const { create } = createRequire(import.meta.url)('zustand');

/** lib/theme with a system that is `system`, and which never reports back what the app chose. */
function load(system, theme = 'system') {
  const useSettings = create(() => ({ theme }));
  const phone = { scheme: system, listeners: new Set(), asked: [] };
  const Appearance = {
    getColorScheme: () => phone.scheme,
    setColorScheme: (s) => phone.asked.push(s),
    addChangeListener: (fn) => (phone.listeners.add(fn), { remove: () => phone.listeners.delete(fn) }),
  };
  const hook = {};
  const modules = {
    react: { useSyncExternalStore: (subscribe, read) => (Object.assign(hook, { subscribe, read }), read()) },
    'react-native': { Appearance, Platform: { OS: 'android', select: (o) => o.android ?? o.default } },
    '@/store/settings': { useSettings },
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL('../src/lib/theme.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return { ...exports, useSettings, phone, hook };
}

test('a theme picked in Settings shows at once, whatever the system says', () => {
  const t = load('light');
  assert.equal(t.useTheme().scheme, 'light');
  let changes = 0;
  const stop = t.hook.subscribe(() => changes++);
  t.useSettings.setState({ theme: 'dark' });
  assert.equal(changes, 1);
  assert.equal(t.useTheme().scheme, 'dark');
  assert.equal(t.useTheme(), t.useTheme(), 'the same object until the theme changes');
  // Other settings, and a system change under a chosen theme, redraw nothing.
  t.useSettings.setState({ other: 1 });
  t.phone.listeners.forEach((l) => l());
  assert.equal(changes, 1);
  t.useSettings.setState({ theme: 'system' });
  assert.equal(changes, 2);
  assert.equal(t.useTheme().scheme, 'light');
  stop();
  assert.equal(t.phone.listeners.size, 0);
});

test('on the system theme the app follows the system', () => {
  const t = load('light');
  assert.equal(t.useTheme().scheme, 'light');
  let changes = 0;
  t.hook.subscribe(() => changes++);
  t.phone.scheme = 'dark';
  t.phone.listeners.forEach((l) => l());
  assert.equal(changes, 1);
  assert.equal(t.useTheme().scheme, 'dark');
});

test('the phone is told of the choice', () => {
  const t = load('light');
  t.applyTheme('dark');
  assert.deepEqual(t.phone.asked, ['dark']);
  t.applyTheme('system')();
  assert.deepEqual(t.phone.asked, ['dark', 'unspecified']);
});
