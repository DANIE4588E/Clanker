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

/** Loads a TypeScript module from src/lib that imports nothing. */
function load(file) {
  const source = readFileSync(path.join(root, 'src/lib', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    throw new Error(`${file} imports ${name}; it should import nothing`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const { preparePage, resolveBeside } = load('pageCheck/prepare.ts');
const { formatReport } = load('pageCheck/format.ts');
const { pageProbe } = load('pageCheck/probe.ts');

const PROBE = '<script src=".probe.js"></script>';

test('resolves page-relative script URLs to workspace paths', () => {
  assert.equal(resolveBeside('game/index.html', 'js/game.js'), 'game/js/game.js');
  assert.equal(resolveBeside('game/index.html', './js/game.js?v=2'), 'game/js/game.js');
  assert.equal(resolveBeside('game/index.html', '../lib/a%20b.js'), 'lib/a b.js');
  assert.equal(resolveBeside('index.html', '../outside.js'), null);
  assert.equal(resolveBeside('index.html', 'https://cdn.example.com/x.js'), null);
  assert.equal(resolveBeside('index.html', '//cdn.example.com/x.js'), null);
});

test('puts the probe first and writes workspace scripts into the page', () => {
  const html = [
    '<!DOCTYPE html>',
    '<html><head><meta charset="utf-8">',
    '<script src="js/a.js"></script>',
    '</head><body>',
    '<script>',
    '  boom();',
    '</script>',
    '</body></html>',
  ].join('\n');
  const files = { 'game/js/a.js': 'var a = 1;\nvar b = 2;\nvar c = "</script>";' };
  const out = preparePage(html, 'game/index.html', PROBE, (p) => files[p] ?? null);
  assert.deepEqual(out.inlined, ['game/js/a.js']);
  assert.ok(out.html.indexOf(PROBE) < out.html.indexOf('var a = 1'), 'the probe runs before the page');
  assert.ok(out.html.includes('<head>' + PROBE), 'the probe sits at the start of the head');
  assert.ok(out.html.includes('//# sourceURL=game/js/a.js'));
  assert.ok(!out.html.includes('"</script>"'), 'a closing tag inside a script cannot end it early');
  // boom() is on line 6 of the original; in the copy it moved down by the script's extra lines.
  const copyLine = out.html.split('\n').findIndex((l) => l.includes('boom()')) + 1;
  assert.notEqual(copyLine, 6);
  assert.equal(out.originalLine(copyLine), 6);
  assert.equal(out.originalLine(1), 1);
});

test('leaves modules, missing files, remote and commented-out scripts as they are', () => {
  const html =
    '<html><head><script type="module" src="m.js"></script><script src="gone.js"></script>' +
    '<script src="https://cdn.example.com/lib.js"></script><!-- <script src="old.js"></script> --></head></html>';
  const out = preparePage(html, 'index.html', PROBE, (p) => (p === 'gone.js' ? null : 'x()'));
  assert.deepEqual(out.inlined, []);
  assert.equal(out.html, html.replace('<head>', '<head>' + PROBE));
});

test('moves deferred scripts to the end of the body, in order', () => {
  const html = '<html><head><script defer src="b.js"></script><script async src="c.js"></script></head><body><p>hi</p></body></html>';
  const out = preparePage(html, 'index.html', PROBE, (p) => `run("${p}")`);
  const b = out.html.indexOf('run("b.js")');
  const c = out.html.indexOf('run("c.js")');
  assert.ok(out.html.indexOf('<p>hi</p>') < b && b < c && c < out.html.indexOf('</body>'));
});

test('a page without a head gets the probe after its doctype', () => {
  const out = preparePage('<!doctype html><p>x</p>', 'index.html', PROBE, () => null);
  assert.equal(out.html, '<!doctype html>' + PROBE + '<p>x</p>');
});

test('the probe is a self-contained script', () => {
  const code = pageProbe({ id: 'abc', page: 'index.html', temp: '.t.html', dir: 'game/' });
  assert.doesNotThrow(() => new vm.Script(code));
  assert.ok(code.includes('"id":"abc"'));
});

test('the report leads with errors and gives original line numbers', () => {
  const text = formatReport(
    {
      ms: 2300,
      title: 'Game',
      viewport: '400×760',
      metaViewport: true,
      scroll: { width: 400, height: 760 },
      errors: [
        {
          kind: 'uncaught',
          message: "TypeError: Cannot read properties of undefined (reading 'cv')",
          where: 'index.html:40:9',
          stack: 'TypeError: x\n    at render (index.html:40:9)\n    at fire (.clanker-check-1.js:143:7)',
          count: 120,
          at: 900,
        },
      ],
      failed: [{ tag: 'script', url: 'js/missing.js' }],
      logs: [],
      steps: [{ label: 'key Enter', result: 'done' }],
      canvases: [{ name: 'canvas#game', width: 640, height: 400, shown: '400×250 at 0,0', content: '99% transparent: looks blank' }],
      text: 'PRESS ENTER',
      shots: [{ kind: 'page', after: 1 }],
    },
    { path: 'index.html', inlined: [], originalLine: (n) => n - 10, screenshots: 1, screenWidth: 400 }
  );
  assert.match(text, /Errors: 1 distinct, 120 in all/);
  assert.match(text, /at index\.html:30:9 \(120 times/);
  assert.match(text, /at render \(index\.html:30:9\)/);
  assert.doesNotMatch(text, /clanker-check/);
  assert.match(text, /script js\/missing\.js/);
  assert.match(text, /looks blank/);
  assert.ok(text.indexOf('Errors') < text.indexOf('Actions'));
});

test('a page laid out wider than the phone is called out', () => {
  const base = { errors: [], failed: [], logs: [], scroll: { width: 980, height: 1800 }, viewport: '980×1862' };
  const opts = { path: 'index.html', inlined: [], originalLine: (n) => n, screenshots: 0, screenWidth: 400 };
  assert.match(formatReport({ ...base, metaViewport: false }, opts), /no viewport meta tag/);
  assert.match(formatReport({ ...base, metaViewport: true }, opts), /lays out 980 px wide on a 400 px screen/);
  assert.match(formatReport({ ...base, viewport: '400×760', scroll: { width: 400, height: 760 } }, opts), /No errors, and every file loaded/);
});
