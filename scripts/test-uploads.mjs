import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { onePage } from './one-page.mjs';

// The real upload modules and drafts store, with chats, files and storage stood in for.
const require = createRequire(import.meta.url);

function app() {
  const deleted = [];
  const saved = {};
  let serial = 0;
  const conversations = {};
  const chats = {
    conversations,
    setQueue: (id, queue) => void (conversations[id] = { ...conversations[id], queue }),
  };
  const modules = {
    ...onePage,
    '@/store/chats': { useChats: { getState: () => chats } },
    '@/lib/attachments': { deleteAttachment: (f) => deleted.push(f), duplicateAttachment: (f) => `copy-${f}` },
    '@/lib/storage': {
      uid: () => `u${++serial}`,
      jsonFileStorage: { getItem: () => null, setItem: (key, value) => void (saved[key] = value), removeItem() {} },
    },
  };
  const load = (name) => {
    if (modules[name]) return modules[name];
    const source = readFileSync(new URL(`../src/${name.slice(2)}.ts`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const exports = (modules[name] = {});
    new Function('exports', 'require', outputText)(exports, (key) => {
      if (key.startsWith('./')) return load(`@/lib/${key.slice(2)}`);
      return key.startsWith('@/') ? load(key) : require(key);
    });
    return exports;
  };
  const uploads = load('@/lib/uploads');
  const box = load('@/lib/boxUploads');
  const { useDrafts } = load('@/store/drafts');
  const add = (key) => (fn) => useDrafts.getState().update(key, (b) => ({ ...b, attachments: fn(b.attachments) }));
  const attachments = (key) => useDrafts.getState().boxes[key]?.attachments ?? [];
  /** Starts an upload into a box; `finish` or `fail` ends it. */
  const start = (key) => {
    let finish, fail;
    const errors = [];
    const files = new Promise((resolve, reject) => ([finish, fail] = [resolve, reject]));
    const done = box.bringIntoBox(add(key), (begin) => (begin(), files), (e) => errors.push(e));
    return { done, errors, finish: (...p) => (finish(p), done), fail: (e) => (fail(Error(e)), done) };
  };
  /** What the composer does on Send: empties the box and gives back what was in it. */
  const send = (key) => {
    const parts = attachments(key);
    add(key)(() => []);
    box.sendingUploads(parts);
    return parts;
  };
  return { uploads, box, useDrafts, attachments, start, send, conversations, deleted, saved, add };
}
const photo = { type: 'image', file: 'a.jpg', mimeType: 'image/jpeg' };

test('an upload takes its place in the box, wherever the box has moved', async () => {
  const f = app();
  const up = f.start('new:');
  assert.equal(f.attachments('new:').length, 1);
  assert.ok(f.attachments('new:')[0].uploading);
  assert.deepEqual(JSON.parse(JSON.stringify(f.saved.drafts)).state.boxes['new:']?.attachments ?? [], [], 'a placeholder is never saved');
  f.useDrafts.getState().move('new:', 'new:project');
  await up.finish(photo);
  assert.deepEqual(f.attachments('new:project'), [photo]);
  assert.deepEqual(f.deleted, []);
});

test('nothing shows for a picker that was cancelled, and its errors are still told', async () => {
  const f = app();
  const errors = [];
  await f.box.bringIntoBox(f.add('new:'), async () => [], (e) => errors.push(e));
  await f.box.bringIntoBox(f.add('new:'), async () => { throw Error('denied'); }, (e) => errors.push(e));
  assert.deepEqual(f.attachments('new:'), []);
  assert.deepEqual(errors, ['denied']);
});

test('an upload taken out of the box is thrown away once it is in', async () => {
  const f = app();
  const up = f.start('new:');
  f.add('new:')(() => []);
  await up.finish(photo);
  assert.deepEqual(f.deleted, ['a.jpg']);
});

test('a message sent mid-upload waits for its files; the next draft is left alone', async () => {
  const f = app();
  const up = f.start('chat:c');
  const parts = f.send('chat:c');
  assert.ok(f.uploads.stillUploading(parts));
  let got;
  const waiting = f.uploads.resolveUploads(parts).then((r) => (got = r));
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(got, undefined);
  await up.finish(photo);
  await waiting;
  assert.deepEqual(got, { attachments: [photo], error: undefined });
  assert.ok(!f.uploads.stillUploading(parts));
  assert.deepEqual(f.attachments('chat:c'), []);
  assert.deepEqual(f.deleted, []);
});

test('a failed upload says why and leaves its placeholder', async () => {
  const f = app();
  const up = f.start('chat:c');
  const parts = f.send('chat:c');
  const waiting = f.uploads.resolveUploads(parts);
  await up.fail('too big');
  const got = await waiting;
  assert.equal(got.error, 'too big');
  assert.ok(f.uploads.uploadFailed(got.attachments[0]));
  assert.deepEqual(up.errors, ['too big']);
});

test('a queued message gets its files in the queue, and one deleted there discards them', async () => {
  const f = app();
  const up = f.start('chat:c');
  const parts = f.send('chat:c');
  f.uploads.trackQueue('c', parts);
  f.conversations.c = { queue: [{ id: 'q', text: 'Look', attachments: parts }] };
  const ready = f.uploads.uploaded(parts);
  await up.finish(photo);
  await ready;
  assert.deepEqual(f.conversations.c.queue[0].attachments, [photo]);

  const gone = f.start('chat:c');
  f.uploads.trackQueue('c', f.send('chat:c'));
  f.conversations.c = {};
  await gone.finish({ ...photo, file: 'b.jpg' });
  assert.deepEqual(f.deleted, ['b.jpg']);
});

test('a message sent mid-upload and put back in the box to edit has files of its own', async () => {
  const f = app();
  const up = f.start('chat:c');
  const parts = f.send('chat:c');
  const waiting = f.uploads.resolveUploads(parts);
  f.add('chat:c')(() => parts);
  await up.finish(photo);
  assert.deepEqual(f.attachments('chat:c'), [photo]);
  assert.equal((await waiting).attachments[0].file, 'copy-a.jpg');
});
