import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const ts = createRequire(path.join(root, 'package.json'))('typescript');
const code = ts.transpileModule(fs.readFileSync(path.join(root, 'src/lib/devices/merge.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
vm.runInThisContext(`(function (module, exports) {${code}\n})`)(module, module.exports);
const { mergeChats } = module.exports;

// ---- chats, written short: 'u1:hi' is a prompt, 'a1:hello' a reply; the number is also its time ----

const msg = (s, extra = {}) => {
  const [id, text = id] = s.split(/:(.*)/s);
  return {
    id,
    role: id.startsWith('u') ? 'user' : 'assistant',
    content: text ? [{ type: 'text', text }] : [],
    createdAt: Number(/\d+/.exec(id)[0]),
    status: 'done',
    ...extra,
  };
};
const chat = (messages, extra = {}) => ({
  id: 'c', title: 'T', titled: true, createdAt: 0, updatedAt: 0, endpointId: 'e', model: 'm', backendId: 'local',
  messages: messages.map((m) => (typeof m === 'string' ? msg(m) : m)),
  ...extra,
});
/** The chat as nested lists of ids: the one path, then at a fork { versions, shown }. */
const shape = (c) => {
  const run = (messages) => messages.map((m) => {
    if (!m.fork) return m.id;
    const f = c.forks[m.fork];
    return { at: m.id, of: f.versions.map((v, i) => (i === f.current ? '*' : run(v.map((x, j) => (j ? x : { ...x, fork: undefined }))))) };
  });
  return run(c.messages);
};
/** Merges both ways round, checks they agree and that merging again changes nothing. */
const merge = (a, b, newer = 'a') => {
  const before = JSON.stringify([a, b]);
  const m = mergeChats(a, b, newer);
  assert.equal(JSON.stringify([a, b]), before, 'inputs are left alone');
  const sorted = (x) => JSON.parse(JSON.stringify(x, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v)));
  assert.deepEqual(sorted(mergeChats(b, a, newer === 'a' ? 'b' : 'a')), sorted(m), 'the same from either side');
  assert.deepEqual(sorted(mergeChats(m, a, 'a')), sorted(m), 'again with a');
  assert.deepEqual(sorted(mergeChats(m, b, 'a')), sorted(m), 'again with b');
  for (const x of m.messages) if (x.fork) assert.deepEqual(m.forks[x.fork].versions[m.forks[x.fork].current], [], 'the version shown has an empty slot');
  return m;
};
/** What store/chats switchVersion does. */
const switchTo = (c, key, to) => {
  const f = c.forks[key];
  const i = c.messages.findIndex((m) => m.fork === key);
  const versions = f.versions.map((v, n) => (n === f.current ? c.messages.slice(i) : n === to ? [] : v));
  return { ...c, messages: [...c.messages.slice(0, i), ...f.versions[to]], forks: { ...c.forks, [key]: { versions, current: to } } };
};

test('one side went on: its messages are added, without a fork', () => {
  const m = merge(chat(['u1', 'a2']), chat(['u1', 'a2', 'u3', 'a4']));
  assert.deepEqual(shape(m), ['u1', 'a2', 'u3', 'a4']);
  assert.equal(m.forks, undefined);
});

test('different prompts on both sides become versions of the prompt, the newest shown', () => {
  const m = merge(chat(['u1', 'a2', 'u3:red', 'a4']), chat(['u1', 'a2', 'u5:blue', 'a6']));
  assert.deepEqual(shape(m), ['u1', 'a2', { at: 'u5', of: [['u3', 'a4'], '*'] }, 'a6']);
});

test('the same prompt on both sides becomes versions of the reply', () => {
  const m = merge(chat(['u1', 'a2', 'u3:go on', 'a4']), chat(['u1', 'a2', 'u5:go on ', 'a6']));
  assert.deepEqual(shape(m), ['u1', 'a2', 'u3', { at: 'a6', of: [['a4'], '*'] }]);
});

test('the same prompt twice, then different ones', () => {
  const m = merge(chat(['u1:hi', 'a2', 'u3:x', 'a4']), chat(['u5:hi', 'a6', 'u7:y', 'a8']));
  assert.deepEqual(shape(m), ['u1', { at: 'a6', of: [['a2', 'u3', 'a4'], '*'] }, 'u7', 'a8']);
});

test('attachments tell prompts apart, by name and size where they have them', () => {
  const file = (id, name, file) => msg(id, { content: [{ type: 'file', name, size: 5, mimeType: 'text/plain', file }, { type: 'text', text: 'read' }] });
  assert.equal(merge(chat([file('u1', 'a.txt', 'f1'), 'a2']), chat([file('u3', 'a.txt', 'f2'), 'a4'])).messages[0].fork, undefined);
  assert.ok(merge(chat([file('u1', 'a.txt', 'f1'), 'a2']), chat([file('u3', 'b.txt', 'f2'), 'a4'])).messages[0].fork);
});

test('a failed or empty reply gives way to a good one', () => {
  const bad = msg('a9:', { status: 'error', error: 'offline' });
  assert.deepEqual(shape(merge(chat(['u1', bad]), chat(['u1', 'a2']))), ['u1', 'a2']);
  assert.deepEqual(shape(merge(chat(['u1:hi', bad]), chat(['u3:hi', 'a4']))), ['u1', 'a4']);
  assert.deepEqual(shape(merge(chat(['u1', bad]), chat(['u1', msg('a8:', { status: 'error' })]))), ['u1', 'a9']);
});

test('a reply finished on one side wins over the same one cut off on the other', () => {
  const m = merge(chat(['u1', msg('a2:par', { interrupted: 'closed' })]), chat(['u1', 'a2:partial, then whole']));
  assert.equal(m.messages[1].content[0].text, 'partial, then whole');
  assert.equal(m.messages[1].interrupted, undefined);
});

test('forks on both sides are combined, nested ones too', () => {
  const k = (s, fork) => ({ ...msg(s), fork });
  // Here the first prompt was edited; there the reply was regenerated twice and then went on.
  const a = chat([k('u5:edited', 'ka'), 'a6'], { forks: { ka: { current: 1, versions: [[k('u1', 'ka'), 'a2'].map((m) => (typeof m === 'string' ? msg(m) : m)), []] } } });
  const b = chat(['u1', k('a4', 'kb'), 'u7', 'a8'], { forks: { kb: { current: 2, versions: [[k('a2', 'kb')], [k('a3', 'kb')], []] } } });
  const m = merge(a, b);
  assert.deepEqual(shape(m), [{ at: 'u1', of: ['*', ['u5', 'a6']] }, { at: 'a4', of: [['a2'], ['a3'], '*'] }, 'u7', 'a8']);
  assert.equal(m.messages[0].fork, 'after-start');
  // Hidden behind the edit, the fork of the replies still holds together.
  const hidden = switchTo(m, 'after-start', 1);
  assert.deepEqual(hidden.messages.map((x) => x.id), ['u5', 'a6']);
  assert.deepEqual(switchTo(hidden, 'after-start', 0).messages.map((x) => x.id), ['u1', 'a4', 'u7', 'a8']);
  assert.deepEqual(shape(merge(hidden, b)), shape(m));
});

test('both sides forked the same place: one fork, one key', () => {
  const side = (key, first, second) => chat([{ ...msg(second), fork: key }], { forks: { [key]: { current: 1, versions: [[{ ...msg(first), fork: key }], []] } } });
  const m = merge(side('kz', 'u1:a', 'u3:b'), side('kb', 'u1:a', 'u2:c'));
  assert.deepEqual(Object.keys(m.forks), ['after-start']);
  assert.deepEqual(shape(m), [{ at: 'u3', of: [['u1'], ['u2'], '*'] }]);
});

test('three devices settle on the same chat in any order', () => {
  const copies = [
    chat(['u1', 'a2', 'u3:x', 'a4'], { updatedAt: 4 }),
    chat(['u1', 'a2', 'u5:x', 'a6', 'u9', 'a10'], { updatedAt: 10 }),
    chat(['u1', 'a2', 'u7:y', 'a8'], { updatedAt: 8 }),
  ];
  const all = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map((o) => {
    const [x, y, z] = o.map((i) => copies[i]);
    const xy = mergeChats(x, y, x.updatedAt > y.updatedAt ? 'a' : 'b');
    return mergeChats(xy, z, xy.updatedAt > z.updatedAt ? 'a' : 'b');
  });
  for (const m of all) assert.deepEqual(m, all[0]);
  assert.deepEqual(shape(all[0]), ['u1', 'a2', { at: 'u3', of: ['*', ['u7', 'a8']] }, { at: 'a6', of: [['a4'], '*'] }, 'u9', 'a10']);
});

test('title, pin and archive come from the newer copy, but a placeholder title never wins', () => {
  const a = chat(['u1'], { title: 'New name', pinnedAt: 5 });
  const b = chat(['u1'], { title: 'Old name', archivedAt: 3 });
  const m = merge(a, b, 'a');
  assert.deepEqual([m.title, m.pinnedAt, m.archivedAt], ['New name', 5, undefined]);
  assert.equal(merge(chat(['u1'], { title: 'New chat', titled: false }), b, 'a').title, 'Old name');
});

test('notes follow the messages they were for', () => {
  const a = chat(['u1', 'a2', 'u3:x', 'a4'], { notes: { u1: { text: '1' }, u3: { text: 'a' } } });
  const b = chat(['u1', 'a2', 'u5:x', 'a6'], { notes: { u5: { text: 'b' }, 'a6:t0': { text: 'r' }, gone: { text: 'x' } } });
  assert.deepEqual(merge(a, b).notes, { u1: { text: '1' }, u3: { text: 'a' }, 'a6:t0': { text: 'r' } });
  assert.deepEqual(merge({ ...a, notes: undefined }, b).notes, { u3: { text: 'b' }, 'a6:t0': { text: 'r' } });
});

test('compressed stretches are kept where they don’t overlap, with numbers of their own', () => {
  const block = (id, start, end, extra) => ({ id, start, end, summary: `${start}-${end}`, createdAt: 0, ...extra });
  const base = ['u1', 'a2', 'u3', 'a4'];
  const a = chat([...base, 'u5:x', 'a6'], { compressions: [block('b1', 'u1', 'a2:t0')] });
  const b = chat([...base, 'u7:x', 'a8'], { compressions: [block('b1', 'u3', 'a4:t0'), block('b2', 'u7', 'a8:t0')] });
  assert.deepEqual(merge(a, b, 'b').compressions.map((c) => [c.id, c.start, c.end]), [['b1', 'u3', 'a4:t0'], ['b2', 'u5', 'a8:t0'], ['b3', 'u1', 'a2:t0']]);
  // A wider one here covers those there.
  const wide = chat([...base, 'u5:x', 'a6'], { compressions: [block('b1', 'u1', 'a4:t0')] });
  assert.deepEqual(mergeChats(wide, b, 'a').compressions.map((c) => c.start), ['u1', 'u5']);
});

test('a bridge’s chat stays one line, in order of time', () => {
  const remote = { backendId: 'hermes' };
  const m = merge(chat(['u1', 'a2', 'u3', 'a3'], remote), chat(['u1', 'a2', 'u5', 'a6'], remote));
  assert.deepEqual(shape(m), ['u1', 'a2', 'u3', 'a3', 'u5', 'a6']);
  assert.equal(m.forks, undefined);
});

test('a long chat merges quickly', () => {
  const long = Array.from({ length: 4000 }, (_, i) => `${i % 2 ? 'a' : 'u'}${i + 1}`);
  const started = performance.now();
  const m = mergeChats(chat([...long, 'u5001:x']), chat([...long, 'u5002:y']), 'b');
  assert.equal(m.messages.length, 4001);
  assert.ok(performance.now() - started < 1000);
});
