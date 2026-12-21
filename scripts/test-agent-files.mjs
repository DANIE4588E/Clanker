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

function load(file, stubs) {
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

const { importsOf, resolveImport, collectAgentFiles, agentFilesSection } = load('agentFiles.ts', {
  'expo-file-system': { Directory: class {}, File: class {} },
});

/** A reader over an in-memory folder. */
const folder = (files) => (p) => (p in files ? files[p] : null);

test('importsOf finds @paths in prose only', () => {
  const text = [
    'See @AGENTS.md and @docs/style.md.',
    'Mail me at someone@example.com, or ask @dani.',
    '`@not/this.md` in a code span',
    '```',
    '@not/fenced.md',
    '```',
    '<!-- @not/commented.md -->',
    '- @~/home.md @/abs.md @C:/win.md (@./rel/x.md)',
  ].join('\n');
  assert.deepEqual(importsOf(text), ['AGENTS.md', 'docs/style.md', 'dani', './rel/x.md']);
});

test('resolveImport stays inside the folder', () => {
  assert.equal(resolveImport('CLAUDE.md', 'AGENTS.md'), 'AGENTS.md');
  assert.equal(resolveImport('.claude/CLAUDE.md', '../AGENTS.md'), 'AGENTS.md');
  assert.equal(resolveImport('docs/a.md', './b.md'), 'docs/b.md');
  assert.equal(resolveImport('CLAUDE.md', '../outside.md'), null);
});

test('CLAUDE.md that imports AGENTS.md reads it once, in order', () => {
  const files = collectAgentFiles(
    folder({
      'AGENTS.md': '\uFEFFUse bun.\r\nSee @docs/rules.md',
      'CLAUDE.md': '@AGENTS.md',
      'docs/rules.md': 'No semicolons. Back to @../AGENTS.md',
      '.claude/CLAUDE.md': '   ',
    })
  );
  assert.deepEqual(
    files.map((f) => [f.path, f.text]),
    [
      ['AGENTS.md', 'Use bun.\nSee @docs/rules.md'],
      ['docs/rules.md', 'No semicolons. Back to @../AGENTS.md'],
      ['CLAUDE.md', '@AGENTS.md'],
    ]
  );
});

test('no files, no section; imports stop at five hops; text is capped', () => {
  assert.deepEqual(collectAgentFiles(folder({})), []);
  assert.equal(agentFilesSection([]), '');

  const chain = { 'AGENTS.md': '@1.md' };
  for (let i = 1; i <= 8; i++) chain[`${i}.md`] = `@${i + 1}.md`;
  assert.deepEqual(
    collectAgentFiles(folder(chain)).map((f) => f.path),
    ['AGENTS.md', '1.md', '2.md', '3.md', '4.md', '5.md']
  );

  const big = collectAgentFiles(folder({ 'AGENTS.md': 'a'.repeat(30_000), 'CLAUDE.md': 'b'.repeat(30_000), 'CLAUDE.local.md': 'c' }));
  assert.deepEqual(big.map((f) => [f.path, f.text.length, !!f.truncated]), [
    ['AGENTS.md', 30_000, false],
    ['CLAUDE.md', 10_000, true],
  ]);
  const section = agentFilesSection(big);
  assert.match(section, /\(AGENTS\.md, CLAUDE\.md\)/);
  assert.match(section, /<agent-file path="CLAUDE\.md">\nb+\n\[… cut here: the rest is too long to include; read CLAUDE\.md for it\]\n<\/agent-file>/);
});

test('desktop context estimates traverse imports asynchronously, preserving order and cancellation', async () => {
  class File { constructor(root, ...parts) { this.uri = parts.join('/'); } get exists() { throw Error('sync stat'); } }
  const fs = { File, Directory: class {} };
  const agentFiles = load('agentFiles.ts', { 'expo-file-system': fs });
  const docs = { 'AGENTS.md': 'Start @rules.md', 'rules.md': '@AGENTS.md', 'CLAUDE.md': '@rules.md' };
  const reads = [];
  const localFetch = async (url, init) => {
    if (init.body) {
      const { path } = JSON.parse(init.body);
      return { json: async () => ({ exists: path in docs, size: 15 }) };
    }
    const path = decodeURIComponent(url.split('=')[1]);
    reads.push(path);
    return { text: async () => docs[path] };
  };
  const { estimateInstructions } = load('instructionEstimate.ts', {
    'expo-file-system': fs, './agentFiles': agentFiles, '@/platform/desktop': { localFetch },
  });
  const ctrl = new AbortController();
  const pending = estimateInstructions('fixture', ctrl.signal);
  assert.equal(reads.length, 0);
  assert.equal(await pending, agentFilesSection(collectAgentFiles(folder(docs))));
  assert.deepEqual(reads, ['AGENTS.md', 'rules.md', 'CLAUDE.md']);
  const cancelled = estimateInstructions('fixture', ctrl.signal);
  ctrl.abort();
  assert.equal(await cancelled, '');
  assert.equal(reads.length, 3);
});

test('project suggestions leave cold histories unloaded and respect project boundaries', () => {
  const { recentSuggestionContext } = load('suggestions.ts', {
    react: {}, 'react-native': { Platform: { OS: 'web' } },
    '@/store/chats': { unloadedSummary: c => c.summary, messageCount: c => c.summary.n },
    '@/store/projects': {}, '@/store/settings': {}, '@/store/suggestions': {}, '@/store/ui': {},
    '@/store/backends': {}, './providers': {}, './storage': {}, '@/platform/link': { engineAsync: () => {} },
  });
  const cold = (id, projectId) => ({ id, title: id, projectId, summary: { n: 8, p: 'preview' }, get messages() { throw Error('hydrated'); } });
  const chats = { a: cold('a', 'p'), b: cold('b', 'other') };
  assert.deepEqual(JSON.parse(recentSuggestionContext(chats, {}, null, 'p', true)), [{ title: 'a', messages: [{ role: 'user', text: 'preview' }] }]);
  assert.equal(recentSuggestionContext(chats, {}, null, 'p', false), '');
});
