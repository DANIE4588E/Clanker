import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

/** Runs the real hook over a small stand-in for React: state, refs and effects of one component. */
function mount(t, initial) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slots = [];
  const saves = [];
  let saved = initial;
  let at = 0;
  let stale = false;
  let effects = [];
  let onAppState;
  let flushes = 0;
  const slot = (make) => (slots[at++] ??= make());
  const react = {
    useState: (value) => {
      const s = slot(() => ({ value }));
      return [s.value, (next) => { if (!Object.is(s.value, next)) { s.value = next; stale = true; } }];
    },
    useRef: (current) => slot(() => ({ current })),
    useCallback: (fn) => slot(() => ({ fn })).fn,
    useEffect: (fn, deps) => {
      const s = slot(() => ({}));
      if (!s.ran || !deps) effects.push(() => { s.cleanup?.(); s.cleanup = fn(); s.ran = true; });
    },
  };
  const bindings = {
    react,
    'react-native': { AppState: { addEventListener: (_, fn) => { onAppState = fn; return { remove() {} }; } } },
    '@/lib/storage': { flushJsonStorage: () => flushes++ },
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL('../src/lib/useAutosavedText.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function('require', 'module', 'exports', outputText)((name) => bindings[name], module, module.exports);

  let field;
  function render() {
    let tries = 0;
    do {
      assert.ok(++tries < 10, 'renders forever');
      at = 0;
      stale = false;
      effects = [];
      field = module.exports.useAutosavedText(saved, (text) => { saves.push(text); saved = text; });
    } while (stale);
    for (const run of effects) run();
  }
  render();
  const act = (fn) => { fn(); render(); };
  return {
    saves,
    get value() { return field.value; },
    get flushes() { return flushes; },
    focus: () => act(() => field.onFocus()),
    type: (text) => act(() => field.onChangeText(text)),
    blur: () => act(() => field.onBlur()),
    wait: (ms) => act(() => t.mock.timers.tick(ms)),
    synced: (text) => act(() => { saved = text; }),
    leave: () => act(() => onAppState('background')),
    unmount: () => slots.forEach((s) => s.cleanup?.()),
  };
}

test('typing saves once it pauses, keeping the space being typed', (t) => {
  const f = mount(t, '');
  f.focus();
  f.type('Be');
  f.wait(200);
  f.type('Be brief ');
  f.wait(300);
  assert.deepEqual(f.saves, []);
  f.wait(100);
  assert.deepEqual(f.saves, ['Be brief']);
  assert.equal(f.value, 'Be brief ');
});

test('leaving the page, the field or the app saves at once', (t) => {
  for (const way of ['unmount', 'blur', 'leave']) {
    const f = mount(t, 'old');
    f.focus();
    f.type(`by ${way}`);
    f[way]();
    assert.deepEqual(f.saves, [`by ${way}`]);
    assert.equal(f.flushes, way === 'leave' ? 1 : 0);
    t.mock.timers.reset();
  }
});

test('clearing the text saves, and an edit that changes nothing does not', (t) => {
  const f = mount(t, 'old');
  f.focus();
  f.type('old ');
  f.blur();
  assert.deepEqual(f.saves, []);
  f.type('');
  f.blur();
  assert.deepEqual(f.saves, ['']);
});

test('a change from another device shows, but never under the cursor', (t) => {
  const f = mount(t, 'old');
  f.synced('from the phone\n');
  assert.equal(f.value, 'from the phone\n');
  f.focus();
  f.synced('again');
  assert.equal(f.value, 'from the phone\n');
  f.blur();
  assert.equal(f.value, 'again');
  assert.deepEqual(f.saves, []);
});
