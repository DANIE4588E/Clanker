// Several devices in one process, for the tests of pairing and syncing: each has its own copy of the
// app's real modules, its own disk and keychain, and a clock that can be off. They reach each other
// over a network that can be cut, through the checks modules/clanker-host makes on a phone.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

const compiled = new Map();
function compile(file) {
  if (!compiled.has(file)) {
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    compiled.set(file, new vm.Script(`(function(require,module,exports,Date,console){${code}\n})`, { filename: file }));
  }
  return compiled.get(file);
}

/** Stands for a package nothing here should need: it can be imported, and quietly does nothing. */
const inert = () => {
  const fn = function () {};
  return new Proxy(fn, {
    get: (_, key) => (key === '__esModule' ? true : key === 'then' || typeof key === 'symbol' ? undefined : inert()),
    apply: () => undefined,
    construct: () => ({}),
  });
};

const REAL = /^(zustand|react$|@noble|fflate|uqr)/;

// ---- A disk ------------------------------------------------------------------------------------

function disk(now) {
  const files = new Map();
  const dirs = new Set(['doc:', 'cache:']);
  const join = (parts) => {
    const [first, ...rest] = parts.map((p) => (typeof p === 'string' ? p : p.uri));
    return [first.replace(/\/+$/, ''), ...rest].join('/');
  };
  const parentOf = (uri) => uri.slice(0, uri.lastIndexOf('/'));
  const asBytes = (content, encoding) =>
    typeof content === 'string' ? new Uint8Array(Buffer.from(content, encoding === 'base64' ? 'base64' : 'utf8')) : new Uint8Array(content);
  class File {
    constructor(...parts) { this.uri = join(parts); }
    get name() { return this.uri.slice(this.uri.lastIndexOf('/') + 1); }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.bytes.length ?? 0; }
    get modificationTime() { return files.get(this.uri)?.at ?? null; }
    get parentDirectory() { return new Directory(parentOf(this.uri)); }
    read() {
      const f = files.get(this.uri);
      if (!f) throw new Error(`No such file: ${this.uri}`);
      return f.bytes;
    }
    textSync() { return Buffer.from(this.read()).toString('utf8'); }
    async text() { return this.textSync(); }
    bytesSync() { return new Uint8Array(this.read()); }
    async bytes() { return this.bytesSync(); }
    create() { this.writeSync(''); }
    writeSync(content, { encoding, append } = {}) {
      if (!dirs.has(parentOf(this.uri))) throw new Error(`No such folder: ${parentOf(this.uri)}`);
      const bytes = asBytes(content, encoding);
      files.set(this.uri, { bytes: append && this.exists ? new Uint8Array([...this.read(), ...bytes]) : bytes, at: now() });
    }
    async write(content, options) { this.writeSync(content, options); }
    delete() {
      if (!files.delete(this.uri)) throw new Error(`No such file: ${this.uri}`);
    }
    rename(name) { this.moveSync(new File(this.parentDirectory, name)); }
    copySync(to) { to.writeSync(this.read()); }
    moveSync(to) {
      this.copySync(to);
      this.delete();
      this.uri = to.uri;
    }
    open() {
      const self = this;
      return {
        offset: 0,
        async readBytes(n) {
          const piece = self.bytesSync().slice(this.offset, this.offset + n);
          this.offset += piece.length;
          return piece;
        },
        close() {},
      };
    }
  }
  class Directory {
    constructor(...parts) { this.uri = join(parts); }
    get name() { return this.uri.slice(this.uri.lastIndexOf('/') + 1); }
    get exists() { return dirs.has(this.uri); }
    create() {
      for (let uri = this.uri; uri.includes('/'); uri = parentOf(uri)) dirs.add(uri);
    }
    delete() {
      for (const all of [files, dirs]) for (const uri of [...all.keys()]) if (uri === this.uri || uri.startsWith(`${this.uri}/`)) all.delete(uri);
    }
    rename(name) {
      const target = join([parentOf(this.uri), name]);
      for (const all of [files, dirs]) for (const uri of [...all.keys()]) if (uri === this.uri || uri.startsWith(`${this.uri}/`)) {
        const next = target + uri.slice(this.uri.length);
        if (all === dirs) dirs.add(next); else files.set(next, files.get(uri));
        all.delete(uri);
      }
      this.uri = target;
    }
    list() {
      const direct = (uri) => uri.startsWith(`${this.uri}/`) && !uri.slice(this.uri.length + 1).includes('/');
      return [...[...dirs].filter(direct).map((u) => new Directory(u)), ...[...files.keys()].filter(direct).map((u) => new File(u))];
    }
  }
  return { files, module: { File, Directory, Paths: { document: new Directory('doc:'), cache: new Directory('cache:') } } };
}

