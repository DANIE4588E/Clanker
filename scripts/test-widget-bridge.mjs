// Widgets' clanker.send and clanker.copy: the page's bridge posts them, and the app honours them
// after the user's tap or click (on the desktop, the iframe's user activation) or says why not.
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

/** Loads a TypeScript module from src with no imports. */
function load(file) {
  const source = readFileSync(path.join(root, 'src', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const widget = load('lib/widget.ts');
const actions = load('lib/widgetActions.ts');
const { frameActivated } = load('platform/web/activation.ts');

/** Runs the widget page's bridge in a bare page and returns its clanker API and what it posted. */
function bootBridge() {
  const posted = [];
  const listeners = {};
  const document = {
    addEventListener: (type, fn) => ((listeners[type] ??= []).push(fn)),
    getElementById: () => null,
  };
  const page = {
    __clankerBoot: { dark: true, state: { ticked: [1] } },
    ReactNativeWebView: { postMessage: (data) => posted.push(JSON.parse(data)) },
    addEventListener: () => {},
    document,
    Element: function Element() {},
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
  };
  page.window = page;
  vm.runInNewContext(widget.BRIDGE, page);
  return { clanker: page.clanker, posted, listeners };
}

test('the bridge posts clanker.send and clanker.copy to the app', () => {
  const { clanker, posted } = bootBridge();
  assert.equal(typeof clanker.send, 'function');
  assert.equal(clanker.state.ticked[0], 1);
  clanker.send('test');
  clanker.copy('test');
  clanker.send(undefined);
  clanker.copy(42);
  assert.deepEqual(posted, [
    { type: 'send', text: 'test' },
    { type: 'copy', text: 'test' },
    { type: 'send', text: '' },
    { type: 'copy', text: '42' },
  ]);
});

test('the page is built with the bridge', () => {
  const html = widget.widgetPage('<button onclick="clanker.send(\'test\')">send</button>', { dark: false, state: null });
  assert.ok(html.includes('window.clanker=api'));
  assert.ok(html.includes("clanker.send('test')"));
});

test("a link the desktop's WebView already took isn't opened again by the bridge", () => {
  const { posted, listeners } = bootBridge();
  const [click] = listeners.click;
  const a = { href: 'https://example.com/', getAttribute: () => 'https://example.com/' };
  const event = (defaultPrevented) => ({ defaultPrevented, target: { closest: () => a }, preventDefault() {} });
  click(event(true));
  assert.deepEqual(posted, []);
  click(event(false));
  assert.deepEqual(posted, [{ type: 'open', url: 'https://example.com/' }]);
});

const send = (over = {}) =>
  actions.checkWidgetSend({ text: 'test', conversationId: 'c1', userActed: true, now: 10_000, lastSentAt: 0, ...over });

test('a send from a tap goes out as the user’s message', () => {
  assert.deepEqual(send(), { ok: true, text: 'test' });
  assert.deepEqual(send({ text: '  marked answers \n' }), { ok: true, text: 'marked answers' });
});

test('a refused send says why instead of failing silently', () => {
  for (const [over, pattern] of [
    [{ userActed: false }, /tap or click/],
    [{ conversationId: undefined }, /isn’t in a chat/],
    [{ text: '   ' }, /no text/],
    [{ text: '/goal clear' }, /slash commands/],
    [{ text: 'x'.repeat(actions.WIDGET_MAX_SEND + 1) }, /too long \(16,001 characters; the limit is 16,000\)/],
  ]) {
    const v = send(over);
    assert.equal(v.ok, false, JSON.stringify(over).slice(0, 60));
    assert.match(v.error, pattern);
  }
});

test('a double tap sends once, quietly', () => {
  assert.deepEqual(send({ lastSentAt: 10_000 - actions.WIDGET_SEND_GAP_MS + 1 }), { ok: false, error: null });
  assert.equal(send({ lastSentAt: 10_000 - actions.WIDGET_SEND_GAP_MS }).ok, true);
});

test('a copy from a tap copies; otherwise it says why', () => {
  assert.deepEqual(actions.checkWidgetCopy({ text: 'test', userActed: true }), { ok: true, text: 'test' });
  assert.match(actions.checkWidgetCopy({ text: 'test', userActed: false }).error, /tap or click/);
  assert.match(actions.checkWidgetCopy({ text: '', userActed: true }).error, /no text/);
  assert.match(actions.checkWidgetCopy({ text: 'x'.repeat(actions.WIDGET_MAX_COPY + 1), userActed: true }).error, /too long/);
});

test("the desktop's activation flag counts, and the phone falls back to its own touch record", () => {
  const never = () => false;
  const always = () => true;
  assert.equal(actions.widgetUserActed(true, never), true);
  assert.equal(actions.widgetUserActed(false, never), false);
  assert.equal(actions.widgetUserActed(false, always), true);
  assert.equal(actions.widgetUserActed(undefined, always), true);
  assert.equal(actions.widgetUserActed(undefined, never), false);
  assert.equal(actions.widgetUserActed('yes', never), false);
});

test('an iframe counts as just used when it has focus and the page has user activation', () => {
  const frame = {};
  const other = {};
  const active = { userActivation: { isActive: true } };
  const stale = { userActivation: { isActive: false } };
  assert.equal(frameActivated(frame, { activeElement: frame }, active), true);
  assert.equal(frameActivated(frame, { activeElement: frame }, stale), false);
  // A click somewhere else in the app activates the page too, but doesn't count for this frame.
  assert.equal(frameActivated(frame, { activeElement: other }, active), false);
  assert.equal(frameActivated(null, { activeElement: null }, active), false);
  // Old WebKit without navigator.userActivation: focus alone.
  assert.equal(frameActivated(frame, { activeElement: frame }, {}), true);
});

test('end to end: a click in the desktop frame lets send and copy through', () => {
  const { clanker, posted } = bootBridge();
  clanker.send('test');
  clanker.copy('test');
  const frame = {};
  const userActed = actions.widgetUserActed(frameActivated(frame, { activeElement: frame }, { userActivation: { isActive: true } }), () => false);
  assert.deepEqual(send({ text: posted[0].text, userActed }), { ok: true, text: 'test' });
  assert.deepEqual(actions.checkWidgetCopy({ text: posted[1].text, userActed }), { ok: true, text: 'test' });
});
