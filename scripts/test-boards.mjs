import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

// Checks the task board store (src/store/boards.ts) and the board helpers (src/lib/board/index.ts):
// ordering, moves, deletes, merging two devices' versions, and how a task chat moves its card.
// Run: node --test scripts/test-boards.mjs

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');
const { create } = nodeRequire('zustand');
const middleware = nodeRequire('zustand/middleware');

function load(file, stubs = {}) {
  const source = readFileSync(path.join(root, 'src', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const memory = new Map();
const storage = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => void memory.set(k, v),
  removeItem: (k) => void memory.delete(k),
};
let n = 0;
const deleted = [];
const store = load('store/boards.ts', {
  zustand: { create },
  'zustand/middleware': middleware,
  '@/lib/attachments': { deleteAttachment: (f) => void deleted.push(f) },
  '@/lib/mirror': { mirror: () => {} },
  '@/lib/storage': { jsonFileStorage: storage, uid: () => `task${String(++n).padStart(4, '0')}` },
});
const { useBoards, columnTasks, mergeBoards } = store;

const chats = create(() => ({ conversations: {} }));
const settings = create(() => ({
  endpoints: [
    { id: 'e1', name: 'OpenAI', models: ['gpt-5', 'shared-model'] },
    { id: 'e2', name: 'Local', models: ['qwen3-8b', 'shared-model'] },
  ],
}));
const resolveTaskModel = (endpoints, ref) => {
  const e = ref && endpoints.find((x) => x.id === ref.endpointId);
  return e?.models.includes(ref.model) ? { endpoint: e, model: ref.model } : null;
};
const board = load('lib/board/index.ts', {
  '@/lib/modelNames': { friendlyModelName: (m) => (m === 'gpt-5' ? 'GPT-5' : m) },
  '@/store/settings': { useSettings: settings, resolveTaskModel },
  '@/lib/planning': { goalActive: (g) => !!g && !g.paused },
  '@/store/boards': store,
  '@/store/chats': {
    useChats: chats,
    messageText: (m) => m.content.map((p) => p.text ?? '').join(''),
  },
});

const K = 'project:p1';
const titles = (col) => columnTasks(useBoards.getState().boards[K], col).map((t) => t.title);

test('adds tasks at the bottom of their column', () => {
  const s = useBoards.getState();
  s.addTask(K, { title: 'A', by: 'user' });
  s.addTask(K, { title: 'B', by: 'user', column: 'ready' });
  s.addTask(K, { title: 'C', by: 'agent', column: 'ready', notes: '  ctx  ' });
  assert.deepEqual(titles('backlog'), ['A']);
  assert.deepEqual(titles('ready'), ['B', 'C']);
  const c = Object.values(useBoards.getState().boards[K].tasks).find((t) => t.title === 'C');
  assert.equal(c.notes, 'ctx');
});

test('moves between columns and within one', () => {
  const s = useBoards.getState();
  const a = Object.values(s.boards[K].tasks).find((t) => t.title === 'A');
  s.moveTask(K, a.id, 'ready', 0);
  assert.deepEqual(titles('ready'), ['A', 'B', 'C']);
  assert.deepEqual(titles('backlog'), []);
  s.moveTask(K, a.id, 'ready', 2);
  assert.deepEqual(titles('ready'), ['B', 'C', 'A']);
  s.moveTask(K, a.id, 'ready');
  assert.deepEqual(titles('ready'), ['B', 'C', 'A']);
});

test('update clears fields given empty, keeps the title', () => {
  const s = useBoards.getState();
  const c = Object.values(s.boards[K].tasks).find((t) => t.title === 'C');
  s.updateTask(K, c.id, { notes: '', title: '' });
  const after = useBoards.getState().boards[K].tasks[c.id];
  assert.equal(after.title, 'C');
  assert.equal('notes' in after, false);
});

test('delete leaves a tombstone that wins a merge over an older copy', () => {
  const before = structuredClone(useBoards.getState().boards[K]);
  const b = Object.values(before.tasks).find((t) => t.title === 'B');
  useBoards.getState().deleteTask(K, b.id);
  const here = useBoards.getState().boards[K];
  assert.ok(here.deleted[b.id]);
  const merged = mergeBoards(here, before, 'here');
  assert.equal(b.id in merged.tasks, false);
  const mergedOther = mergeBoards(before, here, 'there');
  assert.equal(b.id in mergedOther.tasks, false);
});

test('merge keeps each task from the side that changed it last, and both sides\u2019 new tasks', () => {
  const base = structuredClone(useBoards.getState().boards[K]);
  const a = Object.values(base.tasks).find((t) => t.title === 'A');
  const there = structuredClone(base);
  there.tasks[a.id] = { ...a, column: 'done', updatedAt: a.updatedAt + 1000 };
  there.tasks.zz = { ...a, id: 'zz', title: 'From there', updatedAt: a.updatedAt + 5 };
  there.updatedAt = base.updatedAt + 1000;
  const here = structuredClone(base);
  here.tasks.yy = { ...a, id: 'yy', title: 'From here', updatedAt: a.updatedAt + 7 };
  here.autoStart = 'dev-here';
  const merged = mergeBoards(here, there, 'there');
  assert.equal(merged.tasks[a.id].column, 'done');
  assert.ok(merged.tasks.zz && merged.tasks.yy);
  // Settings come from the newer side.
  assert.equal(merged.autoStart, undefined);
});

test('board keys: a card chat works on its card\u2019s board; others on their project\u2019s or their own', () => {
  chats.setState({
    conversations: {
      c1: { id: 'c1', projectId: 'p1', messages: [] },
      c2: { id: 'c2', messages: [] },
      c3: { id: 'c3', task: { board: 'chat:c2', taskId: 'x' }, messages: [] },
    },
  });
  assert.equal(board.boardKeyOf('c1'), 'project:p1');
  assert.equal(board.boardKeyOf('c2'), 'chat:c2');
  assert.equal(board.boardKeyOf('c3'), 'chat:c2');
  assert.equal(board.boardProject('project:p1'), 'p1');
  assert.equal(board.boardProject('chat:c2'), undefined);
});

test('a card chat that stops moves its card to Review with its last reply; not while a goal keeps it going', () => {
  const s = useBoards.getState();
  const id = s.addTask(K, { title: 'Do it', by: 'user', column: 'ready' });
  s.updateTask(K, id, { chatId: 'w1' });
  s.moveTask(K, id, 'progress');
  chats.setState({
    conversations: {
      w1: {
        id: 'w1',
        projectId: 'p1',
        task: { board: K, taskId: id },
        goal: { text: 'Do it', setAt: 0, turns: 0 },
        messages: [{ role: 'assistant', content: [{ type: 'text', text: 'All done: changed x.ts' }] }],
      },
    },
  });
  board.taskReplyEnded('w1');
  assert.equal(useBoards.getState().boards[K].tasks[id].column, 'progress');
  chats.setState((st) => ({ conversations: { w1: { ...st.conversations.w1, goal: undefined } } }));
  board.taskReplyEnded('w1');
  const t = useBoards.getState().boards[K].tasks[id];
  assert.equal(t.column, 'review');
  assert.equal(t.result, 'All done: changed x.ts');
  assert.equal(titles('review')[0], 'Do it');
});

test('goal_done not achieved sends the card back to Backlog with why', () => {
  const s = useBoards.getState();
  const id = s.addTask(K, { title: 'Blocked one', by: 'user', column: 'ready' });
  s.updateTask(K, id, { chatId: 'w2' });
  s.moveTask(K, id, 'progress');
  chats.setState({ conversations: { w2: { id: 'w2', projectId: 'p1', task: { board: K, taskId: id }, messages: [] } } });
  board.taskGoalDone('w2', 'Needs an API key', false);
  const t = useBoards.getState().boards[K].tasks[id];
  assert.equal(t.column, 'backlog');
  assert.equal(t.chatId, undefined);
  assert.match(t.notes, /Needs an API key/);
});

test('a deleted chat lets go of its card, which goes back to Ready, and its own board goes', () => {
  const s = useBoards.getState();
  const id = s.addTask(K, { title: 'Orphan', by: 'user', column: 'ready' });
  s.updateTask(K, id, { chatId: 'gone' });
  s.moveTask(K, id, 'progress');
  s.addTask('chat:gone', { title: 'own', by: 'user' });
  board.chatsRemoved(['gone']);
  const t = useBoards.getState().boards[K].tasks[id];
  assert.equal(t.column, 'ready');
  assert.equal(t.chatId, undefined);
  assert.equal(useBoards.getState().boards['chat:gone'], undefined);
});

test('the board reads as text with short ids, and as a context note line', () => {
  chats.setState({ conversations: { c1: { id: 'c1', projectId: 'p1', messages: [] } } });
  const text = board.boardText(K);
  assert.match(text, /## Ready \(\d+\)/);
  assert.match(text, /\[task\d{4}\] /);
  const note = board.boardNote('c1');
  assert.match(note, /^Task board \(shared by the project’s chats/);
  assert.match(note, /- Review: \[task\d{4}\] Do it/);
  const found = board.findTask(K, text.match(/\[(task\d{4})\] Orphan/)[1]);
  assert.equal(found.title, 'Orphan');
});

const image = (file) => ({ type: 'image', file, mimeType: 'image/jpeg' });

test('a task\u2019s images are deleted once nothing on the board uses them', () => {
  const B = 'project:pics';
  const s = useBoards.getState();
  deleted.length = 0;
  const id = s.addTask(B, { title: 'Pics', by: 'user', images: [image('a.jpg'), image('b.jpg'), image('c.jpg')] });
  assert.match(board.boardText(B), /images: 3/);
  s.updateTask(B, id, { images: [image('a.jpg'), image('c.jpg')] });
  assert.deepEqual(deleted, ['b.jpg']);
  // Moving and editing keep them.
  s.moveTask(B, id, 'ready');
  s.updateTask(B, id, { title: 'Pictures' });
  assert.deepEqual(deleted, ['b.jpg']);
  // Another device took one off.
  const there = structuredClone(useBoards.getState().boards[B]);
  there.tasks[id].images = [image('a.jpg')];
  s.put(B, there);
  assert.deepEqual(deleted, ['b.jpg', 'c.jpg']);
  s.updateTask(B, id, { images: [] });
  assert.equal('images' in useBoards.getState().boards[B].tasks[id], false);
  s.addTask(B, { title: 'Two', by: 'user', images: [image('d.jpg')] });
  s.removeBoard(B);
  assert.deepEqual(deleted, ['b.jpg', 'c.jpg', 'a.jpg', 'd.jpg']);
});

test('an image\u2019s name can\u2019t lead out of the attachments folder', () => {
  assert.ok(store.isTaskImage(image('a-1.jpg')));
  for (const file of ['../settings.json', 'a/b.jpg', '..', '.x', '', null]) assert.equal(store.isTaskImage(image(file)), false);
  assert.equal(store.isTaskImage(null), false);
});

test('a task keeps its own model: added, cleared, and only a well-formed one', () => {
  const M = 'project:models';
  const s = useBoards.getState();
  const id = s.addTask(M, { title: 'On GPT', by: 'user', model: { endpointId: 'e1', model: 'gpt-5' } });
  assert.deepEqual(useBoards.getState().boards[M].tasks[id].model, { endpointId: 'e1', model: 'gpt-5' });
  assert.match(board.boardText(M), /model: gpt-5\n?/);
  s.updateTask(M, id, { title: 'Still on GPT' });
  assert.equal(useBoards.getState().boards[M].tasks[id].model.model, 'gpt-5');
  s.updateTask(M, id, { model: { endpointId: 'e2', model: 'gone' } });
  assert.match(board.boardText(M), /model: gone \(not set up on this device\)/);
  s.updateTask(M, id, { model: undefined });
  assert.equal('model' in useBoards.getState().boards[M].tasks[id], false);
  const bad = s.addTask(M, { title: 'Bad', by: 'user', model: { endpointId: '', model: 'x' } });
  assert.equal('model' in useBoards.getState().boards[M].tasks[bad], false);
  assert.equal(store.isModelRef({ endpointId: 'e1', model: 'm' }), true);
  assert.equal(store.isModelRef({ endpointId: 1, model: 'm' }), false);
});

test('agents name a task\u2019s model by id, provider/id or friendly name', () => {
  assert.deepEqual(board.resolveModelName('gpt-5'), { endpointId: 'e1', model: 'gpt-5' });
  assert.deepEqual(board.resolveModelName('GPT-5'), { endpointId: 'e1', model: 'gpt-5' });
  assert.deepEqual(board.resolveModelName('Local/shared-model'), { endpointId: 'e2', model: 'shared-model' });
  assert.throws(() => board.resolveModelName('shared-model'), /more than one model/);
  assert.throws(() => board.resolveModelName('nope'), /No model "nope"\. Use one of: gpt-5, OpenAI\/shared-model, qwen3-8b, Local\/shared-model/);
  assert.equal(board.modelKey({ endpointId: 'e2', model: 'shared-model' }), 'Local/shared-model');
});
