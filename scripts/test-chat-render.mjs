// Chat rendering: what a streamed token costs, and the answers the bubble and the subagent rows show.
//
// These run the app's own modules under Node (no bundler, no node_modules): the modules under test
// are the pure logic the chat screen renders from, so the hook in scripts/ts-ext-hook.mjs resolves
// their extensionless imports and Node strips the types itself.
//
//   node --test scripts/test-chat-render.mjs
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveTs } from './ts-ext-hook.mjs';

registerHooks({ resolve: resolveTs });

const { createMessageRows, liveMessage } = await import('../src/lib/messageList.ts');
const { buildAgentGroups, createAgentCache } = await import('../src/lib/agentGroups.ts');
const { foldParts, segmentsOf, streamedSegments, streamedSites, streamedTagged } = await import('../src/lib/streamParts.ts');
const { splitNotes } = await import('../src/lib/notes.ts');
const { sitesOf } = await import('../src/lib/sources.ts');

// ---- parts and messages ------------------------------------------------------------------------

const text = (t, at = 0) => ({ type: 'text', text: t, at });
const thought = (t, ms) => ({ type: 'thought', text: t, ms });
const call = (id, name = 'read_file', extra = {}) => ({ type: 'tool', id, name, status: 'done', input: {}, ...extra });
const note = (n, a) => `<note>${n}</note>${a}`;

/** A reply's content with its last text part grown to `soFar` — one flush of a streaming reply. */
function streaming(content, soFar) {
  const last = content[content.length - 1];
  return [...content.slice(0, -1), { ...last, text: soFar }];
}

const message = (id, role, content, status = 'done') => ({ id, role, content, status, createdAt: 0 });

/** agentTree from lib/subagents, in JS: the spawn_agent calls in a list of parts, with their own under them. */
function agentTree(content, base) {
  return content.flatMap((p) => {
    if (p.type !== 'tool' || p.name !== 'spawn_agent' || !p.agent) return [];
    const key = `${base}/${p.id}`;
    return [{ key, part: p, children: agentTree(p.agent.content ?? [], key) }];
  });
}

const spawned = (id, description = 'do a thing', children = []) =>
  call(id, 'spawn_agent', { status: 'running', input: { description }, agent: { status: 'running', description, content: children, startedAt: 0 } });

// ---- the list's rows ---------------------------------------------------------------------------

/** A message with its last text part grown to `soFar` — one flush of a streaming reply. */
const grow = (m, soFar) => {
  const parts = m.content;
  return { ...m, content: [...parts.slice(0, -1), { ...parts[parts.length - 1], text: soFar }] };
};

test('a streamed token leaves the list\'s rows alone, so only the live bubble renders', () => {
  const rows = createMessageRows();
  const done = message('u1', 'user', [text('hi')]);
  const live = message('a1', 'assistant', [text('start')], 'streaming');
  const base = [done, live];

  assert.deepEqual(rows(base), base);
  for (const soFar of ['sta', 'start ', 'start ing', 'start ing now']) {
    const next = [done, grow(live, soFar)];
    // A new array from the store, and the rows handed back are the very same array as before.
    assert.notEqual(next, base);
    assert.equal(rows(next), rows(base));
    assert.equal(rows(next).at(-1).content[0].text, 'start', 'the row keeps its first snapshot; the bubble reads the live one itself');
  }
});

test('the rows change when a message that isn\'t the live one does, or when the reply ends', () => {
  const rows = createMessageRows();
  const streamingChat = [message('u1', 'user', [text('hi')]), message('a1', 'assistant', [text('go')], 'streaming')];
  rows(streamingChat);

  const olderEdited = [{ ...streamingChat[0], content: [text('hi there')] }, streamingChat[1]];
  assert.notEqual(rows(olderEdited), rows(streamingChat), 'a background job finishing in an older message must show');

  const finished = [...streamingChat.slice(0, -1), message('a1', 'assistant', [text('go done')], 'done')];
  assert.equal(rows(finished), finished, 'the finished reply is the row now');
});

test('liveMessage follows only its own reply', () => {
  const row = message('a1', 'assistant', [text('go')], 'streaming');
  const live = message('a1', 'assistant', [text('going')], 'streaming');
  assert.equal(liveMessage(row, live), live);
  assert.equal(liveMessage(row, message('a2', 'assistant', [text('other')], 'streaming')), row);
  const over = message('a1', 'assistant', [text('went')], 'done');
  assert.equal(liveMessage(over, live), over, 'a row that is no longer streaming keeps its own snapshot');
});

// ---- a chat's subagent rows ---------------------------------------------------------------------

