// The web version's copy of the desktop app's state (src/lib/mirror, patch and chatWire), with both
// pages in this process: their own copies of the modules, joined by a link that only carries JSON.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { onePage } from './one-page.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

const json = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const nothing = () => {};

const compiled = new Map();
function compile(spec) {
  const file = path.join(root, spec.replace(/^@\//, 'src/') + '.ts');
  if (!compiled.has(spec)) {
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    compiled.set(spec, new vm.Script(`(function(require,module,exports){${code}\n})`, { filename: file }));
  }
  return compiled.get(spec);
}

const REAL = ['@/lib/patch', '@/lib/mirror', '@/lib/chatWire', '@/lib/storage', '@/lib/chatIndex', '@/store/chats'];

/** A page: its own copy of every module, with `stubs` for the rest. */
function page(stubs) {
  const cache = new Map();
  const load = (spec) => {
    if (cache.has(spec)) return cache.get(spec).exports;
    const module = { exports: {} };
    cache.set(spec, module);
    const require = (name) => {
      if (name.startsWith('./')) name = path.posix.join(path.posix.dirname(spec), name);
      if (name in stubs) return stubs[name];
      if (REAL.includes(name)) return load(name);
      if (name.startsWith('@/')) throw new Error(`${spec} imports ${name}, which the test doesn't stub`);
      return nodeRequire(name);
    };
    compile(spec).runInThisContext()(require, module, module.exports);
    return module.exports;
  };
  return load;
}

const shared = {
  '@/lib/devices/passing': onePage['@/lib/devices/passing'],
  'expo-secure-store': {},
  'react-native': { AppState: { addEventListener: nothing } },
  '@/lib/attachments': { deleteAttachment: nothing },
  '@/lib/workspace': { chatWorkspace: () => ({ remove: nothing }) },
  '@/lib/remote/cache': { removeRemoteCache: nothing },
  '@/lib/presence': { chatInFront: () => true },
};

/** A disk with nothing on it, for the page that saves. */
const emptyDisk = {
  File: class {
    exists = false;
    writeSync() {}
    delete() {}
  },
  Directory: class {
    exists = false;
    create() {}
    list() {
      return [];
    }
  },
  Paths: { document: '' },
};

/** The web version's: it's the desktop app's page that reads and writes. */
const untouched = () =>
  new Proxy({}, { get: (_, key) => assert.fail(`the web version touched the disk (${String(key)})`), has: () => true });
const noDisk = { File: function () { return untouched(); }, Directory: function () { return untouched(); }, Paths: { document: '' } };

/** The desktop app's page, and a way to open pages of the web version on it. */
function desktop() {
  const handlers = new Map();
  const heard = new Map();
  const tabs = new Map();
  let caller = '';
  let beforeReply = nothing;
  /** A call as link.ts makes it: what changed is with the caller before its answer is. */
  const call = (from, name, args, quiet) => {
    const fn = handlers.get(name);
    if (!fn) throw new Error(`no handler for ${name}`);
    caller = from;
    let result;
    try {
      result = json(fn(...(json(args) ?? [])));
    } finally {
      caller = '';
    }
    beforeReply();
    if (!quiet) tabs.get(from)?.drain();
    return result;
  };
  const engine = page({
    ...shared,
    'expo-file-system': emptyDisk,
    '@/platform/desktop': { ...onePage['@/platform/desktop'], isDesktop: () => true },
    '@/platform/link': {
      isEngine: () => true,
      handle: (name, fn) => void handlers.set(name, fn),
      engineSync: (name, fn) => (handlers.set(name, fn), fn),
      engineAsync: (name, fn) => (handlers.set(name, fn), fn),
      onMessage: (t, fn) => void heard.set(t, fn),
      setBeforeReply: (fn) => void (beforeReply = fn),
      currentCaller: () => caller,
      toClients: (m) => tabs.forEach((tab) => tab.inbox.push(json(m))),
      callSync: () => assert.fail('the engine calls nobody'),
      setResync: nothing,
    },
  });
  const chats = engine('@/store/chats');
  let count = 0;

  function open() {
    const id = `tab${++count}`;
    const listeners = new Map();
    let resync = nothing;
    const tab = {
      inbox: [],
      drain() {
        for (let m = tab.inbox.shift(); m; m = tab.inbox.shift()) listeners.get(m.t)?.(m);
      },
    };
    tabs.set(id, tab);
    const load = page({
      ...shared,
      'expo-file-system': noDisk,
      '@/platform/desktop': { ...onePage['@/platform/desktop'], isDesktop: () => true, isWebClient: () => true },
      '@/platform/link': {
        isEngine: () => false,
        handle: nothing,
        engineSync: (name) => (...args) => call(id, name, args),
        engineAsync: (name) => async (...args) => call(id, name, args),
        onMessage: (t, fn) => void listeners.set(t, fn),
        setBeforeReply: nothing,
        currentCaller: () => '',
        toClients: nothing,
        callSync: (name, args, quiet) => call(id, name, args, quiet),
        setResync: (fn) => void (resync = fn),
      },
    });
    return {
      chats: load('@/store/chats'),
      load,
      /** Takes in what's on its way. */
      settle() {
        engine('@/lib/mirror').sendChanges();
        tab.drain();
      },
      /** Misses everything sent so far, then catches up from scratch. */
      rejoin() {
        tab.inbox.length = 0;
        heard.get('left')({ t: 'left', from: id });
        resync();
      },
      close() {
        tabs.delete(id);
        heard.get('left')({ t: 'left', from: id });
      },
    };
  }
  return { chats, load: engine, open };
}

const state = (p) => p.chats.useChats.getState();

/** Repeatable randomness. */
function dice(seed) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { below, pick: (list) => list[below(list.length)], chance: (p) => next() < p };
}

// ---- patches ------------------------------------------------------------------------------------

const { diff, patched } = page({})('@/lib/patch');

test('a change sent as steps comes out the same on the other side', () => {
  const r = dice(1);
  const value = (depth = 0) => {
    const kind = r.below(depth > 3 ? 4 : 7);
    if (kind === 0) return r.below(5);
    if (kind === 1) return r.pick(['', 'a', 'ab', 'abc', 'b']);
    if (kind === 2) return r.pick([true, false, null]);
    if (kind === 3) return r.pick([0, undefined]);
    if (kind === 4) return Array.from({ length: r.below(4) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: r.below(4) }, () => [r.pick(['x', 'y', 'z', '0']), value(depth + 1)]));
  };
  // A new version that shares what it didn't change, as stores make them.
  const edit = (v, depth = 0) => {
    if (r.chance(0.25) || !v || typeof v !== 'object') return typeof v === 'string' && r.chance(0.6) ? v + 'q' : value(depth);
    if (Array.isArray(v)) {
      const next = v.slice();
      if (next.length && r.chance(0.6)) {
        const i = r.below(next.length);
        next[i] = edit(next[i], depth + 1);
      } else next.splice(r.below(next.length + 1), r.below(3), ...Array.from({ length: r.below(3) }, () => value(depth + 1)));
      return next;
    }
    const key = r.pick([...Object.keys(v), 'n']);
    return { ...v, [key]: edit(v[key], depth + 1) };
  };
  // A field set to undefined is one that isn't there; in an array it's null, as JSON has it.
  for (let i = 0; i < 20_000; i++) {
    const from = { v: value() };
    let to = from;
    for (let n = r.below(3) + 1; n > 0; n--) to = { v: edit(to.v) };
    const before = JSON.stringify(from);
    const there = patched(json(from), json(diff(from, to)));
    assert.deepEqual(json(there), json(to), `${before} -> ${JSON.stringify(to)} by ${JSON.stringify(diff(from, to))}`);
    assert.equal(JSON.stringify(from), before, 'the old version is left as it was');
  }
});

