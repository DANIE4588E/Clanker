/**
 * The page inside the hidden runtime WebView. Python (Pyodide) and JavaScript run in Web Workers
 * so a runaway script can be killed by terminating the worker; the app keeps one per language and
 * workspace (plus one per background job), so scripts from different chats never share a global
 * scope. Each worker keeps a copy of its workspace: the app sends files that changed since the
 * last run (with reset set when its copy can't be trusted, so it is wiped first), and the worker
 * reports back the files the script created, changed or deleted.
 */

export const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';

// Import names whose PyPI distribution is called something else.
const PY_ALIASES: Record<string, string> = {
  docx: 'python-docx',
  pptx: 'python-pptx',
  fitz: 'pymupdf',
  fpdf: 'fpdf2',
  bs4: 'beautifulsoup4',
  yaml: 'pyyaml',
  PIL: 'pillow',
  cv2: 'opencv-python',
  sklearn: 'scikit-learn',
  odf: 'odfpy',
  pdfminer: 'pdfminer.six',
  dateutil: 'python-dateutil',
  Crypto: 'pycryptodome',
  magic: 'python-magic',
};

const SHARED = String.raw`
// Files come as base64, or on the desktop as bytes.
function b64ToBytes(b64) {
  if (typeof b64 !== 'string') return b64;
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fmt(v) {
  if (typeof v === 'string') return v;
  if (v instanceof Error) return v.stack || String(v);
  try { return JSON.stringify(v, null, 2) ?? String(v); } catch { return String(v); }
}
// Takes the run messages before any script can: the listener is added before user code ever
// runs, it stops listeners added later (addEventListener or onmessage) from seeing the message,
// and onmessage can't be reassigned. So a script can't spy on or alter later runs' files.
function listen(handle) {
  self.addEventListener('message', (e) => {
    e.stopImmediatePropagation();
    handle(e);
  });
  Object.defineProperty(self, 'onmessage', { value: null, writable: false, configurable: false });
}
`;

const PYTHON_WORKER = String.raw`
${SHARED}
const INDEX = ${JSON.stringify(PYODIDE_URL)};
const ALIASES = ${JSON.stringify(PY_ALIASES)};
let py, ready, loadError;
try {
  importScripts(INDEX + 'pyodide.js');
} catch (x) {
  loadError = x;
}

async function init() {
  if (loadError) {
    throw new Error('Could not download the Python runtime from ' + INDEX + ' (the first run needs an internet connection; it is cached after that): ' + (loadError.message || loadError));
  }
  py = await loadPyodide({ indexURL: INDEX });
  // ssl ships unvendored, but urllib.request needs it and many packages import that at load time.
  await py.loadPackage(['micropip', 'ssl'], { messageCallback: () => {} });
  py.FS.mkdirTree('/workspace');
  py.globals.set('_aliases', py.toPy(ALIASES));
  await py.runPythonAsync(${'`'}
import os, sys, importlib.util, micropip
from pyodide.code import find_imports
sys.dont_write_bytecode = True
os.chdir('/workspace')
os.environ['HOME'] = '/workspace'
os.environ['MPLBACKEND'] = 'Agg'

import ast

def _local(path):
    p = os.path.normpath(os.path.join('/workspace', path))
    return p if p.startswith('/workspace/') and os.path.isfile(p) else None

# The script plus the workspace .py files it names (exec(open('x.py').read()), runpy) or imports,
# followed transitively, so their imports get installed too. No backslashes here: this code sits
# inside a JS template literal.
def _sources(code):
    out, todo, seen = [], [code], set()
    while todo and len(out) < 40:
        src = todo.pop()
        out.append(src)
        names = []
        try:
            for node in ast.walk(ast.parse(src)):
                if isinstance(node, ast.Constant) and isinstance(node.value, str) and node.value.endswith('.py'):
                    names.append(node.value)
        except Exception:
            pass
        try:
            names += [m.replace('.', '/') + '.py' for m in find_imports(src)]
        except Exception:
            pass
        for n in names:
            p = _local(n)
            if p and p not in seen:
                seen.add(p)
                try:
                    with open(p, encoding='utf-8', errors='replace') as f:
                        todo.append(f.read())
                except Exception:
                    pass
    return out

async def _install(code, extra):
    names = list(extra)
    mods = []
    for src in _sources(code):
        try:
            mods += find_imports(src)
        except Exception:
            pass
    for mod in dict.fromkeys(mods):
        top = mod.split('.')[0]
        if _local(top + '.py') or os.path.isdir(os.path.join('/workspace', top)):
            continue
        if importlib.util.find_spec(top) is None:
            names.append(_aliases.get(top, top))
    failed = []
    for name in dict.fromkeys(names):
        try:
            await micropip.install(name)
        except Exception as e:
            failed.append(f"{name}: {e}")
    return failed
${'`'});
}

