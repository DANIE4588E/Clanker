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
const useChats = {
  getState: () => ({
    conversations: { c: chat },
    setCompressions: (_, compressions) => (chat = { ...chat, compressions }),
    updateMessage: (_, id, patch) => (chat = { ...chat, messages: chat.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)) }),
  }),
};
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

const wire = () =>
  ctx.buildWire(ctx.historyUnits(chat), chat.compressions, { endpointType: 'openai', withTools: true, tagged: true, readBase64: async () => null });
const outputs = async () => (await wire()).flatMap((m) => (m.role === 'tool' ? m.results.map((r) => r.output) : []));
const scope = (replyId = '', step) => ({ conversationId: 'c', replyId, step });

test('long outputs are put aside before anything is summarised, the oldest first', async () => {
  const big = (letter, more) => call('read_file', { path: `${letter}.ts` }, { output: letter.repeat(20_000), ...more });
  start(user('One'), reply(['Reading.', big('a')], ['', big('k', { name: 'skill_view' })], ['', call('run_shell', {}, { output: 'short' })], ['', big('b')]), user('Two'), reply(['', big('c')]));
  const before = ctx.historyTokens('c', '');
  assert.equal(ctx.autoCompress('c', '', before - 1, before - 3000, true), true);
  assert.deepEqual(chat.compressions, [], 'that was enough');
  let sent = await outputs();
  assert.match(sent[0], /^\[m2 · ~\d+ tokens\]\n\[Output put aside to free context \(20000 characters\)\. Get it back with retrieve_output, ref m2\.\]\na/);
  assert.ok(sent[0].length < 900);
  assert.ok(sent.slice(1).every((o) => !o.includes('put aside')), 'no more than needed');
  const now = ctx.historyTokens('c', '');
  assert.ok(now <= before - 3000 && now > before - 6000);
  assert.equal(chat.messages[1].content.find((p) => p.type === 'tool').output.length, 20_000, 'the chat keeps it whole');

  // Same history, same bytes: a placeholder mustn't break the prompt cache again.
  assert.equal(ctx.autoCompress('c', '', now, 0, true), false);
  assert.deepEqual(await outputs(), sent);

  // Down to nothing: the skill and short output stay as they are until the summary takes them.
  ctx.autoCompress('c', '', 0, 0, true);
  assert.equal(chat.compressions.length, 1);
  sent = await outputs();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes('c'.repeat(20_000)), 'the latest step is untouched');
  assert.equal(chat.messages[1].content.filter((p) => p.aside).length, 2);
});

test('without the tool to get them back, outputs are never put aside', () => {
  start(user('One'), reply(['', call('read_file', {}, { output: 'a'.repeat(20_000) })]), user('Two'));
  ctx.autoCompress('c', '', 0, 0);
  assert.equal(chat.compressions.length, 1);
  assert.ok(!chat.messages[1].content.some((p) => p.aside));
});

test('retrieve_output gives an output back whole, in pages, from a placeholder or a compressed block', async () => {
  const output = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
  const together = [
    call('read_file', { path: 'a.ts' }, { step: 'same', output, aside: true }),
    call('read_file', { path: 'b.ts' }, { step: 'same', output: 'bee' }),
    call('read_file', { path: 'c.ts' }, { step: 'same', output, aside: true }),
  ];
  start(user('One'), { ...reply(), content: together }, user('Two'), reply(['', call('list_files', {}, { output: 'files' })]));
  assert.ok((await outputs())[2].includes('retrieve_output, ref m2, call 3.'));
  assert.throws(() => ctx.retrieveOutput(scope(), { ref: 'm2' }, 1000), /3 calls[\s\S]*2\. read_file b\.ts \(3 characters\)/);
  assert.throws(() => ctx.retrieveOutput(scope(), { ref: 'm1' }, 1000), /is a message/);
  assert.throws(() => ctx.retrieveOutput(scope(), { ref: 'm9' }, 1000), /Unknown ref/);
  assert.throws(() => ctx.retrieveOutput(scope(), { ref: 'm2', call: 2, offset: 50 }, 1000), /ends at character 3/);

  ctx.compress(scope(), [{ from: 'm1', to: 'm2', summary: 'A summary that is long enough to stand in.' }]);
  let got = '';
  for (let offset = 0; offset != null; ) {
    const page = ctx.retrieveOutput(scope(), { ref: 'm2', call: 3, offset }, 9000);
    const next = page.match(/pass offset=(\d+)/);
    got += page.slice(page.indexOf('\n') + 1);
    offset = next ? Number(next[1]) : null;
  }
  assert.equal(got, output);

  const last = chat.messages.at(-1);
  assert.throws(() => ctx.retrieveOutput(scope(last.id, last.content[0].step), { ref: 'm4' }, 1000), /current step/);
});

