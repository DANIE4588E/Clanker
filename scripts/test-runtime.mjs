import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(file, modules, globals = {}) {
  const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: (name) => modules[name], ...globals });
  return exports;
}

test('the hidden parent gives the flex WebView its full viewport', () => {
  const check = { width: 390, height: 844 };
  const { PageCheckHost } = load('components/PageCheckHost.tsx', {
    react: { useRef: () => ({}), useEffect() {}, useSyncExternalStore: (_, snapshot) => snapshot() },
    'react/jsx-runtime': { jsx: (_, props) => props },
    'react-native': { StyleSheet: { create: (styles) => styles } },
    'react-native-webview': {},
    '@/lib/pageCheck': { activeCheck: () => check },
  });
  const host = PageCheckHost();
  const style = Object.assign({}, ...host.style);
  assert.equal(style.width, check.width);
  assert.equal(style.height, check.height);
  assert.equal(style.opacity, 0);
  assert.equal(host.pointerEvents, 'none');
});

async function start(lang = 'javascript') {
  const timers = new Map();
  const runtime = load('lib/runtime/index.ts', { '../storage': { uid: () => 'run1' } }, {
    setTimeout(fn, ms) { const handle = () => fn(); timers.set(handle, ms); return handle; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const worker = 'job:1';
  const send = (type, key = worker) => runtime.handleRuntimeMessage(JSON.stringify({ type, id: 'run1', worker: key }));
  const dispatched = Promise.withResolvers();
  runtime.attachRuntime(() => dispatched.resolve());
  send('ready');
  const result = runtime.runScript({ lang, worker, code: '', timeoutMs: 2000, workspace: { key: 'chat', walk: () => [] } });
  await dispatched.promise;
  return { timers, send, result };
}

test('the configured deadline includes startup and cannot be extended by a start message', async () => {
  const { timers, send, result } = await start();
  send('started', 'job:2');
  assert.deepEqual([...timers.values()], [2000]);
  const original = timers.keys().next().value;
  send('started');
  assert.deepEqual([...timers.values()], [2000]);

  send('started');
  assert.deepEqual([...timers.keys()], [original]);
  timers.keys().next().value();
  await assert.rejects(result, /Timed out after 2s/);
  assert.equal(timers.size, 0);
});

test('a stalled JS worker fails with a startup diagnostic', async () => {
  const { timers, result } = await start();
  timers.keys().next().value();
  await assert.rejects(result, /after 2s before the JavaScript worker acknowledged/);
});

test('Python keeps its execution timeout without a start message', async () => {
  const { timers, result } = await start('python');
  assert.deepEqual([...timers.values()], [2000]);
  timers.keys().next().value();
  await assert.rejects(result, /Timed out after 2s/);
});

// Exercise both sides of the bridge and the actual worker source in separate VM contexts.
function harness() {
  let id = 0;
  const runtime = load('lib/runtime/index.ts', { '../storage': { uid: () => String(++id) } }, { setTimeout, clearTimeout });
  const { RUNTIME_HTML } = load('lib/runtime/page.ts', {});
  const window = { ReactNativeWebView: { postMessage: runtime.handleRuntimeMessage } };
  const reads = [];
  const decoded = [];
  class Worker {
    constructor(source) {
      const self = { addEventListener: (_, fn) => { this.receive = fn; } };
      vm.runInNewContext(source, {
        self, TextEncoder, TextDecoder, Uint8Array: class extends Uint8Array {
          static fromBase64(data) { decoded.push(data); return new Uint8Array(Buffer.from(data, 'base64')); }
        },
        postMessage: (data) => this.onmessage({ data }),
      });
    }
    postMessage(data) { this.receive({ data: structuredClone(data), stopImmediatePropagation() {} }); }
    terminate() {}
  }
  const page = vm.createContext({
    window, Worker, Blob: class { constructor([source]) { this.source = source; } },
    URL: { createObjectURL: (blob) => blob.source, revokeObjectURL() {} },
  });
  runtime.attachRuntime((js) => vm.runInContext(js, page));
  vm.runInContext(RUNTIME_HTML.slice(RUNTIME_HTML.indexOf('<script>') + 8, RUNTIME_HTML.lastIndexOf('</script>')), page);
  const data = { game: 'one', frame: 'raw' };
  const workspace = {
    key: 'chat',
    normalizePath: (path) => path,
    walk: () => Object.keys(data).map((path) => ({ path, modified: 1, size: data[path].length })),
    fileAt: (path) => ({ base64() { reads.push(path); return btoa(data[path]); } }),
  };
  async function run(code, inputs) {
    const worker = 'job:' + ++id;
    try {
      const result = await runtime.runScript({ lang: 'javascript', worker, workspace, inputs, code, timeoutMs: 1000 });
      assert.equal(result.error, undefined);
      return result.value;
    } finally {
      runtime.releaseWorker(worker);
    }
  }
  return { run, reads, decoded, data, workspace };
}

test('fresh jobs reuse unchanged inputs, decode only opened files and isolate global state', async () => {
  const { run, reads, decoded, data, workspace } = harness();
  assert.equal(await run("globalThis.first = true; return fs.readText('game')"), 'one');
  assert.deepEqual(decoded, [btoa('one')]);
  assert.equal(await run("return globalThis.first || fs.readText('game')"), 'one');
  assert.deepEqual(reads, ['game', 'frame']);
  data.game = 'changed';
  delete data.frame;
  assert.equal(await run("return fs.exists('frame') || fs.readText('game')"), 'changed');
  assert.deepEqual(reads, ['game', 'frame', 'game']);
  workspace.key = 'other';
  data.game = 'another';
  assert.equal(await run("return fs.readText('game')"), 'another');
});

test('explicit inputs avoid unrelated transfers and empty inputs skip the walk', async () => {
  const { run, reads, workspace } = harness();
  assert.equal(await run("return fs.list().join()", ['game']), 'game');
  assert.deepEqual(reads, ['game']);
  workspace.walk = () => assert.fail('should not scan');
  assert.equal(await run('return fs.list().length', []), '0');
});

test('an overlapping job runs independently of the cached input snapshot', async () => {
  const { run, reads } = harness();
  const code = "return fs.readText('game')";
  assert.deepEqual(await Promise.all([run(code), run(code)]), ['one', 'one']);
  assert.equal(reads.length, 4);
  assert.equal(await run(code), 'one');
  assert.equal(reads.length, 4);
});