function walk(dir, prefix, out) {
  for (const name of py.FS.readdir(dir)) {
    if (name === '.' || name === '..') continue;
    const full = dir + '/' + name;
    const rel = prefix ? prefix + '/' + name : name;
    const st = py.FS.stat(full);
    if (py.FS.isDir(st.mode)) walk(full, rel, out);
    else out[rel] = +st.mtime + ':' + st.size;
  }
  return out;
}

function wipe(dir) {
  for (const name of py.FS.readdir(dir)) {
    if (name === '.' || name === '..') continue;
    const full = dir + '/' + name;
    if (py.FS.isDir(py.FS.stat(full).mode)) {
      wipe(full);
      py.FS.rmdir(full);
    } else py.FS.unlink(full);
  }
}

function applyFiles(files, deleted, reset) {
  if (reset) {
    py.runPython('import os; os.chdir("/")');
    wipe('/workspace');
  }
  for (const rel of deleted) {
    try { py.FS.unlink('/workspace/' + rel); } catch {}
  }
  for (const rel in files) {
    const full = '/workspace/' + rel;
    py.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')));
    py.FS.writeFile(full, b64ToBytes(files[rel]));
  }
}

listen(async (e) => {
  const m = e.data;
  const out = [];
  const err = [];
  let value, error, before;
  try {
    ready ??= init().catch((x) => {
      ready = undefined;
      throw x;
    });
    await ready;
    applyFiles(m.files, m.deleted, m.reset);
    before = walk('/workspace', '', {});
    // Installer progress isn't the script's output; only failures are worth reporting.
    py.setStdout({ batched: () => {} });
    py.setStderr({ batched: () => {} });
    py.runPython('import os; os.chdir("/workspace")');
    await py.loadPackagesFromImports(m.code, { messageCallback: () => {}, errorCallback: (s) => err.push(s) });
    const failed = (await py.globals.get('_install')(m.code, py.toPy(m.packages || []))).toJs();
    for (const f of failed) err.push('[could not install ' + f + ']');
    py.setStdout({ batched: (s) => out.push(s) });
    py.setStderr({ batched: (s) => err.push(s) });
    const globals = py.globals.get('dict')();
    globals.set('__name__', '__main__');
    const result = await py.runPythonAsync(m.code, { globals });
    if (result !== undefined) {
      value = String(result);
      if (result && typeof result.destroy === 'function') result.destroy();
    }
    globals.destroy();
  } catch (x) {
    // Drop Pyodide's own frames so the traceback starts at the script.
    error = (x && x.message ? String(x.message) : String(x))
      .replace(/  File "\/lib\/python[^"]*\/_pyodide\/[^\n]*\n(    [^\n]*\n)*/g, '')
      .replace(/"<exec>"/g, '"<script>"')
      // Pyodide suggests micropip / loadPackage calls the model can't make from here.
      .replace(/You can install it by calling:[\s\S]*?for more details\.?/g, (hint) => {
        const name = (hint.match(/micropip\.install\("([^"]+)"\)/) || [])[1];
        return name ? 'Pass packages: ["' + name + '"] to run_python to install it.' : 'Pass it in packages to run_python to install it.';
      });
  }
  const files = {};
  const deleted = [];
  if (before) {
    try {
      const after = walk('/workspace', '', {});
      for (const rel in after) {
        if (after[rel] !== before[rel]) files[rel] = bytesToB64(py.FS.readFile('/workspace/' + rel));
      }
      for (const rel in before) if (!(rel in after)) deleted.push(rel);
    } catch (x) {
      err.push('[could not collect changed files: ' + x + ']');
    }
  }
  // A failed download can't be retried inside this worker, so ask for a fresh one.
  postMessage({ type: 'result', id: m.id, stdout: out.join('\n'), stderr: err.join('\n'), value, error, files, deleted, fatal: !!loadError });
});
`;

const JS_WORKER = String.raw`
${SHARED}
const store = new Map();
let dirty = new Set();
let removed = new Set();
const enc = new TextEncoder();
const dec = new TextDecoder();
const norm = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\/?workspace(\/|$)/, '').split('/').filter((s) => s && s !== '.').join('/');
function toBytes(data) {
  if (typeof data === 'string') return enc.encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError('fs.write expects a string, Uint8Array or ArrayBuffer (for a Blob, await blob.arrayBuffer() first)');
}
const fs = {
  list(dir = '') {
    const d = norm(dir);
    return [...store.keys()].filter((k) => !d || k === d || k.startsWith(d + '/')).sort();
  },
  exists: (p) => store.has(norm(p)),
  readBytes(p) {
    const k = norm(p);
    if (!store.has(k)) throw new Error('No such file: ' + k);
    const value = store.get(k);
    if (ArrayBuffer.isView(value)) return value;
    // Decode only files the script opens. Blobs are immutable across worker boundaries.
    const bytes = typeof value === 'string' ? b64ToBytes(value)
      : value.type ? new Uint8Array(new FileReaderSync().readAsArrayBuffer(value))
      : b64ToBytes(new FileReaderSync().readAsText(value));
    store.set(k, bytes);
    return bytes;
  },
  readText: (p) => dec.decode(fs.readBytes(p)),
  readJSON: (p) => JSON.parse(fs.readText(p)),
  write(p, data) {
    const k = norm(p);
    if (!k) throw new Error('fs.write needs a file path');
    store.set(k, toBytes(data));
    dirty.add(k);
    removed.delete(k);
  },
  async writeCanvas(path, canvas) {
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    fs.write(path, await blob.arrayBuffer());
  },
  writeText: (p, s) => fs.write(p, String(s)),
  writeBytes: (p, b) => fs.write(p, b),
  writeJSON: (p, v) => fs.write(p, JSON.stringify(v, null, 2)),
  remove(p) {
    for (const k of fs.list(p)) {
      store.delete(k);
      dirty.delete(k);
      removed.add(k);
    }
  },
};
const AsyncFunction = (async () => {}).constructor;

