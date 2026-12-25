import { Buffer } from 'node:buffer';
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
  const result = runtime.runScript({ lang, worker, code: '', timeoutMs: 2000, workspace: { key: 'chat', walkAsync: async () => [] } });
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
function harness(direct) {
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
  runtime.attachRuntime((js) => vm.runInContext(js, page), direct && ((payload) => window.__clanker.run(payload)));
  vm.runInContext(RUNTIME_HTML.slice(RUNTIME_HTML.indexOf('<script>') + 8, RUNTIME_HTML.lastIndexOf('</script>')), page);
  const data = { game: 'one', frame: 'raw' };
  const workspace = {
    key: 'chat',
    normalizePath: (path) => path,
    walkAsync: async () => Object.keys(data).map((path) => ({ path, modified: 1, size: data[path].length })),
    fileAt: (path) => ({
      base64() { reads.push(path); return btoa(data[path]); },
      bytes() { reads.push(path); return new Uint8Array(Buffer.from(data[path])); },
    }),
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
  return { run, reads, decoded, data, workspace, runtime };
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

test('on the desktop files reach a script as bytes, never as base64 or code', async () => {
  const { run, reads, decoded, data } = harness(true);
  assert.equal(await run("return fs.readText('game')"), 'one');
  assert.equal(await run("fs.writeText('made', 'x'.length + ''); return fs.readText('frame')", ['frame']), 'raw');
  // The snapshot's own copies weren't handed away with the first run.
  assert.equal(await run("return fs.readText('game')"), 'one');
  data.game = 'changed';
  assert.equal(await run("return fs.readText('game')"), 'changed');
  assert.deepEqual(reads, ['game', 'frame', 'frame', 'game']);
  assert.deepEqual(decoded, []);
});

test('explicit inputs avoid unrelated transfers and empty inputs skip the walk', async () => {
  const { run, reads, workspace } = harness();
  assert.equal(await run("return fs.list().join()", ['game']), 'game');
  assert.deepEqual(reads, ['game']);
  workspace.walkAsync = () => assert.fail('should not scan');
  assert.equal(await run('return fs.list().length', []), '0');
});

test('a file deleted between the listing and the read is left out, unless the script asked for it', async () => {
  const { run, workspace, data } = harness();
  const list = Object.keys(data).map((path) => ({ path, modified: 1, size: 3 }));
  workspace.walkAsync = () => [{ path: 'gone', modified: 1, size: 3 }, ...list];
  workspace.fileAt = (path) => ({
    exists: path !== 'gone',
    base64() {
      if (path === 'gone' || path === 'locked') throw new Error('os error 3');
      return btoa(data[path]);
    },
  });
  assert.equal(await run('return fs.list().sort().join()'), 'frame,game');
  await assert.rejects(run('return 1', ['gone']), /os error 3/);
  workspace.walkAsync = () => [{ path: 'locked', modified: 1, size: 3 }];
  await assert.rejects(run('return 1'), /os error 3/, 'a file that is there but unreadable still fails');
});

test('an overlapping job runs independently of the cached input snapshot', async () => {
  const { run, reads } = harness();
  const code = "return fs.readText('game')";
  assert.deepEqual(await Promise.all([run(code), run(code)]), ['one', 'one']);
  assert.equal(reads.length, 4);
  assert.equal(await run(code), 'one');
  assert.equal(reads.length, 4);
});

test('shell changes, moves and stale job reports cannot grant edit permission', () => {
  const file = { exists: true, modificationTime: 1, size: 42 };
  const ws = { normalizePath: p => p, fileAt: () => file };
  const state = {
    conversations: { a: { observed: {} }, b: { observed: {} } },
    observe(id, entries) { Object.assign(this.conversations[id].observed, entries); },
  };
  const policy = load('lib/tools/observe.ts', {
    '@/store/chats': { useChats: { getState: () => state } },
    '../projects': { workspaceFor: () => ws },
  });
  const path = 'package.json';
  for (const tool of ['run_shell', 'move_path', 'job_output']) {
    policy.observeWrites('a', tool, [path]);
    assert.throws(() => policy.requireObserved('a', path, 'edit'), /haven't read/);
  }
  policy.markObserved('a', [path]);
  policy.requireObserved('a', path, 'edit');
  file.modificationTime++;
  policy.observeWrites('b', 'edit_file', [path]);
  policy.requireObserved('b', path, 'edit');
  policy.observeWrites('a', 'job_output', [path]);
  assert.throws(() => policy.requireObserved('a', path, 'edit'), /changed since/);
});

test('snapshot diagnostics distinguish skipped inputs from genuinely missing paths', () => {
  const source = readFileSync(new URL('../src/lib/tools/index.ts', import.meta.url), 'utf8');
  const report = source.slice(source.indexOf('function scriptReport('), source.indexOf('const BACKGROUND_PARAM'));
  const run = vm.runInNewContext(ts.transpile(report) + '\nscriptReport', { clip: text => text.slice(0, 500), formatSize: size => size + ' B' });
  const ws = { normalizePath: p => p, fileAt: p => ({ exists: p === 'builds/app.apk' }) };
  const input = { written: [], deleted: [], skipped: [], stdout: 'x'.repeat(1000) };
  const missing = p => `FileNotFoundError: [Errno 2] No such file or directory: '${p}'`;
  assert.match(run({ ...input, error: missing('builds/app.apk') }, ws), /exists in the workspace/);
  assert.doesNotMatch(run({ ...input, error: missing('typo') }, ws), /exists in the workspace/);
  assert.match(run({ ...input, written: ['scripts/.probe'] }, { external: true }), /delete_path/);
  assert.match(run({ ...input, skipped: [{ path: 'large.bin', size: 9, limit: 'total' }] }, ws), /Snapshot skipped 1.*large.bin/);

  // A skipped file the script opened is named with the reason, ahead of the traceback.
  const rooted = { ...ws, normalizePath: p => p.replace('/workspace/', '') };
  const opened = (limit, error) => run({ ...input, skipped: [{ path: 'data/large.bin', size: 9, limit }], error }, rooted);
  assert.match(opened('total', missing('/workspace/data/large.bin')), /^\[Snapshot skipped data\/large\.bin, .*9 B and did not fit in the 60 MiB.*input_files.*run_shell/);
  assert.match(opened('file', missing('data/large.bin')), /^\[Snapshot skipped data\/large\.bin, .*25 MiB per-file limit.*run_shell/);
  assert.match(opened('total', 'Error: No such file: data/large.bin\n    at Object.readBytes'), /^\[Snapshot skipped data\/large\.bin, /);
  assert.match(run({ ...input, error: missing('builds/app.apk') }, ws, ['other.py']), /not in input_files/);
});

test('search accepts leading (?i) with or without ignore_case and keeps literal groups intact', () => {
  const src = readFileSync(new URL('../src/lib/tools/index.ts', import.meta.url), 'utf8');
  const code = src.slice(src.indexOf('function searchRegex('), src.indexOf('const searchFiles:'));
  const regex = vm.runInNewContext(ts.transpile(code) + '\nsearchRegex');
  for (const flag of [false, true]) assert.ok(regex('(?i)^todo$', flag).test('ToDo'));
  assert.ok(!regex('todo', false).test('ToDo'));
  assert.ok(regex('\\(\\?i\\)', false).test('(?i)'));
  assert.throws(() => regex('(?i)[', false), /Invalid regular expression/);
});

test('script deletion is propagated and failed deletions report errors and invalidate cached inputs', async () => {
  const { runtime, workspace, data, reads } = harness();
  const execute = code => runtime.runScript({ lang: 'javascript', workspace, code, timeoutMs: 1000 });
  workspace.fileAt = path => ({
    exists: path in data,
    base64() { reads.push(path); return btoa(data[path]); },
    delete() { if (path === 'frame') throw new Error('locked'); delete data[path]; },
  });
  const removed = await execute("fs.remove('game')");
  assert.equal(removed.deleted.join(), 'game');
  assert.ok(!('game' in data));
  const failed = await execute("fs.remove('frame')");
  assert.match(failed.error, /Could not delete frame: .*locked/);
  assert.equal(failed.deleted.length, 0);
  assert.equal((await execute("return fs.readText('frame')")).value, 'raw');
  assert.equal(reads.filter(path => path === 'frame').length, 2);
});

const MB = 1024 * 1024;

/** Runs Python scripts over a workspace of `sizes` (path to bytes) and says what each was sent. */
function pythonRuns(sizes) {
  let id = 0;
  const reads = [];
  const runtime = load('lib/runtime/index.ts', { '../storage': { uid: () => String(++id) } }, { setTimeout, clearTimeout });
  const workspace = {
    key: 'chat',
    normalizePath: (path) => path.replace(/^\.\//, ''),
    walkAsync: async () => Object.entries(sizes).map(([path, size]) => ({ path, modified: 1, size })),
    fileAt: (path) => ({ exists: path in sizes, bytes() { reads.push(path); return new Uint8Array(0); } }),
  };
  let sent;
  runtime.attachRuntime(() => {}, (payload) => {
    sent = payload;
    runtime.handleRuntimeMessage(JSON.stringify({ type: 'result', id: payload.id, worker: payload.worker, stdout: '', stderr: '', files: {}, deleted: [] }));
  });
  runtime.handleRuntimeMessage(JSON.stringify({ type: 'ready' }));
  const run = async (code, inputs) => {
    const result = await runtime.runScript({ lang: 'python', workspace, code, inputs, timeoutMs: 1000 });
    return { files: Object.keys(sent.files), deleted: [...sent.deleted], skipped: Array.from(result.skipped, (f) => f.path + ':' + f.limit) };
  };
  return { run, reads, sizes };
}

test('a workspace over the limit still sends what the script names, then sources, then the smallest', async () => {
  const sizes = {
    'weights/a.bin': 24 * MB, 'weights/b.bin': 23 * MB, 'weights/c.bin': 22 * MB, 'huge.bin': 26 * MB,
    'data/named.csv': 20 * MB, 'photo.png': 1000, 'src/util.py': 2000, 'prototype/Daniel/server.py': 3000,
  };
  const { run } = pythonRuns(sizes);
  const { files, skipped } = await run("open('prototype/Daniel/server.py'); open('./data/named.csv')");
  assert.deepEqual(files, ['prototype/Daniel/server.py', 'data/named.csv', 'src/util.py', 'photo.png', 'weights/c.bin']);
  assert.deepEqual(skipped, ['huge.bin:file', 'weights/b.bin:total', 'weights/a.bin:total']);
});

test('a script names a file by its whole path, however it writes it', async () => {
  const first = async (code) => (await pythonRuns({ 'x/a.bin': 24 * MB, 'b.bin': 23 * MB, 'c.bin': 22 * MB }).run(code)).files[0];
  for (const code of ["open('x/a.bin')", "open('/workspace/x/a.bin')", 'open(f"{root}/x/a.bin")', "open('x\\\\a.bin')", "open(r'x\\a.bin')"]) {
    assert.equal(await first(code), 'x/a.bin', code);
  }
  for (const code of ["open('y/x/a.bin')", "open('x/a.bin.bak')", "open('../x/a.bin')", "open('max/a.bin')"]) {
    assert.equal(await first(code), 'c.bin', code);
  }
});

test('Python input_files send only those paths, and the rest comes back when it is left out', async () => {
  const { run, reads } = pythonRuns({ 'a.py': 10, 'b.py': 10, 'c.py': 10 });
  assert.deepEqual((await run('')).files, ['a.py', 'b.py', 'c.py']);
  // The warm worker already has b.py, and loses the others.
  assert.deepEqual(await run('', ['./b.py']), { files: [], deleted: ['a.py', 'c.py'], skipped: [] });
  assert.deepEqual((await run('')).files, ['a.py', 'c.py']);
  reads.length = 0;
  const fresh = pythonRuns({ 'a.py': 10, 'b.py': 10 });
  assert.deepEqual((await fresh.run('', ['b.py'])).files, ['b.py']);
  assert.deepEqual(fresh.reads, ['b.py']);
});

test('Python input_files: [] sends nothing', async () => {
  const { run, reads } = pythonRuns({ 'a.py': 10, 'huge.bin': 26 * MB });
  assert.deepEqual(await run("open('a.py')", []), { files: [], deleted: [], skipped: [] });
  assert.deepEqual(reads, []);
});

test('input_files past a size limit stop the run with an error that says which', async () => {
  const { run, reads } = pythonRuns({ 'a.py': 10, 'huge.bin': 26 * MB, 'x.bin': 24 * MB, 'y.bin': 24 * MB, 'z.bin': 24 * MB });
  await assert.rejects(run('', ['a.py', 'huge.bin']), /over the 25 MiB per-file limit: huge\.bin \(26\.0 MiB\).*run_shell/);
  await assert.rejects(run('', ['x.bin', 'y.bin', 'z.bin']), /add up to 72\.0 MiB, over the 60 MiB limit/);
  assert.deepEqual(reads, []);
  assert.deepEqual((await run('', ['a.py'])).files, ['a.py'], 'the next run is fine');
});