test('the subagent rows list every reply that started agents, newest reply first, numbered as the replies', () => {
  const chat = [
    message('u1', 'user', [text('go')]),
    message('a1', 'assistant', [spawned('s1', 'first')]),
    message('u2', 'user', [text('more')]),
    message('a2', 'assistant', [call('t1'), spawned('s2', 'second', [spawned('s3', 'nested')])]),
  ];
  const groups = buildAgentGroups(chat, (m) => agentTree(m.content, m.id), createAgentCache());
  assert.deepEqual(
    groups.map((g) => [g.messageId, g.index, g.nodes.map((n) => n.key)]),
    [
      ['a2', 2, ['a2/s2']],
      ['a1', 1, ['a1/s1']],
    ]
  );
  assert.equal(groups[0].nodes[0].children.length, 1, 'a subagent\'s own subagents hang under it');
});

test('a streamed token rebuilds no message that did not change, and no re-render follows', () => {
  const agents = [
    message('u1', 'user', [text('go')]),
    message('a1', 'assistant', [spawned('s1'), spawned('s2')]),
    message('a2', 'assistant', [spawned('s3'), spawned('s4')]),
  ];
  // The reply being written: an ordinary answer, with no agents in it at all.
  const tail = message('a3', 'assistant', [text('well')], 'streaming');
  const cache = createAgentCache();

  let built = 0;
  const builtIds = [];
  const count = (m) => {
    built++;
    builtIds.push(m.id);
    return agentTree(m.content, m.id);
  };

  let groups = buildAgentGroups([...agents, tail], count, cache);
  assert.equal(built, agents.filter((m) => m.role === 'assistant').length + 1, 'every reply is read the first time');

  for (const soFar of ['well', 'well ,', 'well , y', 'well , you see', 'well , you see the thing']) {
    built = 0;
    builtIds.length = 0;
    const next = [...agents, { ...tail, content: [text(soFar)], createdAt: soFar.length }];
    const again = buildAgentGroups(next, count, cache);
    // Only the message that is new gets its tree built; the answer's own agents (none) are cheap.
    assert.equal(built, 1, `a token rebuilt ${built} trees: ${builtIds.join(',')}`);
    // And the list is the same object, so a viewer of it is not re-rendered by the token.
    assert.equal(again, groups);
  }
});

test('a subagent starting, or one of its calls landing, does change the rows', () => {
  const cache = createAgentCache();
  const tree = (m) => agentTree(m.content, m.id);
  const chat = [message('a1', 'assistant', [spawned('s1')])];
  assert.equal(buildAgentGroups(chat, tree, cache).length, 1);

  const more = [message('a1', 'assistant', [spawned('s1'), spawned('s2', 'second')])];
  const second = buildAgentGroups(more, tree, cache);
  assert.equal(second[0].nodes.length, 2, 'the new agent shows up');
  assert.notEqual(second[0].nodes, buildAgentGroups(chat, tree, cache)[0].nodes);

  const none = [message('a1', 'assistant', [call('t1')])];
  assert.deepEqual(buildAgentGroups(none, tree, cache), []);
});

// ---- what a reply is made of --------------------------------------------------------------------

/** A long agentic reply: thoughts, calls and steps, ending in the text being streamed. */
function longReply(parts = 240) {
  const content = [];
  for (let i = 0; i < parts; i++) {
    const kind = i % 3;
    if (kind === 0) content.push(thought(`thinking about step ${i}, which takes a little while to write out`, i * 30));
    else if (kind === 1) content.push(call(`t${i}`, i % 6 === 1 ? 'web_search' : 'read_file', { durationMs: 12, ...(i % 6 === 1 ? { sources: [{ url: `https://site${i}.example/a`, title: `S${i}` }] } : {}) }));
    else content.push(text(note(`glancing at step ${i}`, ` the answer for step ${i} goes on for a while too. `)));
  }
  content.push(text(''));
  return content;
}

test('streamedSegments answers what segmentsOf answers, at every point of a reply', () => {
  const full = longReply(60);
  for (let n = 1; n <= full.length; n++) {
    const grown = [...full.slice(0, n - 1), { ...full[n - 1], text: full[n - 1].text + ' and more' }];
    assert.deepEqual(streamedSegments(grown), segmentsOf(grown), `after ${n} parts`);
  }
});

test('streamedTagged answers what reading every segment answers, at every point of a reply', () => {
  const asBefore = (content) => segmentsOf(content).some((s) => s.kind === 'text' && splitNotes(s.text).some((p) => p.note));
  const full = longReply(40);
  for (let n = 1; n <= full.length; n++) {
    const grown = [...full.slice(0, n - 1), { ...full[n - 1], text: full[n - 1].text + ' tail' }];
    assert.equal(streamedTagged(streamedSegments(grown)), asBefore(grown), `after ${n} parts`);
  }
  // And it says no for a reply that never marks its notes.
  const plain = [thought('hmm'), call('t1'), text('just the answer, no marks at all'), text('')];
  assert.equal(streamedTagged(streamedSegments(plain)), false);
  assert.equal(streamedTagged(streamedSegments(plain.map((p) => (p.type === 'text' ? { ...p, text: note('a note', p.text) } : p)))), true);
});