const nudge = (notes, budget = 100_000) => ctx.compressionNudge(ctx.historyUnits(chat), chat.compressions, notes, budget);
const read = (path, chars) => ['', call('read_file', { path }, { output: 'x'.repeat(chars) })];

test('once the history has grown, the largest older stretches are named, and only then', () => {
  start(user('One'), reply(read('small.ts', 1000), read('big.ts', 40_000), read('new-1.ts', 9000), read('new-2.ts', 9000), read('new-3.ts', 9000)));
  assert.equal(nudge(undefined, 200_000), null, 'not grown enough for a bigger budget');
  const text = nudge();
  assert.match(text, /^The history grew by ~17K tokens/);
  assert.match(text, /- m2–m3 ~10K tokens \(largest: read_file big\.ts\)/);
  assert.ok(!text.includes('new-') && !text.includes('m4'), 'the newest steps are still in use');

  // Told once, it waits for as much growth again.
  const units = ctx.historyUnits(chat);
  const notes = { [units.at(-1).key]: { text: 'note', nudged: true } };
  assert.ok(nudge(notes), 'the note being written now doesn’t count');
  chat.messages = [...chat.messages, user('Two'), reply(read('more.ts', 9000))];
  assert.equal(nudge(notes), null);
  chat.messages = [...chat.messages, user('Three'), reply(...Array.from({ length: 6 }, (_, i) => read(`later-${i}.ts`, 12_000)))];
  assert.match(nudge(notes), /big\.ts[\s\S]*later-/);
});

test('after the model compresses, it is left alone until the history grows again', () => {
  const steps = Array.from({ length: 10 }, (_, i) => read(`${i}.ts`, 12_000));
  start(user('One'), reply(...steps, ['', call('compress', {}, { output: 'Compressed' })]));
  assert.equal(nudge(), null);
  const failed = chat.messages[1].content.at(-1);
  chat.messages = [chat.messages[0], { ...chat.messages[1], content: chat.messages[1].content.map((p) => (p === failed ? { ...p, status: 'error' } : p)) }];
  assert.ok(nudge(), 'a failed call freed nothing');
});

test('suggested stretches can be compressed as they are named', () => {
  start(user('One'), reply(...Array.from({ length: 8 }, (_, i) => read(`a${i}.ts`, 12_000))), user('Two'), reply(['Closing words', call('skill_view', {}, { output: 's'.repeat(30_000) })], ...Array.from({ length: 8 }, (_, i) => read(`b${i}.ts`, 12_000))));
  const units = ctx.unitsOf(chat.messages);
  chat.compressions = [{ id: 'b1', start: units[2].key, end: units[3].key, summary: 'An earlier block', createdAt: 0 }];
  const ranges = [...nudge().matchAll(/^- (m\d+)(?:–(m\d+))? /gm)].map(([, from, to = from]) => ({ from, to, summary: 'A summary that is long enough to stand in.' }));
  assert.equal(ranges.length, 3);
  ctx.compress(scope(), ranges);
  assert.equal(chat.compressions.length, 4, 'none straddles the block that was there');
  assert.ok(ranges.every((r) => r.from !== 'm11'), 'skill instructions stay');
});

test('read_file gives the lines asked for as far as the budget allows, and says when it stops short', () => {
  const text = load('tools/text.ts', {});
  const file = Array.from({ length: 1000 }, (_, i) => `${i + 1} ${'y'.repeat(45)}`).join('\r\n');
  const lines = (body) => body.split('\n\n[')[0].split('\n').length;
  assert.equal(lines(text.readLines(file, { limit: 1010 }, 500_000)), 1000);
  assert.ok(!text.readLines(file, { limit: 1010 }, 500_000).includes('read on'));
  const small = text.readLines(file, { limit: 1010 }, 32_000);
  assert.ok(small.length <= 30_000);
  assert.match(small, new RegExp(`\\[Lines 1-${lines(small)} of 1000; stopped at the 30K-character limit for one read\\. Pass offset=${lines(small) + 1} to read on\\.\\]$`));
  assert.equal(text.readLines(file, {}, 500_000), small, 'the default page stays as it was');
  assert.match(text.readLines(file, { offset: 5, limit: 10 }, 500_000), /\[Lines 5-14 of 1000\. Pass offset=15 to read on\.\]$/);
  assert.equal(text.pageChars(undefined), 30_000);
  assert.equal(text.pageChars(1_000_000), 60_000);
});
