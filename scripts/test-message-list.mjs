import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(source, bindings = {}) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('exports', ...Object.keys(bindings), outputText)(exports, ...Object.values(bindings));
  return exports;
}

const { createLiveMessage, createMessageRows, liveMessage } = load(readFileSync(new URL('../src/lib/messageList.ts', import.meta.url), 'utf8'));
const user = { id: 'user', role: 'user', status: 'done' };
const reply = { id: 'reply', role: 'assistant', status: 'streaming' };

test('a growing reply supplies fresh bubble data without replacing the list snapshot', () => {
  const select = createMessageRows();
  const rows = select([user, reply]);
  for (let i = 0; i < 500; i++) {
    const tail = { ...reply, content: [{ type: i % 2 ? 'tool' : 'text', value: i }] };
    const input = [user, tail];
    assert.equal(select(input), rows);
    assert.equal(select(input), rows);
    assert.equal(liveMessage(rows.at(-1), tail), tail);
    assert.equal(liveMessage(rows[0], tail), user);
  }
});

test('earlier updates, new turns, switches, errors and completion reach the list', () => {
  for (const next of [
    [{ ...user, edited: true }, reply], [user, reply, user], [user, { ...reply, id: 'another' }],
    [user, { ...reply, status: 'done' }], [user, { ...reply, status: 'error' }], [user], [],
  ]) {
    const select = createMessageRows();
    select([user, reply]);
    assert.equal(select(next), next);
    assert.equal(select(undefined).length, 0);
  }
  assert.equal(liveMessage(reply, { ...reply, id: 'placeholder' }), reply);
  assert.equal(liveMessage(reply, undefined), reply);
});

// Exercise the store's selector without initialising persistence or loading native modules.
const store = readFileSync(new URL('../src/store/chats.ts', import.meta.url), 'utf8');
const selector = store.slice(store.indexOf('function chatListSelector('), store.indexOf('export function useChatList('));
const { chatListSelector } = load(`export ${selector}`, {
  messageCount: (c) => c.messages.length,
  isWorking: (c) => c.messages.at(-1)?.status === 'streaming',
  chatWaiting: (c) => c.waiting,
});

test('sidebar ignores tokens and unrelated projects, not metadata, ordering or removal', () => {
  const a = { id: 'a', projectId: 'p', messages: [reply] };
  const b = { id: 'b', messages: [user] };
  const select = chatListSelector();
  const original = select({ conversations: { a, b } });
  const changed = { ...a, messages: [{ ...reply, content: ['new'] }] };
  assert.equal(select({ conversations: { a: changed, b } }), original);
  const project = chatListSelector('p');
  const scoped = project({ conversations: { a, b } });
  assert.equal(project({ conversations: { a } }), scoped);
  for (const list of [select, project]) {
    let previous = list({ conversations: { a, b } });
    for (const waiting of ['ask', 'plan', 'confirm', undefined]) {
      const next = list({ conversations: { a: { ...a, waiting }, b } });
      assert.notEqual(next, previous);
      assert.equal(list({ conversations: { a: { ...changed, waiting }, b } }), next);
      previous = next;
    }
  }
  assert.deepEqual(project({ conversations: { b } }), []);
  for (const patch of [
    { title: 'new' }, { pinnedAt: 1 }, { archivedAt: 1 }, { unread: true }, { updatedAt: 1 },
    { sync: { off: true } }, { projectId: 'q' }, { messages: [user, reply] }, { messages: [user] },
  ]) {
    const before = select({ conversations: { a, b } });
    const after = select({ conversations: { a: { ...a, ...patch }, b } });
    assert.notEqual(after, before);
    assert.deepEqual(before, original);
  }
  assert.notDeepEqual(select({ conversations: { b, a } }), original);
  assert.deepEqual(select({ conversations: { a } }), scoped);
  assert.deepEqual(select({ conversations: {} }), []);
});

test('a covered reply holds still, then catches up, and always takes in its end', () => {
  const live = createLiveMessage();
  const one = { ...reply, content: ['one'] };
  const two = { ...reply, content: ['one', 'two'] };
  assert.equal(live(reply, one, false), one);
  assert.equal(live(reply, two, true), one);
  assert.equal(live(reply, two, false), two);
  const ended = { ...two, status: 'done' };
  assert.equal(live(ended, ended, true), ended);
});