// ---- What native code does ---------------------------------------------------------------------

class SealedData {
  constructor(bytes) { this.bytes = bytes; }
  static fromCombined = (base64) => new SealedData(Buffer.from(base64, 'base64'));
  combined = async () => Buffer.from(this.bytes).toString('base64');
}
const expoCrypto = {
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  AESEncryptionKey: { import: async (bytes) => bytes },
  AESSealedData: SealedData,
  async aesEncryptAsync(data, key, { additionalData }) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv).setAAD(additionalData);
    return new SealedData(Buffer.concat([iv, c.update(data), c.final(), c.getAuthTag()]));
  },
  async aesDecryptAsync({ bytes }, key, { additionalData }) {
    const d = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12)).setAAD(additionalData).setAuthTag(bytes.subarray(-16));
    return new Uint8Array(Buffer.concat([d.update(bytes.subarray(12, -16)), d.final()]));
  },
  digest: async (_, data) => crypto.createHash('sha256').update(data).digest(),
  digestStringAsync: async (_, text) => crypto.createHash('sha256').update(text).digest('hex'),
  getRandomBytes: (n) => new Uint8Array(crypto.randomBytes(n)),
  getRandomValues: (a) => crypto.webcrypto.getRandomValues(a),
  randomUUID: () => crypto.randomUUID(),
};

const hmac = (key, ...parts) => `v1=${crypto.createHmac('sha256', key).update(parts.join('\n')).digest('hex')}`;
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// ---- Devices -----------------------------------------------------------------------------------

const network = new Map();
let count = 0;

