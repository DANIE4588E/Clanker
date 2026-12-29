import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync } from 'node:fs';

function load(source, imports) {
  const exports = {};
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }});
  new Function('exports', 'require', outputText)(exports, (key) => imports[key]);
  return exports;
}
const library = load(readFileSync(new URL('../src/lib/chatIndex.ts', import.meta.url), 'utf8'), {});
const source = readFileSync(new URL('../src/components/TurnFiles.tsx', import.meta.url), 'utf8');
function harness(src, exists = () => true) {
  const stats = new Set(), actions = {}, state = [];
  let cursor, previews;
  const jsx = (type, props) => {
    if (type === 'preview') previews++;
    if (props.onPress) actions[props.accessibilityLabel ?? props.children?.children] = props.onPress;
    return props;
  };
  const ws = { fileAt: (path) => ({ get exists() { stats.add(path); return exists(path); }, size: 1 }) };
  const { TurnFiles } = load(src, {
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { memo: f => f, useState: initial => { const i = cursor++; return [state[i] ?? initial, value => state[i] = value]; } },
    'react-native': { StyleSheet: { create: s => s } },
    '@/lib/library': library, '@/lib/theme': { useTheme: () => ({ colors: {} }) },
    '@/lib/useWorkspace': { useWorkspace: () => ws }, '@/lib/workspace': { formatSize: String },
    '@/lib/useReplyHost': { useReplyHost: () => null, useHostFiles: () => () => undefined },
    './WebPreview': { WebPreview: 'preview' }, './FileIcon': {},
  });
  return (props) => {
    cursor = previews = 0;
    stats.clear();
    TurnFiles(props);
    return { stats: stats.size, previews, actions };
  };
}

test('file cards bound stat work, navigate and release a manually opened preview', () => {
  const render = harness(source, path => !path.startsWith('missing'));
  const props = { files: [...Array.from({ length: 3500 }, (_, i) => `${i < 4 ? 'missing' : 'f'}${i}`), 'index.html'], autoPreview: false };
  const first = render(props);
  assert.equal(first.stats, 5);
  assert.equal(first.previews, 0);
  first.actions.Next();
  const next = render(props);
  assert.equal(next.stats, 5);
  assert.ok(next.actions['Open f4']);
  next.actions['Preview index.html']();
  assert.equal(render(props).previews, 1);
  next.actions['Close preview']();
  next.actions.Previous();
  assert.equal(render(props).previews, 0);
});

test('small latest reply can autoplay unless already embedded', () => {
  const render = harness(source);
  const props = { files: ['index.html'], autoPreview: true };
  assert.equal(render(props).previews, 1);
  assert.equal(render({ ...props, text: '![](index.html)' }).previews, 0);
});