test('a streamed reply is sent as what was added to it', () => {
  const from = { messages: [{ id: 'a', text: 'x'.repeat(5000) }, { id: 'b', text: 'so far' }] };
  const to = { messages: [from.messages[0], { ...from.messages[1], text: 'so far, so good' }] };
  assert.deepEqual(diff(from, to), [[['messages', 1, 'text'], 'a', ', so good']]);
});

// ---- chats --------------------------------------------------------------------------------------

const plain = (c) => json(c);

/** The page shows every chat as the desktop app has it; reading `whole` ones all the way. */
function same(tab, app, whole) {
  const a = state(app).conversations;
  const b = state(tab).conversations;
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort());
  for (const id of Object.keys(a)) {
    assert.equal(tab.chats.messageCount(b[id]), app.chats.messageCount(a[id]), 'message count');
    assert.equal(tab.chats.chatPreview(b[id]), app.chats.chatPreview(a[id]), 'preview');
    assert.equal(tab.chats.isWorking(b[id]), app.chats.isWorking(a[id]), 'working');
    assert.equal(b[id].title, a[id].title);
    if (whole.has(id)) assert.deepEqual(plain(b[id]), plain(a[id]));
  }
}

test('a page gets the chat list, and a chat’s messages once it’s opened', () => {
  const app = desktop();
  const id = state(app).create('e', 'm');
  state(app).addMessage(id, { role: 'user', status: 'done', content: [{ type: 'text', text: 'hello there' }] });
  const tab = app.open();
  const c = state(tab).conversations[id];
  assert.equal(tab.load('@/lib/storage').stubLoaded(c), false);
  assert.equal(tab.chats.chatPreview(c), 'hello there');
  assert.equal(tab.load('@/lib/storage').stubLoaded(c), false, 'the list needs no messages');
  assert.deepEqual(plain(c.messages), plain(state(app).conversations[id].messages));
});