/** A phone with the app. `slow` is how many milliseconds its clock runs behind. `urls` is where it says it is. */
export function makeDevice(name, { slow = 0, disk: kept, secrets = new Map(), native: more = {} } = {}) {
  const ip = `10.0.0.${++count}`;
  const url = `http://${ip}:8791`;
  class Clock extends Date {
    constructor(...args) { args.length ? super(...args) : super(Date.now() - slow); }
    static now = () => Date.now() - slow;
  }
  const storage = kept ?? disk(Clock.now);
  const host = { on: false, peers: [], listener: null, waiting: new Map(), options: null, seen: new Set() };
  const device = { name, url, number: count, online: true, reachable: true, urls: [url], requests: [], storage, secrets, host };

  const ClankerHost = {
    start: async (options) => ((host.options = options), (host.on = true), 8791),
    stop: async () => void (host.on = false),
    setPeers: (peers) => void (host.peers = peers),
    reply: (id, status, body) => (host.waiting.get(id)?.({ status, body }), host.waiting.delete(id)),
    urls: () => device.urls,
    // Stands for iroh: each device has a key, and an address on this one leads to each key it knows.
    found: () => Object.fromEntries(host.peers.filter((p) => host.node && network.get(`node:${p.node}`)).map((p) => [p.deviceId, [`http://127.0.0.1:${40000 + network.get(`node:${p.node}`).number}`]])),
    canAnywhere: () => true,
    setAnywhere: async (on) => {
      host.node = on ? `key-${ip}` : null;
      if (on) network.set(host.node && `node:${host.node}`, device);
      else network.delete(`node:key-${ip}`);
      return host.node;
    },
    routes: () => ({}),
    setForeground: async () => {},
    addListener: (_, fn) => ((host.listener = fn), { remove() {} }),
  };

  /** What modules/clanker-host does with a request. */
  device.receive = async ({ method, path: at, headers, body, address }) => {
    const refuse = (status, code, error) => ({ status, headers: { 'x-clanker-error': code, 'x-clanker-auth': 'v1', 'x-clanker-time': String(Clock.now()) }, body: JSON.stringify({ error }) });
    const ask = (m, peerId) =>
      new Promise((resolve) => {
        const id = crypto.randomUUID();
        host.waiting.set(id, resolve);
        host.listener({ id, method: m, peerId, body, address });
      });
    if (at === '/v1/pair') return { headers: {}, ...(await ask('pair', null)) };
    const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const peer = host.peers.find((p) => p.id === h['x-clanker-peer']);
    if (!peer) return refuse(401, 'unpaired', 'This device was unpaired. Pair it again.');
    const { id } = { id: host.options.deviceId };
    if (h['x-clanker-bridge'] !== id) return refuse(409, 'wrong_host', 'Another device.');
    if (h['x-clanker-signature'] !== hmac(peer.token, 'clanker-v1', method, at, h['x-clanker-timestamp'], h['x-clanker-nonce'], id, h['x-clanker-content-sha256'])) return refuse(401, 'bad_signature', 'Invalid request signature.');
    if (Math.abs(Clock.now() - Number(h['x-clanker-timestamp'])) > 5 * 60_000) return refuse(401, 'clock', 'Clock too far off.');
    if (sha(body ?? '') !== h['x-clanker-content-sha256']) return refuse(401, 'bad_signature', 'Body changed.');
    if (host.seen.has(h['x-clanker-nonce'])) return refuse(401, 'replayed', 'Used already.');
    host.seen.add(h['x-clanker-nonce']);
    if (at === '/v1/info') {
      const info = JSON.stringify({ deviceId: id, name, os: 'android', shell: '', folders: [], permission: peer.permission, appOpen: true });
      return { status: 200, headers: { 'x-clanker-response-signature': hmac(peer.token, 'clanker-resp-v1', h['x-clanker-nonce'], id, sha(info)) }, body: info };
    }
    return { headers: {}, ...(await ask(at.replace('/v1/app/', ''), peer.id)) };
  };

  const fetch = async (to, { method = 'GET', headers = {}, body, signal } = {}) => {
    const { origin, pathname, search } = new URL(to);
    const port = /^http:\/\/127\.0\.0\.1:(4\d{4})$/.exec(origin)?.[1];
    const other = port ? [...network.values()].find((d) => d.number === port - 40000 && d.host.node) : network.get(origin);
    // `reachable` off: on another network, so only what finds it by its key gets there.
    if (!device.online || !other?.online || !other.host.on || (!port && !other.reachable)) throw new TypeError('Network request failed');
    const request = { method, path: pathname + search, headers, body, address: port ? '127.0.0.1' : ip };
    device.requests.push({ to: other.name, ...request });
    const res = await (device.tamper?.(request, other) ?? other.receive(request));
    if (!device.online || !other.online || signal?.aborted) throw new TypeError('Network request failed');
    return new Response(res.body, { status: res.status, headers: { ...res.headers } });
  };

  const native = {
    'react-native': {
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      AppRegistry: { registerHeadlessTask() {} },
      Platform: { OS: 'android', select: (o) => o.android ?? o.default },
      Alert: { alert() {} },
    },
    'expo-file-system': storage.module,
    'expo-secure-store': {
      getItemAsync: async (k) => secrets.get(k) ?? null,
      setItemAsync: async (k, v) => void secrets.set(k, v),
      deleteItemAsync: async (k) => void secrets.delete(k),
      getItem: (k) => secrets.get(k) ?? null,
      setItem: (k, v) => void secrets.set(k, v),
    },
    'expo-crypto': expoCrypto,
    'expo-device': { deviceName: name },
    '@/lib/net': { fetch },
    'modules/clanker-host': { ClankerHost },
    ...more,
  };

  const loaded = new Map();
  const log = { ...console, warn: (...args) => void (device.warnings ??= []).push(args.map(String).join(' ')) };
  const resolve = (from, spec) => {
    const base = spec.startsWith('@/') ? path.join(root, 'src', spec.slice(2)) : path.resolve(path.dirname(from), spec);
    for (const end of ['.ts', '.tsx', '/index.ts', '/index.tsx', '.json']) if (fs.existsSync(base + end)) return base + end;
    return null;
  };
  const load = (from, spec) => {
    const short = spec.startsWith('.') ? path.relative(root, path.resolve(path.dirname(from), spec)).replace(/\\/g, '/') : spec;
    if (short in native) return native[short];
    if (!spec.startsWith('.') && !spec.startsWith('@/')) return REAL.test(spec) ? nodeRequire(spec) : inert();
    const file = resolve(from, spec);
    if (!file) return inert();
    if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!loaded.has(file)) {
      const module = { exports: {} };
      loaded.set(file, module);
      compile(file).runInThisContext()((s) => load(file, s), module, module.exports, Clock, log);
    }
    return loaded.get(file).exports;
  };
  /** One of the app's modules, as this device has it. */
  device.use = (spec) => load(path.join(root, 'package.json'), spec);
  network.set(url, device);
  return device;
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits until something is so. */
export async function until(check, what = 'it', ms = 8000) {
  for (const end = Date.now() + ms; ; await wait(10)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited too long for ${what}`);
  }
}

/** Shows a code on `a` and uses it on `b`, as two people would. */
export async function pair(a, b, access = 'full') {
  for (const d of [a, b]) d.use('@/lib/devices/rpc').startDeviceRpc();
  const { link } = await a.use('@/lib/devices/pairing').makePairCode(access);
  const { parseDeviceLink, pairDevice } = b.use('@/lib/devices/pairing');
  return pairDevice(parseDeviceLink(link));
}
