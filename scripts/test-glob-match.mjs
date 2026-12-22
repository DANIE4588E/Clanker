// The file tools' glob matcher: character classes, braces that hold whole paths, `**`, and the
// path spellings models actually write. Run with `node --test scripts/test-glob-match.mjs`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const ts = createRequire(path.join(root, 'package.json'))('typescript');
const source = readFileSync(path.join(root, 'src/lib/tools/globMatch.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
vm.runInThisContext(`(function(module,exports){${code}\n})`, { filename: 'globMatch.ts' })(module, module.exports);
const { globToRegex, normalizeGlob } = module.exports;

/** The glob matched whole, as the tools do: list_files gives the path in the folder, search_files the workspace path. */
const hits = (glob, path) => globToRegex(glob).test(path);

test('character classes match a set of letters, as TODO.md\'s [Tt][Oo][Dd][Oo] did not', () => {
  assert.ok(hits('**/[Tt][Oo][Dd][Oo]*.md', 'TODO.md'));
  assert.ok(hits('[Tt][Oo][Dd][Oo]*.md', 'docs/TODO.md')); // no folder in the pattern: name anywhere
  assert.ok(hits('TODO.md', 'todo.MD')); // and it ignores case on its own
  assert.ok(!hits('**/[Tt][Oo][Dd][Oo]*.md', 'notes.md'));
  assert.ok(hits('src/[abc]pp.ts', 'src/app.ts'));
  assert.ok(hits('src/a[bc]p.ts', 'src/abp.ts'));
  assert.ok(!hits('src/[ab]p.ts', 'src/app.ts'), 'the class is one character');
  assert.ok(!hits('src/[ab]*.ts', 'src/a/b.ts'), 'a class does not cross a folder');
  assert.ok(hits('test-[0-9][0-9].py', 'test-42.py'));
  assert.ok(!hits('test-[0-9].py', 'test-x.py'));
});

test('a class with a leading ! or ^ excludes', () => {
  assert.ok(hits('src/[!_]*.ts', 'src/app.ts'));
  assert.ok(!hits('src/[!_]*.ts', 'src/_temp.ts'));
  assert.ok(hits('src/[^_]*.ts', 'src/app.ts'));
  assert.ok(!hits('src/[^a-z]*.ts', 'src/app.ts'));
  assert.ok(hits('[]a]x.ts', ']x.ts'), 'a ] first is a member of the class');
  assert.ok(hits('[]a]x.ts', 'ax.ts'));
  assert.ok(hits('a[]b/x.ts', 'a[]b/x.ts'), 'a class that never closes is plain text');
});

test('braces holding whole paths match, and their ** crosses folders', () => {
  const glob = '{src/lib/**,src/components/**}/*.ts';
  assert.ok(hits(glob, 'src/lib/schedules.ts'));
  assert.ok(hits(glob, 'src/lib/tools/index.ts'));
  assert.ok(hits(glob, 'src/components/desktop/Panel.ts'));
  assert.ok(!hits(glob, 'src/components/desktop/Workbench.tsx'), 'the extension the pattern names');
  assert.ok(!hits(glob, 'src/app/settings/agent.tsx'), 'other folders stay out');
  assert.ok(!hits(glob, 'lib/schedules.ts'));
  // The shape that quietly matched nothing: the folders in the braces, the walk in the middle.
  assert.ok(hits('{src/lib,src/components}/**/*.ts', 'src/lib/tools/index.ts'));
  assert.ok(hits('{src/lib,src/components}/**', 'src/lib/tools/index.ts'));
  // A brace part is a whole glob, so what comes after the group belongs to it.
  assert.ok(hits('{src,tests}/**', 'src/a/b.ts'));
  assert.ok(hits('{src/**,tests}/*.ts', 'src/a/b.ts'));
  assert.ok(hits('{**/lib/**,x}/*.ts', 'deep/lib/a.ts'));
  assert.ok(hits('*.{docx,pdf}', 'notes.docx'));
  assert.ok(hits('*.{docx,pdf}', 'docs/a/notes.PDF'));
  assert.ok(!hits('*.{docx,pdf}', 'notes.md'));
});

test('braces nest, may hold classes and wildcards, and are not split inside a class', () => {
  assert.ok(hits('{a,{b,c}}/x.ts', 'c/x.ts'));
  assert.ok(hits('{a,{b,c}}/x.ts', 'a/x.ts'));
  assert.ok(!hits('{a,{b,c}}/x.ts', 'src/c/x.ts'), 'a brace holding a folder anchors the pattern');
  assert.ok(hits('src/{ab,x?b}.ts', 'src/xab.ts'));
  assert.ok(hits('src/{ab,x?b}.ts', 'src/ab.ts'));
  assert.ok(!hits('src/{ab,x?b}.ts', 'src/axxb.ts'));
  assert.ok(hits('{[ab]*,z}.ts', 'ay.ts'));
  assert.ok(hits('{[a,b],z}.ts', 'a.ts'), 'the class\'s comma is not the brace\'s');
  assert.ok(hits('{a/**,b}/*.ts', 'a/deep/x.ts'));
});

test('** crosses folders and may stand for none; * and ? do not cross', () => {
  assert.ok(hits('src/**', 'src/lib/tools/index.ts'));
  assert.ok(!hits('src/**', 'scripts/test-glob-match.mjs'));
  assert.ok(hits('src/**/index.ts', 'src/index.ts'), '** may be no folder at all');
  assert.ok(hits('src/**/index.ts', 'src/a/b/index.ts'));
  assert.ok(hits('**/index.ts', 'index.ts'));
  assert.ok(hits('**/index.ts', 'src/lib/tools/index.ts'));
  assert.ok(hits('**', 'anything/at/all.ts'));
  assert.ok(hits('src/*.ts', 'src/a.ts'));
  assert.ok(!hits('src/*.ts', 'src/a/b.ts'));
  assert.ok(hits('src/?.ts', 'src/a.ts'));
  assert.ok(!hits('src/?.ts', 'src/ab.ts'));
  assert.ok(hits('src/**.json', 'src/a/b/pkg.json'), 'a ** loose in a name is any text');
});

test('a pattern with a folder is anchored; one without matches the name anywhere', () => {
  assert.ok(hits('src/a.ts', 'src/a.ts'));
  assert.ok(!hits('src/a.ts', 'app/src/a.ts'));
  assert.ok(hits('a.ts', 'app/src/a.ts'));
  assert.ok(!hits('a.ts', 'app/src/a.tsx'));
  assert.ok(hits('{src/a.ts,notes.md}', 'notes.md'), 'a brace with one folder anchors the whole pattern');
  assert.ok(!hits('{src/a.ts,notes.md}', 'docs/notes.md'));
});

test('paths are read as paths: backslashes, ./, workspace/, doubled and trailing separators', () => {
  assert.equal(normalizeGlob('  ./workspace\\src\\lib\\**\\*.ts  '), 'src/lib/**/*.ts');
  assert.equal(normalizeGlob('/src//a.ts/'), 'src/a.ts');
  assert.ok(hits('src\\lib\\*.ts', 'src/lib/a.ts'));
  assert.ok(hits('./src/a.ts', 'src/a.ts'));
  assert.ok(hits('workspace/src/a.ts', 'src/a.ts'));
  assert.ok(hits('src//*.ts', 'src/a.ts'));
});

test('a comma-separated list is each of its globs', () => {
  const list = 'src/lib/live/*.ts, src/store/live.ts,*.md';
  for (const path of ['src/lib/live/driver.ts', 'src/store/live.ts', 'docs/notes.md']) assert.ok(hits(list, path), path);
  for (const path of ['src/lib/driver.ts', 'app/src/store/live.ts', 'live.tsx']) assert.ok(!hits(list, path), path);
  assert.ok(hits('src/**/*.{ts,tsx},*.md', 'src/app/a.tsx'), 'a comma in braces stays with its glob');
  assert.ok(!hits('src/[a,b].ts', 'b].ts'), 'and so does one in a class');
  assert.ok(hits('a,b.txt', 'docs/a,b.txt'), 'a name holding the comma still matches');
  assert.ok(hits('*.ts,', 'a.ts'));
  assert.ok(!hits('*.ts,', 'a.md'), 'an empty part matches nothing');
});

test('no pattern throws: malformed classes and braces are the text they look like', () => {
  for (const glob of [
    '', '.', '[', '[]', '[]]', '[!]', '[^]', '[z-a]', '[a-', 'a[b-c', '{', '}', '{}', '{a', '{a,b', 'a}b',
    '{a{b,c}', 'x**y', '***', '**/**/x', '{,}', 'a{b,c', 'a\\*b', '[[]]', '{*.ts}', '+?.ts', 'a.b(c)', '^x$',
  ]) {
    assert.doesNotThrow(() => globToRegex(glob), glob);
  }
  assert.ok(hits('{a,b', 'src/{a,b'));
  assert.ok(hits('a[b-c', 'a[b-c'));
  assert.ok(hits('[z-a]y', 'zy'), 'a reversed range is its own letters, not a range');
  assert.ok(hits('[z-a]y', '-y'));
  assert.ok(!hits('[z-a]y', 'by'));
  assert.ok(hits('{*.ts}', 'a/src/note.ts'), 'a brace with one part is still a group');
});

test('the paths the file tools answer with are the ones matched', () => {
  // list_files matches the path under the folder it was given, search_files the whole workspace path.
  assert.ok(hits('*.md', 'CHANGELOG.md'));
  assert.ok(hits('**/*.{ts,tsx}', 'components/desktop/Workbench.tsx'));
  assert.ok(hits('{src/lib/**,src/components/**}/*.ts', 'src/lib/devices/tools.ts'));
});
