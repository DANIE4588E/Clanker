/**
 * Bench for the periodic persistence flush of the chats store (lib/storage + store/chats),
 * as it runs on a desktop with a large chat history. Simulates the app's cadence: a streamed
 * token batch every frame or so, a flush every WRITE_MS (here: driven by hand).
 *
 * Run: node scripts/bench-storage.mjs [chats] [bigChatMessages] [ticks]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { onePage } from './one-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

function fileSystem(base, timings) {
  const resolve = (parts) => path.join(...parts.map((p) => (typeof p === 'string' ? p : p.uri)));
  class File {
    constructor(...parts) {
      this.uri = resolve(parts);
    }
    get name() {
      return path.basename(this.uri);
    }
    get exists() {
      return fs.existsSync(this.uri) && fs.statSync(this.uri).isFile();
    }
    write() {
      throw new Error('File.write() is asynchronous; storage must use writeSync()');
    }
    writeSync(text) {
      const t = performance.now();
      fs.writeFileSync(this.uri, text);
      timings.push({ kind: 'write', path: path.relative(base, this.uri).replaceAll('\\', '/'), bytes: text.length, ms: performance.now() - t });
    }
    textSync() {
      const t = performance.now();
      const s = fs.readFileSync(this.uri, 'utf8');
      timings.push({ kind: 'read', path: path.relative(base, this.uri).replaceAll('\\', '/'), bytes: s.length, ms: performance.now() - t });
      return s;
    }
    rename(name) {
      const to = path.join(path.dirname(this.uri), name);
      fs.renameSync(this.uri, to);
      this.uri = to;
    }
    delete() {
      fs.rmSync(this.uri);
    }
  }
  class Directory {
    constructor(...parts) {
      this.uri = resolve(parts);
    }
    get name() {
      return path.basename(this.uri);
    }
    get exists() {
      return fs.existsSync(this.uri) && fs.statSync(this.uri).isDirectory();
    }
    create() {
      fs.mkdirSync(this.uri, { recursive: true });
    }
    list() {
      return fs.readdirSync(this.uri, { withFileTypes: true }).map((e) =>
        e.isDirectory() ? new Directory(this.uri, e.name) : new File(this.uri, e.name)
      );
    }
    delete() {
      fs.rmSync(this.uri, { recursive: true });
    }
  }
  return { module: { File, Directory, Paths: { document: base } } };
}

function launch(base, timings) {
  const files = fileSystem(base, timings);
  const cache = new Map();
  const stubs = {
    ...onePage,
    'expo-file-system': files.module,
    'expo-secure-store': {},
    'expo-sharing': {},
    'react-native': { AppState: { addEventListener: () => {} }, Platform: { OS: 'android' } },
    '@/lib/attachments': { deleteAttachment() {}, attachmentUri: (name) => path.join(base, 'attachments', name) },
    '@/lib/workspace': { chatWorkspace: () => ({ remove() {} }) },
    '@/lib/remote/cache': { removeRemoteCache() {} },
    '@/store/library': { useLibrary: {} },
    '@/store/backends': {},
    '@/store/settings': {},
  };
  const real = ['@/lib/storage', '@/lib/chatIndex', '@/store/chats', '@/store/ui', '@/lib/presence', '@/lib/library', '@/lib/activity'];
  const load = (spec) => {
    if (cache.has(spec)) return cache.get(spec);
    const file = path.join(root, spec.replace(/^@\//, 'src/') + '.ts');
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const module = { exports: {} };
    cache.set(spec, module.exports);
    const require = (name) => {
      if (name.startsWith('./')) name = path.posix.join(path.posix.dirname(spec), name);
      if (name in stubs) return stubs[name];
      if (real.includes(name)) return load(name);
      if (name.startsWith('@/') || name.startsWith('.')) throw new Error(`${spec} imports ${name}, which the bench doesn't stub`);
      return nodeRequire(name);
    };
    vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
    cache.set(spec, module.exports);
    return module.exports;
  };
  load('@/lib/storage');
  load('@/store/chats');
  const storage = load('@/lib/storage');
  const chats = load('@/store/chats');
  return {
    storage,
    chats,
    state: () => chats.useChats.getState(),
    flush: () => storage.flushJsonStorage(),
  };
}

// ---- build a desktop-like history ---------------------------------------------------------------

const NCHATS = Number(process.argv[2] ?? 300);
const BIG = Number(process.argv[3] ?? 3000);
const TICKS = Number(process.argv[4] ?? 40);
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-bench-'));
const buildTimings = [];
let app = launch(base, buildTimings);

const text = (n) => 'x'.repeat(n);
const t0 = performance.now();
const big = app.state().create('endpoint', 'model');
for (let i = 0; i < BIG; i++) {
  if (i % 2 === 0) {
    app.state().addMessage(big, {
      role: 'user',
      status: 'done',
      content: i % 20 === 0 ? [{ type: 'file', name: `notes-${i}.txt`, mimeType: 'text/plain', text: text(2000) }, { type: 'text', text: text(120) }] : [{ type: 'text', text: text(120) }],
    });
  } else if (i % 7 === 1) {
    app.state().addMessage(big, {
      role: 'assistant',
      status: 'done',
      model: 'model',
      content: [{ type: 'tool', id: `t${i}`, name: 'read_file', input: { path: text(30) }, status: 'done', output: text(800), files: [`out-${i}.md`] }],
      steps: [{ tokens: 200, ms: 4000, input: 9000, cached: 8000 }],
    });
  } else {
    app.state().addMessage(big, {
      role: 'assistant',
      status: 'done',
      model: 'model',
      content: [{ type: 'text', text: text(400) }],
      steps: [{ tokens: 300, ms: 6000, input: 9500, cached: 9000 }],
    });
  }
}
for (let c = 0; c < NCHATS; c++) {
  const id = app.state().create('endpoint', 'model');
  for (let i = 0; i < 6; i++) {
    app.state().addMessage(id, {
      role: i % 2 ? 'assistant' : 'user',
      status: 'done',
      model: 'model',
      content: [{ type: 'text', text: text(300) }],
      steps: i % 2 ? [{ tokens: 100, ms: 2000, input: 1000, cached: 800 }] : undefined,
    });
  }
}
const tBuild = performance.now() - t0;
const tFlush0 = performance.now();
app.flush();
const tBuildFlush = performance.now() - tFlush0;
const metaBytes = fs.statSync(path.join(base, 'data', 'chats.meta.json')).size;
const bigFileBytes = fs.statSync(path.join(base, 'data', 'chats', `${encodeURIComponent(big)}.json`)).size;

// ---- relaunch the way the app does, read the big chat, and stream into it ------------------------

const timings = [];
app = launch(base, timings);
const conversations = app.state().conversations;
const bigChat = conversations[big];
const tLoad = performance.now();
void bigChat.messages.length; // reads its file, as opening the chat would
const loadMs = performance.now() - tLoad;

const reply = app.state().addMessage(big, { role: 'assistant', status: 'streaming', content: [] });
const stats = [];
const json = { calls: 0, bytes: 0, max: 0 };
const realStringify = JSON.stringify;
JSON.stringify = function (v, ...a) {
  const r = realStringify.call(JSON, v, ...a);
  if (typeof r === 'string') {
    json.calls++;
    json.bytes += r.length;
    if (r.length > json.max) json.max = r.length;
  }
  return r;
};
for (let tick = 0; tick < TICKS; tick++) {
  // A burst of store updates between flushes, as streamed tokens do (~25/s over 2.5s).
  for (let i = 0; i < 60; i++) app.state().appendStream(big, reply, { text: 'token token token ' });
  const t = performance.now();
  app.flush();
  stats.push(performance.now() - t);
}
JSON.stringify = realStringify;

const summarize = (arr) => {
  const sorted = [...arr].sort((a, b) => a - b);
  return { mean: sorted.reduce((a, b) => a + b, 0) / sorted.length, p50: sorted[sorted.length >> 1], max: sorted[sorted.length - 1] };
};

// What each steady-state flush did, by file.
const perFlush = [];
let bucket = [];
for (const e of timings.slice(1)) bucket.push(e); // drop launch reads? keep all after load below
const flushWrites = bucket.filter((e) => e.kind === 'write');
const byFile = new Map();
for (const w of flushWrites) {
  const f = byFile.get(w.path) ?? { n: 0, bytes: 0, ms: 0 };
  f.n++;
  f.bytes += w.bytes;
  f.ms += w.ms;
  byFile.set(w.path, f);
}

console.log(`chats=${NCHATS}  bigChat messages=${BIG}  ticks=${TICKS}`);
console.log(`build ${tBuild.toFixed(0)}ms; first flush ${tBuildFlush.toFixed(0)}ms`);
console.log(`meta file ${(metaBytes / 1024).toFixed(0)} KiB; big chat file ${(bigFileBytes / 1024).toFixed(0)} KiB`);
console.log(`open the big chat: ${loadMs.toFixed(1)}ms`);
const s = summarize(stats);
console.log(`steady flush (ms): mean ${s.mean.toFixed(1)}  p50 ${s.p50.toFixed(1)}  max ${s.max.toFixed(1)}`);
for (const [f, v] of [...byFile.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 6)) {
  console.log(`  ${f}: ${v.n} writes, ${(v.bytes / 1024).toFixed(0)} KiB total, ${v.ms.toFixed(1)} ms in fs`);
}
const fsMs = flushWrites.reduce((a, w) => a + w.ms, 0);
console.log(`fs time ${fsMs.toFixed(0)}ms; JSON.stringify during streaming flushes: ${json.calls} calls, ${(json.bytes / 1e6).toFixed(1)} MB serialized, largest single call ${(json.max / 1024).toFixed(0)} KiB (rest of flush time = summarizing, comparing, assembling)`);
// First few flush times individually (the first flush writes the whole big chat).
console.log(`first flushes (ms): ${stats.slice(0, 5).map((x) => x.toFixed(1)).join(', ')}`);

fs.rmSync(base, { recursive: true, force: true });
