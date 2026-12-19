import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const ts = createRequire(path.join(root, 'package.json'))('typescript');
const source = readFileSync(path.join(root, 'src/lib/tools/textEdit.ts'), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const module = { exports: {} };
vm.runInThisContext(`(function(module,exports){${code}\n})`, { filename: 'textEdit.ts' })(module, module.exports);
const { applyEdit, keepLineEndings, lineEnding } = module.exports;

test('an LF old_string matches across lines of a CRLF file, and the new lines get CRLF', () => {
  const text = 'a\r\nb\r\nc\r\n';
  assert.deepEqual(applyEdit(text, 'a\nb', 'x\ny\nz'), { text: 'x\r\ny\r\nz\r\nc\r\n', count: 1 });
  // A one-line match still writes its new lines in the file's endings.
  assert.deepEqual(applyEdit(text, 'b', 'b1\nb2'), { text: 'a\r\nb1\r\nb2\r\nc\r\n', count: 1 });
});

test('LF files, mixed files, misses and duplicates', () => {
  assert.deepEqual(applyEdit('a\nb\n', 'a\nb', 'c\r\nd'), { text: 'c\nd\n', count: 1 });
  // An LF stretch inside a mostly-CRLF file is matched as it is and stays LF.
  assert.deepEqual(applyEdit('a\r\nb\r\nc\nd\r\n', 'c\nd', 'e\nf'), { text: 'a\r\nb\r\ne\nf\r\n', count: 1 });
  assert.deepEqual(applyEdit('a\r\n', 'zz', 'y'), { error: 'missing' });
  assert.deepEqual(applyEdit('x\r\nx\r\n', 'x', 'y'), { error: 'ambiguous', count: 2 });
  assert.deepEqual(applyEdit('x\r\nx\r\n', 'x', 'y\nz', true), { text: 'y\r\nz\r\ny\r\nz\r\n', count: 2 });
});

test('overwriting keeps a CRLF file CRLF; new and LF files are written as given', () => {
  assert.equal(lineEnding('a\r\nb\r\nc\n'), '\r\n');
  assert.equal(lineEnding('one line'), '\n');
  assert.equal(keepLineEndings('a\r\nb\r\n', 'x\ny\n'), 'x\r\ny\r\n');
  assert.equal(keepLineEndings(null, 'x\ny\n'), 'x\ny\n');
  assert.equal(keepLineEndings('a\nb\n', 'x\ny\n'), 'x\ny\n');
  assert.equal(keepLineEndings('a\r\nb\r\n', 'x\r\ny\n'), 'x\r\ny\n');
});

test('mixed line endings count across styles and preserve untouched bytes', () => {
  const input = 'head\r\na\r\nb\nc\r\ntail';
  assert.deepEqual(applyEdit(input, 'a\nb\nc', 'ok'), { text: 'head\r\nok\r\ntail', count: 1 });
  const both = 'a\r\nb | a\nb';
  assert.deepEqual(applyEdit(both, 'a\nb', 'x'), { error: 'ambiguous', count: 2 });
  assert.deepEqual(applyEdit(both, 'a\nb', 'x\ny', true), { text: 'x\r\ny | x\ny', count: 2 });
  assert.deepEqual(applyEdit('a\nb', 'a\r\nb', '$&'), { text: '$&', count: 1 });
  assert.deepEqual(applyEdit('\u2013flag', '-flag', 'oops'), { error: 'missing' });
});