listen(async (e) => {
  const m = e.data;
  if (m.reset) store.clear();
  for (const rel of m.deleted) store.delete(rel);
  for (const rel in m.files) store.set(rel, m.files[rel]);
  postMessage({ type: 'started', id: m.id });
  dirty = new Set();
  removed = new Set();
  const out = [];
  const line = (prefix) => (...a) => out.push(prefix + a.map(fmt).join(' '));
  const con = { log: line(''), info: line(''), debug: line(''), warn: line('[warn] '), error: line('[error] '), table: line('') };
  // The parameter alone misses code the script builds with new Function or eval, which sees the
  // global console, so the global one is swapped too. A worker runs one script at a time.
  const realConsole = self.console;
  self.console = realConsole ? Object.assign(Object.create(realConsole), con) : con;
  let value, error;
  try {
    const fn = new AsyncFunction('fs', 'console', 'print', m.code);
    const result = await fn(fs, con, con.log);
    if (result !== undefined) value = fmt(result);
  } catch (x) {
    error = x && x.stack ? String(x.stack) : String(x);
  } finally {
    self.console = realConsole;
  }
  const files = {};
  for (const k of dirty) files[k] = bytesToB64(store.get(k));
  postMessage({ type: 'result', id: m.id, stdout: out.join('\n'), stderr: '', value, error, files, deleted: [...removed] });
});
`;

export const RUNTIME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"></head><body><script>
(function () {
  const send = (m) => window.ReactNativeWebView.postMessage(JSON.stringify(m));
  const SOURCES = { python: ${JSON.stringify(PYTHON_WORKER)}, javascript: ${JSON.stringify(JS_WORKER)} };
  // Keyed by name: one worker per language and workspace for ordinary runs, plus one per background job.
  const workers = {};
  let snapshot = Object.create(null);
  function worker(key, lang) {
    if (workers[key]) return workers[key];
    const url = URL.createObjectURL(new Blob([SOURCES[lang]], { type: 'text/javascript' }));
    const w = new Worker(url, lang === 'javascript' ? { type: 'module' } : undefined);
    URL.revokeObjectURL(url);
    // Only start and result messages pass, stamped with the worker they really came from: what a worker posts is up
    // to the script inside it, which mustn't pose as another worker or as the page.
    w.onmessage = (e) => {
      const d = e.data;
      if (d && typeof d === 'object' && (d.type === 'started' || d.type === 'result')) send(Object.assign({}, d, { worker: key }));
    };
    w.onerror = (e) => {
      e.preventDefault && e.preventDefault();
      send({ type: 'crash', worker: key, error: e.message || 'The ' + lang + ' worker crashed' });
      w.terminate();
      delete workers[key];
    };
    return (workers[key] = w);
  }
  window.__clanker = {
    run(m) {
      const target = worker(m.worker, m.lang);
      if (m.snapshot) {
        if (m.reset) snapshot = Object.create(null);
        for (const path of m.deleted) delete snapshot[path];
        for (const [path, data] of Object.entries(m.files)) {
          // The type tells bytes from base64.
          const type = typeof data === 'string' ? '' : 'application/octet-stream';
          snapshot[path] = data.length > 65536 ? new Blob([data], { type }) : data;
        }
        m.files = snapshot;
        m.reset = true;
      }
      // Bytes move to the worker rather than being copied, unless they're the snapshot's to keep.
      const moved = m.snapshot ? [] : Object.values(m.files).filter((data) => typeof data !== 'string').map((data) => data.buffer);
      target.postMessage(m, moved);
    },
    kill(key) { if (workers[key]) { workers[key].terminate(); delete workers[key]; } },
  };
  send({ type: 'ready' });
})();
</script></body></html>`;
