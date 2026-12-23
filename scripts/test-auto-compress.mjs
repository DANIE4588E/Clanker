import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(file, modules) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../src/lib/${file}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? {}, exports);
  return exports;
}

let chat;
const useChats = { getState: () => ({ conversations: { c: chat }, setCompressions: (_, compressions) => (chat = { ...chat, compressions }) }) };
const messageText = (m) => m.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
const describeCall = (name, input) => `${name} ${input.path ?? ''}`;
const ctx = load('context.ts', { '@/store/chats': { useChats, messageText }, './tools/describe': { describeCall } });

let n = 0;
const user = (text, extra = []) => ({ id: `u${++n}`, role: 'user', status: 'done', content: [{ type: 'text', text }, ...extra] });
const call = (name, input, more = {}) => ({ type: 'tool', id: `t${++n}`, step: `s${n}`, name, input, status: 'done', output: 'x'.repeat(8000), ...more });
/** A reply of [what is said, call] steps. */
const reply = (...steps) => ({
  id: `a${++n}`, role: 'assistant', status: 'done',
  content: steps.flatMap(([text, c]) => [...(text ? [{ type: 'text', text }] : []), c]),
});
const compressAll = () => {
  assert.equal(ctx.autoCompress('c', '', 0, 0), true);
  assert.equal(chat.compressions.length, 1);
  return chat.compressions[0].summary;
};
const start = (...messages) => (chat = { id: 'c', messages, compressions: [] });

test('the files changed are listed with where and why, however they were changed', () => {
  start(
    user('Fix the theme'),
    reply(
      ['<note>Starting with the theme fix.</note>', call('read_file', { path: 'src/read-only.ts' })],
      ['', call('run_python', {}, { files: ['src/theme.ts', 'src/ui.ts'] })],
      ['Now the sidebar.', call('edit_file', { path: 'src/ui.ts' }, { files: ['src/ui.ts'] })],
      ['', call('edit_file', { path: 'src/failed.ts' }, { status: 'error' })],
      ['', call('write_file', { path: 'laptop:C:/x/notes.md' })],
      ['', call('delete_path', { path: 'src/old.ts' })],
      ['', call('move_path', { from: 'a.ts', to: 'b.ts' })],
      ['', call('run_shell', {}, { files: Array.from({ length: 50 }, (_, i) => `dist/${i}.js`) })],
      ['', call('present_files', { paths: ['src/ui.ts'] }, { files: ['shown.md'] })],
    ),
    user('next')
  );
  const section = compressAll().split('## Files changed, latest first\n')[1].split('\n\n')[0].split('\n');
  assert.deepEqual(section, [
    '- b.ts (moved from a.ts; m8): Now the sidebar.',
    '- src/old.ts (deleted; m7): Now the sidebar.',
    '- laptop:C:/x/notes.md (m6): Now the sidebar.',
    '- src/ui.ts (m3, m4): Now the sidebar.',
    '- src/theme.ts (m3): Starting with the theme fix.',
  ]);
});

test('a summary the model wrote survives being absorbed, round after round', () => {
  const own = `## State so far\n${'Detail that matters. '.repeat(200)}\nThe key is in src/lib/storage.ts.`;
  const steps = (k) => Array.from({ length: 20 }, (_, i) => ['', call('run_python', {}, { files: [`src/${k}-${i}.ts`] })]);
  start(user('First request'), reply(...steps('a')), user('Second request'), reply(...steps('b')), user('Third'));
  const units = ctx.unitsOf(chat.messages);
  chat.compressions = [{ id: 'b1', start: units[0].key, end: units[10].key, summary: own, createdAt: 0 }];
  const first = compressAll();
  assert.ok(first.includes(own));
  assert.ok(first.includes('### b1 (m1–m11)'));
  assert.ok(first.includes('- m22: Second request'));
  assert.ok(first.includes('src/a-0.ts') && first.includes('src/b-19.ts'));
  chat.messages = [...chat.messages, reply(...steps('c')), user('Fourth')];
  const second = compressAll();
  assert.ok(second.includes(own), 'whole after a second round');
  assert.ok(second.includes('- m22: Second request') && second.includes('Third'));
  assert.ok(second.includes('src/a-0.ts') && second.includes('src/c-19.ts'));
  assert.equal(second.match(/Compressed automatically/g).length, 1, 'rounds don’t nest');
});

test('a summary stays well under what it replaces, in a small window or a huge chat', () => {
  const long = 'word '.repeat(4000);
  start(user(`START ${long} END`), reply(['', call('run_python', {}, { output: 'y'.repeat(4000), files: ['src/x.ts'] })]), user('next'));
  const small = compressAll();
  assert.ok(small.length < 9000, `${small.length}`);
  assert.ok(small.includes('START') && small.includes('END') && small.includes('src/x.ts'));

  start(
    ...Array.from({ length: 400 }, (_, i) => [user(`request ${i} ${long}`), reply([long, call('edit_file', { path: `src/${i}.ts` }, { files: [`src/${i}.ts`] })])]).flat(),
    user('next')
  );
  const huge = compressAll();
  assert.ok(huge.length < 36_000, `${huge.length}`);
  assert.ok(huge.includes('request 0 ') && huge.includes('request 399 '), 'the first request and the latest');
  assert.match(huge, /\(\d+ earlier messages left out\)/);
  assert.ok(huge.includes('src/399.ts'));
  assert.match(huge, /\(\d+ more changed earlier\)/);
  assert.match(huge, /more left out/);
  assert.ok(huge.includes('- m800 '), 'the latest step');
});

test('each time the chat is compressed is counted once and marked on the reply it happened in', () => {
  const steps = () => Array.from({ length: 6 }, () => ['', call('run_python', {})]);
  const first = reply(...steps());
  start(user('One'), reply(...steps()), user('Two'), first);
  assert.equal(ctx.compressionTimes(chat.compressions), 0);
  // Reaches both before and after the latest user message: two blocks, one time.
  assert.equal(ctx.autoCompress('c', first.id, 0, 0), true);
  assert.equal(chat.compressions.length, 2);
  assert.equal(ctx.compressionTimes(chat.compressions), 1);
  assert.equal(ctx.compressionsDuring(chat.compressions, first.id).length, 2);
  assert.ok(chat.compressions.every((b) => b.saved > 0));

  const second = reply(...steps());
  chat.messages = [...chat.messages, user('Three'), second];
  chat.compressions = chat.compressions.map((b) => ({ ...b, createdAt: 1 }));
  assert.equal(ctx.autoCompress('c', second.id, 0, 0), true);
  assert.equal(ctx.compressionTimes(chat.compressions), 2, 'absorbed blocks still count');
  assert.equal(ctx.compressionsDuring(chat.compressions, first.id).length, 2, 'and stay marked');
  assert.equal(ctx.compressionsDuring(chat.compressions, second.id).length, 2);
});

test('ranges the model compresses in one call count as one time', () => {
  const answer = reply(...Array.from({ length: 4 }, () => ['', call('run_python', {})]));
  start(user('One'), answer);
  const step = answer.content.at(-1).step;
  const summary = 'A summary that is long enough to stand in.';
  ctx.compress({ conversationId: 'c', replyId: answer.id, step }, [{ from: 'm1', to: 'm2', summary }, { from: 'm3', to: 'm4', summary }]);
  assert.equal(chat.compressions.length, 2);
  assert.equal(ctx.compressionTimes(chat.compressions), 1);
  assert.equal(ctx.compressionsDuring(chat.compressions, answer.id).length, 2);
});