test('streamedSites answers what sitesOf answers, at every point of a reply', () => {
  const full = longReply(30);
  for (let n = 1; n <= full.length; n++) {
    const grown = [...full.slice(0, n - 1), { ...full[n - 1], text: full[n - 1].text + '.' }];
    assert.deepEqual(streamedSites(grown), sitesOf(grown), `after ${n} parts`);
  }
});

// ---- the cost of a token ------------------------------------------------------------------------

const ms = (t) => `${t.toFixed(2)} ms`;

test('streamed note detection matches a full scan throughout a long reply', () => {
  const content = longReply();
  const FLUSHES = 200;

  // What it costs each flush to work out what the reply is: the whole reply re-read, as before.
  const parts = Array.from({ length: FLUSHES }, (_, i) => streaming(content, 'The answer is coming, one token at a time. '.repeat(1) + 'x'.repeat(i)));
  const beforeStart = performance.now();
  let taggedSeen = 0;
  for (const c of parts) {
    const segments = segmentsOf(c);
    taggedSeen += segments.some((s) => s.kind === 'text' && splitNotes(s.text).some((p) => p.note)) ? 1 : 0;
    segments.filter((s) => s.kind === 'tool').length;
  }
  const before = performance.now() - beforeStart;

  // The same answers, folded from the parts as they arrive.
  let foldedSeen = 0;
  const afterStart = performance.now();
  for (const c of parts) {
    const segments = streamedSegments(c);
    foldedSeen += streamedTagged(segments) ? 1 : 0;
    segments.filter((s) => s.kind === 'tool').length;
  }
  const after = performance.now() - afterStart;
  assert.ok(taggedSeen > 0, 'the replies are marked, so the fold has something to find');

  console.log(`  reply of ${content.length} parts, ${FLUSHES} tokens: re-read ${ms(before)} (${ms(before / FLUSHES)}/token), folded ${ms(after)} (${ms(after / FLUSHES)}/token)`);
  assert.equal(foldedSeen, taggedSeen);
});

test('a streamed token costs a chat of subagent rows one message, not the whole chat', () => {
  const FLUSHES = 120;
  // A long chat that started agents, with an ordinary answer streaming at the end of it.
  const chat = [];
  for (let i = 0; i < 120; i++) {
    chat.push(message(`u${i}`, 'user', [text(`question ${i}`)]));
    chat.push(message(`a${i}`, 'assistant', [thought(`mull ${i}`), spawned(`s${i}`), call(`t${i}`), text(`answer ${i}`)]));
  }
  const tail = message('a-live', 'assistant', [text('')], 'streaming');
  const frames = Array.from({ length: FLUSHES }, (_, i) => [...chat, { ...tail, content: [text('working'.repeat(i))] }]);

  const beforeStart = performance.now();
  for (const c of frames) {
    const groups = [];
    let index = 0;
    for (const m of c) {
      if (m.role !== 'assistant') continue;
      index++;
      const nodes = agentTree(m.content, m.id);
      if (nodes.length) groups.push({ messageId: m.id, index, nodes });
    }
    groups.reverse();
  }
  const before = performance.now() - beforeStart;

  const cache = createAgentCache();
  const afterStart = performance.now();
  let last, builds = 0;
  for (const c of frames) {
    const next = buildAgentGroups(c, (m) => { builds++; return agentTree(m.content, m.id); }, cache);
    if (last) assert.equal(next, last, 'nothing about the agents changed, so it is the same list');
    last = next;
  }
  const after = performance.now() - afterStart;

  console.log(`  chat of ${chat.length} messages with agents, ${FLUSHES} tokens: whole chat ${ms(before)} (${ms(before / FLUSHES)}/token), cached ${ms(after)} (${ms(after / FLUSHES)}/token)`);
  assert.equal(builds, chat.length / 2 + FLUSHES, 'one tree per settled reply plus one per token');
});

test('a growing reply keeps one prefix snapshot, not one per part, and survives forks', () => {
  const cache = new Map();
  const fold = (parts) => foldParts(parts, cache, () => [], (s) => s.slice(), (s, p) => s.push(p.text));
  const parts = [];
  for (let i = 0; i < 500; i++) {
    parts.push(text(String(i)));
    assert.equal(fold(parts.slice()).length, i + 1);
  }
  assert.equal(cache.size, 1);
  const fork = [parts[0], text('changed'), ...parts.slice(2)];
  for (const branch of [fork, parts.slice(0, 12), parts, fork]) {
    assert.deepEqual(fold(branch), branch.map((p) => p.text));
  }
  assert.equal(cache.size, 1);
});