test('a change made in the web version is there, in both, when the call returns', () => {
  const app = desktop();
  const tab = app.open();
  const other = app.open();
  const id = state(tab).create('e', 'm');
  assert.ok(state(app).conversations[id] && state(tab).conversations[id]);
  const m = state(tab).addMessage(id, { role: 'user', status: 'done', content: [{ type: 'text', text: 'from the web' }] });
  assert.equal(state(app).conversations[id].messages[0].id, m);
  assert.equal(state(tab).conversations[id].messages[0].content[0].text, 'from the web');
  state(tab).setPinned(id, true);
  state(tab).setPinned(id, false);
  same(tab, app, new Set([id]));
  other.settle();
  same(other, app, new Set([id]));
  state(tab).remove(id);
  assert.deepEqual(state(app).conversations, {});
  assert.deepEqual(state(tab).conversations, {});
});

test('pages stay the same as the desktop app through anything that happens to chats', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const r = dice(seed);
    const app = desktop();
    const tabs = [app.open(), app.open()];
    const opened = tabs.map(() => new Set());
    for (let step = 0; step < 120; step++) {
      // Either the desktop app does it, or one of its pages asks for it.
      const by = r.chance(0.7) ? app : r.pick(tabs);
      const s = state(by);
      const ids = Object.keys(state(app).conversations);
      const id = ids.length ? r.pick(ids) : undefined;
      const known = id && s.conversations[id] ? state(app).conversations[id] : undefined;
      const last = known?.messages[known.messages.length - 1];
      const what = r.below(13);
      const text = r.pick(['one ', 'two ', 'three ']);
      if (what === 0 || !known) s.create('e', 'm');
      else if (what === 1) s.remove(id);
      else if (what === 2) s.rename(id, text);
      else if (what === 3) s.addMessage(id, { role: 'user', status: 'done', content: [{ type: 'text', text }] });
      else if (what === 4) s.addMessage(id, { role: 'assistant', status: 'streaming', content: [] });
      else if (what <= 7 && last?.status === 'streaming') s.appendStream(id, last.id, { text, reasoning: r.chance(0.3) ? text : undefined });
      else if (what === 8 && last) s.updateMessage(id, last.id, { status: 'done', model: 'm' });
      else if (what === 9 && last) s.truncateFrom(id, r.pick(known.messages).id);
      else if (what === 10) s.setTodos(id, r.chance(0.5) ? [{ text, status: 'pending' }] : undefined);
      else if (what === 11) s.setPinned(id, r.chance(0.5));
      else if (what === 12 && last) s.branch(id, r.pick(known.messages).id, { role: 'user', status: 'done', content: [{ type: 'text', text }] });

      tabs.forEach((tab, i) => {
        if (r.chance(0.3)) tab.settle();
        if (r.chance(0.02)) tab.rejoin();
        // Read while changes are still on their way, as a screen showing it would.
        const here = Object.keys(state(tab).conversations).filter((c) => state(app).conversations[c]);
        if (here.length && r.chance(0.15)) {
          const chat = r.pick(here);
          assert.ok(state(tab).conversations[chat].messages);
          opened[i].add(chat);
        }
      });
      if (r.chance(0.2)) {
        tabs.forEach((tab, i) => {
          tab.settle();
          same(tab, app, opened[i]);
        });
      }
    }
    // And all of it, in the end.
    for (const tab of tabs) {
      tab.settle();
      same(tab, app, new Set(Object.keys(state(app).conversations)));
    }
  }
});

test('a page that closed is no longer sent anything', () => {
  const app = desktop();
  const tab = app.open();
  tab.close();
  state(app).create('e', 'm');
  app.load('@/lib/mirror').sendChanges();
  assert.deepEqual(Object.keys(state(tab).conversations), []);
});
