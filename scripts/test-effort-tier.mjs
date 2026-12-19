// The charge-up look (violet fill, stars, glow, page backdrop) follows a level's tier. The
// ceiling of what a model offers is that model's max, so these tests pin which levels light up
// for the scales real providers report. The same ceiling decides how hard the model is then asked
// to think for real, which is why isTopEffort is pinned here too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(path.join(root, 'package.json'));
const ts = require('typescript');

const source = readFileSync(path.join(root, 'src/lib/effortTheme.ts'), 'utf8');
const providerSource = readFileSync(path.join(root, 'src/lib/providers/effort.ts'), 'utf8');

/** Runs a source file with its type-only imports erased, so its pure functions can be called directly. */
function exportsOf(name, text) {
  const code = ts.transpileModule(text, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: name })(require, module, module.exports);
  return module.exports;
}

const { effortTier } = exportsOf('src/lib/effortTheme.ts', source);
const { isTopEffort } = exportsOf('src/lib/providers/effort.ts', providerSource);

test('the top level charges fully even when it is not called max', () => {
  const levels = ['low', 'medium', 'high'];
  assert.deepEqual(levels.map((l) => effortTier(levels, l)), [0, 0, 3]);
  assert.deepEqual(['low', 'high'].map((l) => effortTier(['low', 'high'], l)), [0, 3]);
});

test('levels below the ceiling keep the shared look for their name', () => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  assert.deepEqual(levels.map((l) => effortTier(levels, l)), [0, 0, 1, 2, 3]);
});

test('a thinking toggle never charges up', () => {
  assert.deepEqual(['off', 'on'].map((l) => effortTier(['off', 'on'], l)), [0, 0]);
  assert.deepEqual(['none', 'low', 'medium', 'high'].map((l) => effortTier(['none', 'low', 'medium', 'high'], l)), [0, 0, 0, 3]);
});

test('levels the app has no name for are placed by their position', () => {
  const levels = ['low', 'medium', 'high', 'turbo', 'ludicrous'];
  assert.deepEqual(['turbo', 'ludicrous'].map((l) => effortTier(levels, l)), [2, 3]);
  assert.deepEqual(['low', 'medium'].map((l) => effortTier(levels, l)), [0, 0]);
  assert.equal(effortTier(['low', 'medium', 'high'], 'not-a-level'), 0);
});

test('the ceiling that lights up is the ceiling that goes over the wire', () => {
  assert.equal(isTopEffort(['low', 'medium', 'high'], 'high'), true);
  assert.equal(isTopEffort(['low', 'medium', 'high'], 'medium'), false);
  assert.equal(isTopEffort(['none', 'low', 'medium'], 'medium'), true);
  // A toggle is an amount of nothing, and a one-level range says nothing about a ceiling.
  assert.equal(isTopEffort(['off', 'on'], 'on'), false);
  assert.equal(isTopEffort(['high'], 'high'), false);
  assert.equal(isTopEffort(undefined, 'high'), false);
  assert.equal(isTopEffort(['low', 'high'], undefined), false);
  for (const levels of [['low', 'medium', 'high'], ['low', 'high'], ['none', 'low', 'medium']]) {
    for (const level of levels) assert.equal(isTopEffort(levels, level), effortTier(levels, level) === 3, `${levels} ${level}`);
  }
});
