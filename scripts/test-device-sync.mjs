// Keeping paired devices in step (src/lib/devices: sync, sources, files, plan, hosted), with the app's
// real stores on two or three devices in one process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import { makeDevice, pair, until, wait } from './devices.mjs';

const store = (d, name) => {
  const m = d.use(`@/store/${name}`);
  return m[`use${name[0].toUpperCase()}${name.slice(1)}`].getState();
};
const chats = (d) => store(d, 'chats').conversations;
const idOf = (d) => d.use('@/store/devices').selfDeviceId();
const sync = (from, to) => from.use('@/lib/devices/sync').syncWith(idOf(to));
const text = (m) => m.content.map((p) => p.text).join('');
const said = (c) => c.messages.map(text);

function say(d, id, prompt, reply) {
  const s = store(d, 'chats');
  s.addMessage(id, { role: 'user', content: [{ type: 'text', text: prompt }], status: 'done' });
  if (reply) s.addMessage(id, { role: 'assistant', content: [{ type: 'text', text: reply }], status: 'done', model: 'm' });
}
function chat(d, prompt = 'hi', reply = 'hello', opts) {
  const id = store(d, 'chats').create('ep', 'm', opts);
  store(d, 'chats').rename(id, prompt);
  say(d, id, prompt, reply);
  return id;
}
/** Two paired devices. */
async function two(access = 'full', options = {}) {
  const [a, b] = [makeDevice('Phone', options.a), makeDevice('PC', options.b)];
  await pair(a, b, access);
  return [a, b];
}
const workspace = (d, key) => new (d.use('@/lib/workspace').Workspace)(key);
function write(d, key, path, content) {
  const ws = workspace(d, key);
  ws.ensureParent(path);
  ws.fileAt(path).writeSync(content);
  d.use('@/lib/workspace').workspaceFilesChanged();
}
const read = (d, key, path) => {
  const f = workspace(d, key).fileAt(path);
  return f.exists ? f.textSync() : null;
};

// ---- Timers the app modules start --------------------------------------------------------------

// The app keeps polls and retries running on their own. A long one that is left running and still
// holds the event loop makes `node --test` print every test and then wait for it for ever, so the last
// test here looks at what is still running. Short waits (the app's own, and `wait` below) drain by
// themselves and are not followed.
const LONG_MS = 2000;
const longTimers = new Map();
for (const [set, clear, kind] of [['setInterval', 'clearInterval', 'interval'], ['setTimeout', 'clearTimeout', 'timeout']]) {
  const real = globalThis[set];
  const gone = globalThis[clear];
  globalThis[set] = (fn, ms = 1, ...rest) => {
    if (kind === 'timeout' && ms < LONG_MS) return real(fn, ms, ...rest);
    const timer = real((...args) => {
      if (kind === 'timeout') longTimers.delete(timer);
      return typeof fn === 'function' ? fn(...args) : undefined;
    }, ms, ...rest);
    longTimers.set(timer, { kind, ms, timer, where: new Error().stack.split('\n').slice(1, 5).join(' <- ') });
    return timer;
  };
  globalThis[clear] = (timer) => {
    longTimers.delete(timer);
    return gone(timer);
  };
}

test('deferred workspace scans keep ordering, limits and share one file mention lookup', async () => {
  const d = makeDevice('Phone');
  const key = 'project:docs';
  write(d, key, 'notes/report.pdf', 'a');
  write(d, key, 'notes/other.txt', 'b');
  const ws = workspace(d, key);
  assert.deepEqual(await ws.walkAsync('notes', 1), ws.walk('notes', 1));
  assert.deepEqual(await ws.walkAsync(), ws.walk());
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await ws.walkAsync('', 10, controller.signal), []);
  const { FileMentions } = d.use('@/lib/fileMentions');
  const blocks = [new FileMentions(ws), new FileMentions(ws)];
  let scans = 0;
  const scan = ws.walkAsync.bind(ws);
  ws.walkAsync = (...args) => { scans++; return scan(...args); };
  for (const block of blocks) assert.equal(block.resolve('report.pdf'), null);
  assert.equal(scans, 0);
  assert.deepEqual(await Promise.all(blocks.map((block) => block.findMissing())), [true, true]);
  assert.equal(scans, 1);
  assert.equal(new FileMentions(ws).resolve('report.pdf'), 'notes/report.pdf');
});

test('a remote workflow needs host trust and keeps running after the phone disconnects', async () => {
  const [phone, pc] = await two();
  const project = { id: 'folder', name: 'Code', folders: { [idOf(pc)]: '/code' }, createdAt: 1, updatedAt: 1 };
  for (const d of [phone, pc]) d.use('@/store/projects').useProjects.setState({ projects: { folder: project } });
  store(pc, 'settings').setActive({ endpointId: 'host', model: 'm' });
  const w = pc.use('@/lib/workflows/library').saveWorkflow({
    id: 'remote', name: 'Check', slug: 'check', projectId: 'folder', inputs: [{ name: 'value' }], updatedAt: 1,
    steps: [{ id: 'one', kind: 'agent', title: 'First', text: '{{inputs.value}}' }, { id: 'two', kind: 'agent', title: 'Next', text: 'Finish' }],
    edges: [{ from: 'one', to: 'two' }],
  });
  store(phone, 'workflows').put(w);
  const { remoteRun, remoteStatus } = phone.use('@/lib/devices/workflowRuns');
  const history = (d) => d.use('@/store/workflows').useFlowHistory.getState();
  const opts = { projectId: 'folder', workflowId: w.id, inputs: { value: 'test input' } };
  const review = await remoteRun(idOf(pc), opts);
  assert.equal(review.status, 'review');
  const pending = history(pc).runs[review.id];
  assert.equal(pending.workspace, '/code');
  assert.equal(pending.endpointId, 'host');
  const { remoteDetails, remoteReview, remoteStop, remoteAnswer } = phone.use('@/lib/devices/workflowRuns');
  const detail = await remoteDetails(idOf(pc), review.id);
  await assert.rejects(remoteReview(idOf(pc), review.id, 'old', true), /no longer current/);
  await assert.rejects(remoteAnswer(idOf(pc), review.id, 'bad', []), /not waiting/);
  assert.equal((await remoteReview(idOf(pc), review.id, detail.run.revision, false)).run.trustOnly, true);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const steps = [];
  pc.use('@/lib/workflows/execute').executeStep = async (_, __, step) => {
    steps.push(step.text);
    await gate;
    return { output: 'host only' };
  };
  const ack = await remoteRun(idOf(pc), opts);
  assert.equal(ack.status, 'running');
  await until(() => steps.length === 1);
  phone.online = false;
  release();
  await until(() => history(pc).runs[ack.id].status === 'done', 'host to finish offline');
  assert.deepEqual(steps, ['test input', 'Finish']);
  assert.deepEqual(history(phone).runs, {});
  phone.online = true;
  const status = await remoteStatus(idOf(pc), ack.id);
  assert.equal(status.status, 'done');
  const { remoteHistory } = phone.use('@/lib/devices/workflowHistory');
  const recent = await remoteHistory(idOf(pc), 'folder');
  assert.equal(recent.find((r) => r.id === ack.id).status, 'done');
  assert.deepEqual(await remoteHistory(idOf(pc)), []);
  assert.ok(!JSON.stringify(recent).includes('host only'));
  assert.ok(!('inputs' in status) && !('logs' in status));
  assert.match(JSON.stringify((await remoteDetails(idOf(pc), ack.id)).run.logs), /host only/);
  assert.equal((await remoteStop(idOf(pc), ack.id)).run.status, 'done');
  store(phone, 'workflows').put({ ...w, name: 'Changed' });
  await assert.rejects(remoteRun(idOf(pc), opts), /versions differ/);
  assert.equal(Object.keys(history(pc).runs).length, 2);
});

test('paired snapshot retry runs only failed steps on the host', async () => {
  const [phone, pc] = await two();
  store(pc, 'settings').setActive({ endpointId: 'host', model: 'm' });
  const w = pc.use('@/lib/workflows/library').saveWorkflow({
    id: 'resume', name: 'Resume', slug: 'resume', inputs: [], updatedAt: 1,
    steps: [{ id: 'one', kind: 'agent', title: 'First', text: 'first' }, { id: 'two', kind: 'agent', title: 'Next', text: 'next' }],
    edges: [{ from: 'one', to: 'two' }],
  });
  store(phone, 'workflows').put(w);
  const { remoteRun, remoteRetry, remoteReview } = phone.use('@/lib/devices/workflowRuns');
  const host = idOf(pc);
  const run = (id) => pc.use('@/store/workflows').useFlowHistory.getState().runs[id];
  const steps = [];
  pc.use('@/lib/workflows/execute').executeStep = async (_, __, step) => {
    steps.push(step.text);
    if (steps.length === 2) throw Error('interrupted');
    return { output: 'ok' };
  };
  const { id } = await remoteRun(host, { workflowId: w.id, inputs: {} });
  await assert.rejects(remoteRetry(host, id), /Cannot retry/);
  await remoteReview(host, id, run(id).revision, true);
  await until(() => run(id).status === 'error', 'first failure');
  const next = await remoteRetry(host, id);
  phone.online = false;
  await until(() => run(next.id).status === 'done', 'host retry');
  assert.equal(next.chatId, run(id).chatId);
  assert.deepEqual(steps, ['first', 'next', 'next']);
});

test('paired board starts only the current card on the project owner', async () => {
  const [phone, pc] = await two();
  const project = { id: 'folder', name: 'Code', folders: { [idOf(pc)]: '/code' }, createdAt: 1, updatedAt: 1 };
  pc.use('@/store/projects').useProjects.setState({ projects: { folder: project } });
  const key = 'project:folder';
  const id = store(pc, 'boards').addTask(key, { title: 'Build', by: 'user' });
  const calls = [];
  pc.use('@/lib/chat').startTask = (...args) => { calls.push(args); return 'created'; };
  const { startHostTask } = phone.use('@/lib/devices/hosted');
  await assert.rejects(startHostTask(idOf(pc), key, id, -1), /Task changed/);
  await startHostTask(idOf(pc), key, id, store(pc, 'boards').boards[key].tasks[id].updatedAt);
  assert.deepEqual(calls, [[key, id]]);
});

test('sync-only devices cannot start or inspect hosted workflows', async () => {
  const [a, b] = await two('sync');
  const { RemoteDevice } = a.use('@/lib/devices/client');
  const client = new RemoteDevice(store(a, 'devices').devices.find((d) => d.id === idOf(b)));
  for (const method of ['workspace.change', 'workflow.retry', 'board.start', 'workflow.details', 'workflow.stop', 'workflow.answer', 'workflow.review', 'workflow.start', 'workflow.status', 'workflow.history', 'workspace.list', 'workspace.read', 'workspace.write', 'turn.branch']) await assert.rejects(client.app(method, {}), /only syncs/);
});

test('workflow definitions sync without run logs or approval', async () => {
  const [a,b] = await two();
  const w = a.use('@/lib/workflows/template').releaseTemplate('release');
  store(a,'workflows').put({...w,updatedAt:Date.now()});
  a.use('@/store/workflows').useFlowHistory.setState({trusted:{local:true},runs:{example:{id:'example'}}});
  await sync(a,b);
  assert.deepEqual(store(b,'workflows').workflows.release.steps,w.steps);
  const {trusted,runs} = b.use('@/store/workflows').useFlowHistory.getState();
  assert.deepEqual(trusted,{});
  assert.deepEqual(runs,{});
  store(b,'workflows').remove('release');
  await sync(b,a);
  assert.equal(store(a,'workflows').workflows.release,undefined);
});

test('a folder project keeps its chats at home, but shares its workflows and token counts', async () => {
  const [a, b] = await two();
  const project = { id: 'folder', name: 'Code', instructions: '', memory: 'default', createdAt: 1, updatedAt: 1, folders: { [idOf(a)]: '/code' } };
  a.use('@/store/projects').useProjects.setState({ projects: { folder: project } });
  const w = a.use('@/lib/workflows/template').releaseTemplate('release');
  store(a, 'workflows').put({ ...w, projectId: 'folder', updatedAt: Date.now() });
  const id = chat(a);
  store(a, 'chats').moveTo(id, 'folder');
  store(a, 'chats').addMessage(id, { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(400) }], status: 'done', model: 'm' });
  await sync(a, b);
  assert.equal(chats(b)[id], undefined);
  assert.equal(store(b, 'workflows').workflows.release.projectId, 'folder');
  const tokens = (d) => {
    const activity = d.use('@/lib/activity');
    const ledger = d.use('@/store/usageLedger').useUsageLedger.getState().chats;
    return activity.usageEvents(chats(d), () => 'p', ledger).reduce((n, e) => n + activity.tokensOf(e), 0);
  };
  assert.ok(tokens(a) > 0);
  assert.equal(tokens(b), tokens(a));
  // In step: neither side rewrites the other's counts.
  a.requests.length = 0;
  await sync(a, b);
  await sync(b, a);
  assert.equal(a.requests.filter((r) => r.path.endsWith('sync.put') || r.path.endsWith('sync.get')).length, 0);
  store(a, 'chats').remove(id);
  await sync(a, b);
  assert.equal(tokens(b), 0);
});

test('a chat, its changes and its deletion go over, either way', async () => {
  const [a, b] = await two();
  const id = chat(a);
  await sync(a, b);
  assert.deepEqual(said(chats(b)[id]), ['hi', 'hello']);
  say(b, id, 'more', 'sure');
  store(b, 'chats').rename(id, 'New name');
  await sync(a, b);
  assert.deepEqual(said(chats(a)[id]), ['hi', 'hello', 'more', 'sure']);
  assert.equal(chats(a)[id].title, 'New name');
  store(a, 'chats').remove(id);
  await sync(b, a);
  assert.equal(chats(b)[id], undefined);
  await sync(a, b);
  assert.deepEqual([chats(a)[id], chats(b)[id]], [undefined, undefined]);
});

test('requests during commit share one follow-up that sends the last edit', async () => {
  const [a, b] = await two();
  const id = chat(a);
  const pending = [];
  a.tamper = ({ path }) => {
    if (!path.endsWith('sync.commit')) return;
    a.tamper = undefined;
    say(a, id, 'late');
    pending.push(sync(a, b), sync(a, b));
  };
  await sync(a, b);
  await Promise.all(pending);
  assert.deepEqual(said(chats(b)[id]), ['hi', 'hello', 'late']);
  assert.equal(a.requests.filter((r) => r.path.endsWith('sync.manifest')).length, 2);
});

test('edits between merge batches are never marked as already sent', async () => {
  const [a, b] = await two();
  const ids = Array.from({ length: 9 }, () => chat(a));
  await sync(a, b);
  for (const id of ids) say(a, id, 'phone', 'ok');
  await wait(10);
  for (const id of ids) say(b, id, 'pc', 'sure');
  let batches = 0;
  a.tamper = ({ path }) => {
    if (path.endsWith('sync.get') && ++batches === 2) {
      for (const id of ids) say(a, id, 'late', 'reply');
    }
  };
  await sync(a, b);
  assert.equal(batches, 2);
  await sync(a, b);
  for (const id of ids) {
    assert.deepEqual(said(chats(b)[id]), said(chats(a)[id]));
    assert.ok(said(chats(b)[id]).includes('late'));
  }
});

test('a sync with nothing to do moves nothing', async () => {
  const [a, b] = await two();
  chat(a);
  await sync(a, b);
  await sync(b, a);
  a.requests.length = 0;
  await sync(a, b);
  assert.deepEqual(a.requests.map((r) => r.path.replace('/v1/app/', '')), ['sync.manifest', 'sync.commit']);
});

test('a chat deleted on one side and changed on the other stays', async () => {
  const [a, b] = await two();
  const id = chat(a);
  await sync(a, b);
  store(a, 'chats').remove(id);
  say(b, id, 'wait', 'ok');
  await sync(a, b);
  assert.deepEqual(said(chats(a)[id]), ['hi', 'hello', 'wait', 'ok']);
});

test('different prompts sent apart become versions at the prompt, the same on both', async () => {
  const [a, b] = await two();
  const id = chat(a);
  await sync(a, b);
  say(a, id, 'from the phone', 'reply to the phone');
  await wait(5);
  say(b, id, 'from the pc', 'reply to the pc');
  await sync(a, b);
  for (const d of [a, b]) {
    const c = chats(d)[id];
    assert.deepEqual(said(c), ['hi', 'hello', 'from the pc', 'reply to the pc']);
    const fork = c.forks[c.messages[2].fork];
    assert.equal(fork.versions.length, 2);
    assert.deepEqual(fork.versions.find((v) => v.length).map(text), ['from the phone', 'reply to the phone']);
  }
  a.requests.length = 0;
  await sync(a, b);
  assert.equal(a.requests.length, 2, 'and then they’re in step');
});

test('the same prompt sent apart becomes versions of the reply', async () => {
  const [a, b] = await two();
  const id = chat(a);
  await sync(a, b);
  say(a, id, 'same', 'one');
  await wait(5);
  say(b, id, 'same', 'two');
  await sync(b, a);
  for (const d of [a, b]) {
    const c = chats(d)[id];
    assert.deepEqual(said(c), ['hi', 'hello', 'same', 'two']);
    assert.equal(c.messages[2].fork, undefined);
    assert.equal(c.forks[c.messages[3].fork].versions.length, 2);
  }
});

test('three devices settle on the same chat', async () => {
  const [a, b, c] = [makeDevice('A'), makeDevice('B'), makeDevice('C')];
  await pair(a, b);
  await pair(b, c);
  await pair(a, c);
  const id = chat(a);
  await sync(a, b);
  await sync(b, c);
  for (const [d, words] of [[a, 'x'], [b, 'y'], [c, 'z']]) {
    say(d, id, words, words + words);
    await wait(5);
  }
  for (let i = 0; i < 3; i++) {
    await sync(a, b);
    await sync(b, c);
    await sync(c, a);
  }
  const plain = (d) => {
    const { observed: _, ...rest } = chats(d)[id];
    return JSON.parse(JSON.stringify(rest, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v)));
  };
  assert.deepEqual(plain(a), plain(b));
  assert.deepEqual(plain(b), plain(c));
  assert.equal(Object.values(chats(a)[id].forks)[0].versions.length, 3);
  a.requests.length = 0;
  await sync(a, b);
  assert.equal(a.requests.filter((r) => r.path.endsWith('sync.put') || r.path.endsWith('sync.get')).length, 0);
});

test('a chat that stopped syncing stays apart, and is joined when it starts again', async () => {
  const [a, b] = await two();
  const id = chat(a);
  await sync(a, b);
  a.use('@/lib/devices/sync').setChatSync(id, false);
  await sync(a, b);
  assert.equal(chats(b)[id].sync.off, true, 'the other device hears of it');
  say(a, id, 'only here', 'yes');
  await sync(a, b);
  await sync(b, a);
  assert.deepEqual(said(chats(b)[id]), ['hi', 'hello']);
  say(b, id, 'only there', 'yes');
  // Either device can start it again.
  await wait(5);
  b.use('@/lib/devices/sync').setChatSync(id, true);
  await sync(b, a);
  await sync(a, b);
  assert.equal(chats(a)[id].sync.off, false);
  for (const d of [a, b]) {
    const c = chats(d)[id];
    assert.equal(c.messages.length, 4);
    assert.equal(Object.values(c.forks)[0].versions.length, 2);
  }
});

test('deleting a chat that doesn’t sync leaves the other device’s', async () => {
  const [a, b] = await two();
  const id = chat(a);
  await sync(a, b);
  a.use('@/lib/devices/sync').setChatSync(id, false);
  await sync(a, b);
  store(a, 'chats').remove(id);
  await sync(a, b);
  assert.ok(chats(b)[id]);
});

test('temporary chats and ones being answered wait', async () => {
  const [a, b] = await two();
  const temporary = chat(a, 'secret', 'yes', { memory: false });
  const busy = chat(a);
  const reply = store(a, 'chats').addMessage(busy, { role: 'assistant', content: [{ type: 'text', text: 'half' }], status: 'streaming', model: 'm' });
  await sync(a, b);
  assert.deepEqual(Object.keys(chats(b)), []);
  store(a, 'chats').updateMessage(busy, reply, { content: [{ type: 'text', text: 'whole' }], status: 'done' });
  await sync(a, b);
  assert.deepEqual(Object.keys(chats(b)), [busy]);
  assert.equal(said(chats(b)[busy]).at(-1), 'whole');
  assert.ok(chats(a)[temporary]);
});

test('what was put into a widget goes over with its chat, but not a temporary chat’s', async () => {
  const [a, b] = await two();
  const widgets = (d) => d.use('@/store/widgets').useWidgetState.getState();
  const id = chat(a);
  const temporary = chat(a, 'secret', 'yes', { memory: false });
  widgets(a).save('w:1:1', '{"ticked":[1]}', { chat: id });
  widgets(a).save('w:2:2', '{"answer":"B"}', { chat: temporary, local: true });
  widgets(a).save('w:3:3', '{"side":true}', { local: true });
  await sync(a, b);
  assert.equal(widgets(b).saved['w:1:1'].json, '{"ticked":[1]}');
  assert.equal(widgets(b).saved['w:1:1'].chat, id);
  assert.deepEqual(Object.keys(widgets(b).saved), ['w:1:1']);
  // Answered on the other device, it comes back; cleared there, it goes here too.
  await wait(5);
  widgets(b).save('w:1:1', '{"ticked":[1,2]}', { chat: id });
  await sync(a, b);
  assert.equal(widgets(a).saved['w:1:1'].json, '{"ticked":[1,2]}');
  widgets(b).remove('w:1:1');
  await sync(b, a);
  assert.equal(widgets(a).saved['w:1:1'], undefined);
  // A chat that stopped syncing keeps its widgets' state to itself.
  a.use('@/lib/devices/sync').setChatSync(id, false);
  await sync(a, b);
  widgets(a).save('w:4:4', '{"x":1}', { chat: id });
  await sync(a, b);
  assert.equal(widgets(b).saved['w:4:4'], undefined);
});

test('projects, memories and settings go over; how the app looks doesn’t', async () => {
  const [a, b] = await two();
  const p = store(a, 'projects').create('Trip');
  store(a, 'projects').update(p, { instructions: 'Be brief' });
  store(a, 'memory').add('Likes tea', 'user');
  store(b, 'memory').add('likes tea', 'user');
  const { useSettings } = a.use('@/store/settings');
  useSettings.setState({ customInstructions: 'Use metric', theme: 'dark' });
  const inProject = chat(a, 'hi', 'hello', { projectId: p });
  await sync(b, a);
  assert.equal(store(b, 'projects').projects[p].instructions, 'Be brief');
  assert.equal(chats(b)[inProject].projectId, p);
  assert.equal(store(b, 'settings').customInstructions, 'Use metric');
  assert.notEqual(store(b, 'settings').theme, 'dark');
  await sync(a, b);
  for (const d of [a, b]) assert.equal(store(d, 'memory').memories.length, 1, 'the same memory is kept once');
  // Deleting the project deletes what's in it on both.
  b.use('@/lib/projects').deleteProject(p);
  await sync(a, b);
  assert.equal(store(a, 'projects').projects[p], undefined);
  assert.equal(chats(a)[inProject], undefined);
});

test('a setting back at its usual value is that on the other device too', async () => {
  const [a, b] = await two();
  a.use('@/store/settings').useSettings.setState({ customInstructions: 'X' });
  await sync(a, b);
  a.use('@/store/settings').useSettings.setState({ customInstructions: a.use('@/store/settings').useSettings.getInitialState().customInstructions });
  await sync(a, b);
  assert.equal(store(b, 'settings').customInstructions, store(a, 'settings').customInstructions);
});

const endpoint = (id, extra = {}) => ({ id, name: id, type: 'openai', baseUrl: 'https://api.example.com/v1', models: ['m1'], headers: {}, ...extra });

test('providers go over with their keys, and a changed key follows', async () => {
  const [a, b] = await two();
  const keys = (d) => d.use('@/lib/storage').apiKeys;
  store(a, 'settings').upsertEndpoint(endpoint('e1'));
  await keys(a).set('e1', 'sk-1');
  await sync(a, b);
  assert.equal(store(b, 'settings').endpoints[0].name, 'e1');
  assert.equal(await keys(b).get('e1'), 'sk-1');
  await keys(b).set('e1', 'sk-2');
  await sync(a, b);
  assert.equal(await keys(a).get('e1'), 'sk-2');
  store(a, 'settings').removeEndpoint('e1');
  await sync(a, b);
  assert.equal(store(b, 'settings').endpoints.length, 0);
});

test('starter and follow-up prompts have their own switch and model', async () => {
  const [a, b] = await two();
  store(a, 'settings').upsertEndpoint(endpoint('e1', { models: ['m1', 'm2'] }));
  store(a, 'settings').setSuggestions(false);
  store(a, 'settings').setSuggestionModel({ endpointId: 'e1', model: 'm1' });
  store(a, 'settings').setFollowUpSuggestionModel({ endpointId: 'e1', model: 'm2' });
  await sync(a, b);
  for (const d of [a, b]) {
    const s = store(d, 'settings');
    assert.deepEqual([s.suggestions, s.followUpSuggestions], [false, true]);
    assert.deepEqual([s.suggestionModel.model, s.followUpSuggestionModel.model], ['m1', 'm2']);
  }
  store(a, 'settings').removeEndpoint('e1');
  assert.equal(store(a, 'settings').followUpSuggestionModel, null);

  // Settings from when the two were one: follow-ups start with what was chosen for both.
  const { migrate } = a.use('@/store/settings').useSettings.persist.getOptions();
  const ref = { endpointId: 'e1', model: 'm1' };
  const old = migrate({ endpoints: [], suggestions: false, suggestionModel: ref }, 7);
  assert.equal(old.followUpSuggestions, false);
  assert.deepEqual(old.followUpSuggestionModel, ref);
});

test('the same provider set up on both becomes one, and chats follow it', async () => {
  const [a, b] = await two();
  for (const [d, id, models] of [[a, 'zz', ['m1', 'm2']], [b, 'aa', ['m1', 'm3']]]) {
    store(d, 'settings').upsertEndpoint(endpoint(id, { models }));
    await d.use('@/lib/storage').apiKeys.set(id, 'sk-same');
  }
  const { useSettings } = a.use('@/store/settings');
  useSettings.getState().setActive({ endpointId: 'zz', model: 'm2' });
  const id = store(a, 'chats').create('zz', 'm2');
  say(a, id, 'hi', 'hello');
  for (let i = 0; i < 2; i++) {
    await sync(a, b);
    await sync(b, a);
  }
  for (const d of [a, b]) {
    const { endpoints } = store(d, 'settings');
    assert.deepEqual(endpoints.map((e) => e.id), ['aa']);
    assert.deepEqual([...endpoints[0].models].sort(), ['m1', 'm2', 'm3']);
    assert.equal(chats(d)[id].endpointId, 'aa');
  }
  assert.equal(useSettings.getState().active.endpointId, 'aa');
  a.requests.length = 0;
  await sync(a, b);
  assert.equal(a.requests.length, 2);
});

test('the same provider becomes one when only the device with the lower id syncs', async () => {
  const [a, b] = await two();
  for (const [d, id] of [[a, 'aa'], [b, 'zz']]) {
    store(d, 'settings').upsertEndpoint(endpoint(id));
    await d.use('@/lib/storage').apiKeys.set(id, 'sk-same');
  }
  for (let i = 0; i < 3; i++) await sync(a, b);
  for (const d of [a, b]) assert.deepEqual(store(d, 'settings').endpoints.map((e) => e.id), ['aa']);
  a.requests.length = 0;
  await sync(a, b);
  assert.equal(a.requests.length, 2, 'nothing left to send');
});

test('one server set up at its LAN address on one device and its public one on the other becomes one', async () => {
  const [a, b] = await two();
  const lan = 'http://192.168.1.148:8080/v1';
  const pub = 'http://219.74.221.114:8080/v1';
  store(a, 'settings').upsertEndpoint(endpoint('mx', { baseUrl: lan, altBaseUrls: [pub] }));
  store(b, 'settings').upsertEndpoint(endpoint('mw', { baseUrl: pub }));
  const { useSettings } = a.use('@/store/settings');
  useSettings.setState({ subagentModel: { endpointId: 'mx', model: 'm1' }, subagentModels: [{ endpointId: 'mx', model: 'm1' }] });
  const schedule = a.use('@/store/schedules').useSchedules.getState().add({
    title: 'T', prompt: 'p', when: { cron: '0 8 * * *' }, timezone: 'UTC', enabled: true, target: 'same', missed: 'catchUp', endpointId: 'mx', model: 'm1',
  });
  // A different server, and the same one with another key, stay apart.
  store(b, 'settings').upsertEndpoint(endpoint('other', { baseUrl: 'http://10.0.0.2:8080/v1' }));
  store(b, 'settings').upsertEndpoint(endpoint('keyed', { baseUrl: lan }));
  await b.use('@/lib/storage').apiKeys.set('keyed', 'sk-other');
  for (let i = 0; i < 2; i++) {
    await sync(a, b);
    await sync(b, a);
  }
  for (const d of [a, b]) {
    const { endpoints } = store(d, 'settings');
    assert.deepEqual(endpoints.map((e) => e.id).sort(), ['keyed', 'mw', 'other']);
    const one = endpoints.find((e) => e.id === 'mw');
    assert.equal(one.baseUrl, pub);
    assert.deepEqual(one.altBaseUrls, [lan]);
    assert.deepEqual(one.mergedFrom, ['mx']);
  }
  assert.equal(useSettings.getState().subagentModel.endpointId, 'mw');
  assert.deepEqual(useSettings.getState().subagentModels, [{ endpointId: 'mw', model: 'm1' }]);
  assert.equal(a.use('@/store/schedules').useSchedules.getState().schedules[schedule].endpointId, 'mw');
});

test('two copies of one server already on a device become one when it syncs', async () => {
  const [a, b] = await two();
  const lan = 'http://192.168.1.148:8080/v1';
  const pub = 'http://219.74.221.114:8080/v1';
  store(a, 'settings').upsertEndpoint(endpoint('mx', { baseUrl: lan, altBaseUrls: [pub], models: ['m1', 'm2'] }));
  store(a, 'settings').upsertEndpoint(endpoint('mw', { baseUrl: pub, altBaseUrls: [lan] }));
  const id = store(a, 'chats').create('mx', 'm2');
  say(a, id, 'hi', 'hello');
  await sync(a, b);
  await sync(b, a);
  for (const d of [a, b]) {
    const { endpoints } = store(d, 'settings');
    assert.deepEqual(endpoints.map((e) => e.id), ['mw']);
    assert.deepEqual(endpoints[0].altBaseUrls, [lan]);
    assert.deepEqual([...endpoints[0].models].sort(), ['m1', 'm2']);
    assert.equal(chats(d)[id].endpointId, 'mw');
  }
});

test('files of chats and projects are brought in step, keeping both versions of one changed on both', async () => {
  const [a, b] = await two();
  const p = store(a, 'projects').create('Site');
  const id = chat(a);
  write(a, `chat:${id}`, 'notes/a.txt', 'one');
  write(a, `project:${p}`, 'index.html', '<p>');
  write(a, `project:${p}`, 'node_modules/x/index.js', 'made');
  write(a, `project:${p}`, 'big.bin', 'x'.repeat(1_300_000));
  await sync(a, b);
  assert.equal(read(b, `chat:${id}`, 'notes/a.txt'), 'one');
  assert.equal(read(b, `project:${p}`, 'index.html'), '<p>');
  assert.equal(read(b, `project:${p}`, 'big.bin').length, 1_300_000);
  assert.equal(read(b, `project:${p}`, 'node_modules/x/index.js'), null);
  write(b, `project:${p}`, 'index.html', '<p>there');
  await sync(a, b);
  assert.equal(read(a, `project:${p}`, 'index.html'), '<p>there');
  write(a, `project:${p}`, 'index.html', 'phone');
  await wait(10);
  write(b, `project:${p}`, 'index.html', 'pc');
  await sync(a, b);
  for (const d of [a, b]) {
    assert.equal(read(d, `project:${p}`, 'index.html'), 'pc');
    assert.equal(read(d, `project:${p}`, 'index (from Phone).html'), 'phone');
  }
  workspace(b, `project:${p}`).fileAt('big.bin').delete();
  b.use('@/lib/workspace').workspaceFilesChanged();
  await sync(a, b);
  assert.equal(read(a, `project:${p}`, 'big.bin'), null);
});

test('a file-only edit triggers auto sync and deleting the file syncs too', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'notes.txt', 'one');
  await sync(a, b);
  await a.use('@/lib/devices/reach').checkAll();
  a.use('@/lib/devices/sync').startSync();
  await wait(1500);
  write(a, place, 'notes.txt', 'updated');
  await until(() => read(b, place, 'notes.txt') === 'updated', 'file-only change');
  workspace(a, place).fileAt('notes.txt').delete();
  a.use('@/lib/workspace').workspaceFilesChanged();
  await sync(a, b);
  assert.equal(read(b, place, 'notes.txt'), null);
});

const refuseWrite = ({ path }) => path.endsWith('files.put')
  ? { status: 500, headers: {}, body: JSON.stringify({ error: 'Write failed' }) }
  : undefined;

test('file errors are reported on both devices and remain eligible for sync', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'a.txt', 'retry me');
  a.tamper = refuseWrite;
  await assert.rejects(a.use('@/lib/devices/sync').syncNow(), /Sync incomplete/);
  for (const [from, to] of [[a, b], [b, a]]) {
    assert.match(from.use('@/lib/devices/sync').useSyncStatus.getState().devices[idOf(to)].error, /Sync incomplete/);
  }
  a.tamper = undefined;
  await sync(a, b);
  assert.equal(read(b, place, 'a.txt'), 'retry me');
});

test('a file goes on from where it was when the connection drops', async () => {
  const [a, b] = await two();
  const id = chat(a);
  write(a, `chat:${id}`, 'big.bin', 'y'.repeat(2_000_000));
  let pieces = 0;
  a.tamper = (request) => {
    if (request.path.endsWith('files.put') && ++pieces === 3) a.online = false;
    return null;
  };
  await assert.rejects(() => sync(a, b));
  a.tamper = undefined;
  a.online = true;
  a.requests.length = 0;
  await sync(a, b);
  assert.equal(read(b, `chat:${id}`, 'big.bin').length, 2_000_000);
  assert.ok(a.requests.filter((r) => r.path.endsWith('files.put')).length <= 3, 'only the rest is sent');
});

test('new files on either end during a transfer stay eligible for the next pass', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'first', 'first');
  a.tamper = ({ path }) => {
    if (!path.endsWith('files.put')) return;
    a.tamper = undefined;
    write(a, place, 'late', 'phone');
    write(b, place, 'other', 'pc');
  };
  await assert.rejects(sync(a, b), /Sync incomplete/);
  await sync(b, a);
  assert.equal(read(b, place, 'late'), 'phone');
  assert.equal(read(a, place, 'other'), 'pc');
});

for (const push of [true, false]) {
  const method = push ? 'files.put' : 'files.get';
  test(`${method} rejects mixed chunks and the next pass sends a clean file`, async () => {
    const [a, b] = await two();
    const place = `chat:${chat(a)}`;
    const source = push ? a : b;
    const target = push ? b : a;
    write(a, place, 'file', 'original');
    await sync(a, b);
    write(source, place, 'file', 'a'.repeat(600000));
    let pieces = 0;
    a.tamper = ({ path }) => {
      if (!path.endsWith(method) || ++pieces !== (push ? 1 : 2)) return;
      write(source, place, 'file', 'b'.repeat(600000));
    };
    await assert.rejects(sync(a, b), /Sync incomplete/);
    assert.equal(read(target, place, 'file'), 'original');
    await sync(a, b);
    assert.ok(read(target, place, 'file') === 'b'.repeat(600000));
  });

  test(`${method} preserves a concurrent destination edit`, async () => {
    const [a, b] = await two();
    const place = `chat:${chat(a)}`;
    const source = push ? a : b;
    const target = push ? b : a;
    write(a, place, 'file', 'original');
    await sync(a, b);
    write(source, place, 'file', 'new');
    a.tamper = ({ path }) => {
      if (!path.endsWith(method)) return;
      a.tamper = undefined;
      write(target, place, 'file', 'local');
    };
    await assert.rejects(sync(a, b), /Sync incomplete/);
    assert.equal(read(target, place, 'file'), 'local');
    await sync(a, b);
    for (const d of [a, b]) {
      const contents = workspace(d, place).walk().map((f) => read(d, place, f.path)).sort();
      assert.deepEqual(contents, ['local', 'new']);
    }
  });
}

test('both peers show the project and its chat, then check, transfer and verify only the changed files', async () => {
  const [a, b] = await two();
  const p = store(a, 'projects').create('Docs');
  const place = `project:${p}`;
  write(a, place, 'unchanged', 'old');
  await sync(a, b);
  const id = chat(a, 'hi', 'hello', { projectId: p });
  store(a, 'projects').update(p, { instructions: 'Be brief' });
  write(a, place, 'one', 'x');
  write(a, place, 'two', 'y');
  const logs = [[a, b], [b, a]].map(([from, to]) => {
    const history = [];
    const off = from.use('@/lib/devices/sync').useSyncStatus.subscribe(({ devices }) => history.push(devices[idOf(to)]));
    return { history, off };
  });
  await sync(a, b);
  for (const { history, off } of logs) {
    off();
    for (const key of [`p:${p}`, `c:${id}`]) assert.ok(history.some((s) => s.batch?.includes(key)));
    const files = history.filter((s) => s.work?.place === place);
    assert.deepEqual([...new Set(files.map((s) => s.work.phase))], ['checking', 'transferring', 'verifying']);
    assert.ok(files.some((s) => s.progress?.total === 2 && s.progress.remaining === 2));
    for (const field of ['batch', 'work', 'progress']) assert.equal(history.at(-1)[field], undefined);
  }
});

test('a chat edit and transfer progress reach both devices before the last chunk', async () => {
  const [a, b] = await two();
  const id = chat(a);
  const place = `chat:${id}`;
  write(a, place, 'large', 'a'.repeat(600000));
  let pieces = 0;
  let observed;
  a.tamper = ({ path }) => {
    if (!path.endsWith('files.put')) return;
    if (++pieces === 1) say(a, id, 'urgent');
    else observed = {
      last: said(chats(b)[id]).at(-1),
      progress: [[a, b], [b, a]].map(([from, to]) => from.use('@/lib/devices/sync').useSyncStatus.getState().devices[idOf(to)].progress),
    };
  };
  await sync(a, b);
  assert.equal(observed.last, 'urgent');
  for (const p of observed.progress) {
    assert.equal(p.bytes, 512 * 1024);
    assert.equal(p.size, 600000);
    assert.equal(p.remaining, 1);
    assert.ok(p.speed > 0);
  }
});

test('a message from the receiver arrives while a large attachment is still in flight', async () => {
  const [a, b] = await two();
  const { File, Directory, Paths } = a.storage.module;
  new Directory(Paths.document, 'attachments').create();
  new File(Paths.document, 'attachments', 'large.jpg').writeSync('x'.repeat(600000));
  const id = chat(a);
  store(a, 'chats').addMessage(id, { role: 'user', content: [{ type: 'image', file: 'large.jpg', mimeType: 'image/jpeg', width: 1, height: 1 }], status: 'done' });
  const other = chat(b);
  let pieces = 0;
  let last;
  a.tamper = ({ path }) => {
    if (!path.endsWith('files.put')) return;
    if (++pieces === 1) say(b, other, 'from receiver');
    else {
      last = said(chats(a)[other]).at(-1);
      for (const [from, to] of [[a, b], [b, a]]) {
        const { work } = from.use('@/lib/devices/sync').useSyncStatus.getState().devices[idOf(to)];
        assert.equal(work.place, 'attachments');
        assert.deepEqual(work.chats, [id]);
      }
    }
  };
  await sync(a, b);
  assert.equal(last, 'from receiver');
  assert.equal(new b.storage.module.File('doc:', 'attachments', 'large.jpg').size, 600000);
});

test('deleting a file cannot erase a remote edit made after the listing', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'file', 'original');
  await sync(a, b);
  workspace(a, place).fileAt('file').delete();
  a.use('@/lib/workspace').workspaceFilesChanged();
  a.tamper = ({ path }) => {
    if (path.endsWith('files.delete')) write(b, place, 'file', 'revised');
  };
  await assert.rejects(sync(a, b), /Sync incomplete/);
  assert.equal(read(b, place, 'file'), 'revised');
  await sync(a, b);
  assert.equal(read(a, place, 'file'), 'revised');
});

test('a file skipped for size on one device does not cause endless retries', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'big', 'local');
  await sync(a, b);
  const { Workspace } = b.use('@/lib/workspace');
  const walk = Workspace.prototype.walkAsync;
  Workspace.prototype.walkAsync = async function () {
    return (await walk.call(this)).map((f) => f.path === 'big' ? { ...f, size: 101 * 1024 * 1024 } : f);
  };
  write(b, place, 'big', 'oversize');
  write(b, place, 'other', 'small');
  await sync(a, b);
  assert.equal(read(a, place, 'big'), 'local');
  assert.equal(read(b, place, 'big'), 'oversize');
  assert.equal(read(a, place, 'other'), 'small');
});

test('auto sync recovers a file created on the peer while receiving a folder', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'first', 'original');
  a.tamper = ({ path }) => {
    if (!path.endsWith('files.put')) return;
    a.tamper = undefined;
    write(b, place, 'late', 'late');
  };
  await a.use('@/lib/devices/reach').checkAll();
  const engine = a.use('@/lib/devices/sync');
  engine.startSync();
  await until(() => read(a, place, 'late') === 'late', 'automatic reconciliation', 12000);
  await until(() => !engine.useSyncStatus.getState().devices[idOf(b)].error, 'successful retry');
});

test('manual sync reconciles matched folders even without a file change notification', async () => {
  const [a, b] = await two();
  const place = `chat:${chat(a)}`;
  write(a, place, 'file', 'before');
  await sync(a, b);
  const file = workspace(b, place).fileAt('file');
  const stamp = file.modificationTime;
  file.writeSync('after!');
  b.storage.files.get(file.uri).at = stamp;
  await a.use('@/lib/devices/sync').syncNow();
  assert.equal(read(a, place, 'file'), 'after!');
});

test('attachments come with their chat', async () => {
  const [a, b] = await two();
  const { File, Directory, Paths } = a.storage.module;
  new Directory(Paths.document, 'attachments').create();
  new File(Paths.document, 'attachments', 'cat.jpg').writeSync('meow');
  const id = store(a, 'chats').create('ep', 'm');
  store(a, 'chats').addMessage(id, { role: 'user', content: [{ type: 'image', file: 'cat.jpg', mimeType: 'image/jpeg', width: 1, height: 1 }], status: 'done' });
  await sync(a, b);
  assert.equal(new b.storage.module.File('doc:', 'attachments', 'cat.jpg').textSync(), 'meow');
});

test('images on a board\u2019s tasks go over with it, either way, and go when the task does', async () => {
  const [a, b] = await two();
  const file = (d, name) => new d.storage.module.File('doc:', 'attachments', name);
  for (const d of [a, b]) new d.storage.module.Directory('doc:', 'attachments').create();
  const image = (name) => ({ type: 'image', file: name, mimeType: 'image/jpeg' });
  const key = 'project:p1';
  file(a, 'one.jpg').writeSync('first');
  const id = store(a, 'boards').addTask(key, { title: 'Look', by: 'user', images: [image('one.jpg')] });
  await sync(a, b);
  assert.equal(file(b, 'one.jpg').textSync(), 'first');
  file(b, 'two.jpg').writeSync('second');
  store(b, 'boards').updateTask(key, id, { images: [image('one.jpg'), image('two.jpg')] });
  await sync(a, b);
  assert.equal(file(a, 'two.jpg').textSync(), 'second');
  store(a, 'boards').deleteTask(key, id);
  await sync(a, b);
  assert.deepEqual([a, b].flatMap((d) => [file(d, 'one.jpg').exists, file(d, 'two.jpg').exists]), [false, false, false, false]);
});

test('a failed attachment retries even when the chat already arrived', async () => {
  const [a, b] = await two();
  const { File, Directory, Paths } = a.storage.module;
  new Directory(Paths.document, 'attachments').create();
  new File(Paths.document, 'attachments', 'cat.jpg').writeSync('meow');
  const id = store(a, 'chats').create('ep', 'm');
  store(a, 'chats').addMessage(id, { role: 'user', content: [{ type: 'image', file: 'cat.jpg', mimeType: 'image/jpeg', width: 1, height: 1 }], status: 'done' });
  a.tamper = refuseWrite;
  await assert.rejects(sync(a, b), /Sync incomplete/);
  assert.ok(chats(b)[id]);
  a.tamper = undefined;
  await sync(a, b);
  assert.equal(new b.storage.module.File('doc:', 'attachments', 'cat.jpg').textSync(), 'meow');
});

test('a clock that’s hours off doesn’t decide what’s newer', async () => {
  const [a, b] = await two('full', { b: { slow: 5 * 3600_000 } });
  a.use('@/store/settings').useSettings.setState({ customInstructions: 'first' });
  await sync(a, b);
  a.use('@/store/settings').useSettings.setState({ customInstructions: 'older' });
  await wait(30);
  b.use('@/store/settings').useSettings.setState({ customInstructions: 'newer' });
  await sync(a, b);
  for (const d of [a, b]) assert.equal(store(d, 'settings').customInstructions, 'newer');
});

test('both starting at once end up in step', async () => {
  const [a, b] = await two();
  const [x, y] = [chat(a, 'from a'), chat(b, 'from b')];
  await Promise.all([sync(a, b).catch(() => {}), sync(b, a).catch(() => {})]);
  await sync(a, b).catch(() => {});
  await sync(b, a).catch(() => {});
  for (const d of [a, b]) assert.deepEqual(Object.keys(chats(d)).sort(), [x, y].sort());
});

test('returning to the foreground syncs a peer that stayed online', async () => {
  const [a, b] = await two();
  const { AppState } = a.use('react-native');
  let change;
  AppState.addEventListener = (event, fn) => {
    if (event === 'change') change = fn;
    return { remove() {} };
  };
  await a.use('@/lib/devices/reach').checkAll();
  const engine = a.use('@/lib/devices/sync');
  engine.startSync();
  await until(() => engine.useSyncStatus.getState().devices[idOf(b)]?.at, 'initial sync');
  AppState.currentState = 'background';
  change('background');
  const id = chat(b);
  await wait(1500);
  assert.equal(chats(a)[id], undefined);
  AppState.currentState = 'active';
  change('active');
  await until(() => chats(a)[id], 'foreground sync');
});

test('a transient failure retries without a new edit or connectivity change', async () => {
  const [a, b] = await two();
  await a.use('@/lib/devices/reach').checkAll();
  const engine = a.use('@/lib/devices/sync');
  engine.startSync();
  await until(() => engine.useSyncStatus.getState().devices[idOf(b)]?.at, 'initial sync');
  await wait(1500);
  a.tamper = ({ path }) => {
    if (!path.endsWith('sync.manifest')) return;
    return { status: 500, headers: {}, body: JSON.stringify({ error: 'Busy' }) };
  };
  const id = chat(a);
  await until(() => engine.useSyncStatus.getState().devices[idOf(b)]?.error, 'failed sync');
  a.tamper = undefined;
  await until(() => chats(b)[id], 'retry');
  await until(() => !engine.useSyncStatus.getState().devices[idOf(b)].error, 'cleared error');
});

test('on its own: after a change, and when a device is back', async () => {
  const [a, b] = await two();
  for (const d of [a, b]) {
    d.use('@/lib/devices/sync').startSync();
    d.use('@/lib/devices/reach').watchDevices();
  }
  const id = chat(a);
  await until(() => chats(b)[id], 'the chat to arrive');
  const { useSyncStatus } = a.use('@/lib/devices/sync');
  await until(() => !useSyncStatus.getState().devices[idOf(b)].running, 'the sync to end');
  b.online = false;
  await a.use('@/lib/devices/reach').checkAll();
  say(a, id, 'while away', 'ok');
  await wait(1500);
  assert.equal(chats(b)[id].messages.length, 2);
  b.online = true;
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => chats(b)[id].messages.length === 4, 'the rest to arrive', 15_000);
});

// ---- Chats that run elsewhere ------------------------------------------------------------------

/** Has `d` answer messages with a fixed reply, written a word at a time, in place of lib/chat. */
function answers(d, reply) {
  const { chatActions } = d.use('@/lib/devices/runs');
  chatActions.set('submitMessage', (id, prompt) => {
    const s = store(d, 'chats');
    s.addMessage(id, { role: 'user', content: [{ type: 'text', text: prompt }], status: 'done' });
    const m = s.addMessage(id, { role: 'assistant', content: [], status: 'streaming', model: 'm' });
    void (async () => {
      for (let i = 1; i <= reply.length; i++) {
        await wait(60);
        store(d, 'chats').updateMessage(id, m, { content: [{ type: 'text', text: reply.slice(0, i).join(' ') }] });
      }
      store(d, 'chats').updateMessage(id, m, { status: 'done' });
    })();
  });
}

test('a chat set to run on the other device is written there and shows here', async () => {
  const [a, b] = await two();
  store(b, 'settings').upsertEndpoint(endpoint('theirs'));
  b.use('@/store/settings').useSettings.getState().setActive({ endpointId: 'theirs', model: 'm1' });
  answers(b, ['hello', 'from', 'the', 'pc']);
  await a.use('@/lib/devices/reach').checkAll();
  const { refreshHostModels, sendThere } = a.use('@/lib/devices/hosted');
  await refreshHostModels(idOf(b));
  const { newChatModel, runOf } = a.use('@/lib/devices/runs');
  assert.deepEqual(newChatModel(idOf(b)), { endpointId: 'theirs', model: 'm1' });
  const id = store(a, 'chats').create('theirs', 'm1');
  store(a, 'chats').setRunsOn(id, idOf(b));
  const { outgoingOf } = a.use('@/lib/devices/sending');
  // Whether the prompt ever shows twice, or not at all, on its way from the queue to the chat.
  const counts = new Set();
  sendThere(id, runOf(chats(a)[id]), 'hi', []);
  assert.equal(chats(a)[id].queue[0].text, 'hi', 'it’s kept until the other device has it');
  assert.equal(outgoingOf(chats(a)[id])?.text, 'hi', 'and shows as sent meanwhile');
  const off = a.use('@/store/chats').useChats.subscribe((s) => {
    const c = s.conversations[id];
    counts.add(c.messages.filter((m) => text(m) === 'hi').length + (outgoingOf(c) ? 1 : 0));
  });
  const partly = await until(() => said(chats(a)[id]).find((t) => t === 'hello' || t === 'hello from'), 'part of the reply');
  assert.ok(partly);
  await until(() => chats(a)[id].messages.at(-1)?.status === 'done', 'the reply');
  off();
  assert.deepEqual([...counts], [1]);
  assert.deepEqual(said(chats(a)[id]), ['hi', 'hello from the pc']);
  assert.equal(chats(a)[id].queue, undefined);
  await sync(a, b);
  assert.deepEqual(said(chats(b)[id]), ['hi', 'hello from the pc']);
  assert.equal(chats(b)[id].forks, undefined);
});

test('what’s left of the other device’s subscriptions shows here, without whose they are', async () => {
  const [a, b] = await two();
  const sub = (id, account) => endpoint(id, { type: 'codex', subscriptionAccounts: [{ id: account, label: 'me@example.com', email: 'me@example.com', addedAt: 1 }] });
  store(b, 'settings').upsertEndpoint(sub('codex', 'one'));
  store(b, 'settings').upsertEndpoint(sub('failed', 'two'));
  store(b, 'settings').upsertEndpoint(endpoint('key'));
  const window = { id: 'five_hour', label: '5-hour', remainingPercent: 40, usedPercent: 60 };
  const known = b.use('@/store/subscriptionUsage').useSubscriptionUsage;
  const asked = [];
  known.setState({ refresh: async (e, opts) => {
    asked.push([e.id, !!opts?.force]);
    if (e.id === 'codex') known.getState().setAccountUsage('codex', 'one', { plan: 'Plus', email: 'me@example.com', extra: 'x', windows: [window], fetchedAt: 5 });
    else known.getState().setAccountError('failed', 'two', 'secret reason');
  } });
  await a.use('@/lib/devices/reach').checkAll();
  const { refreshHostUsage } = a.use('@/lib/devices/hosted');
  const { useHostModels } = a.use('@/lib/devices/runs');
  await refreshHostUsage(idOf(b), true);
  const usage = useHostModels.getState().usage[idOf(b)];
  assert.deepEqual(asked, [['codex', true], ['failed', true]]);
  assert.deepEqual(usage.codex, { plan: 'Plus', windows: [window], fetchedAt: 5 });
  assert.deepEqual(usage.failed.windows, []);
  assert.ok(usage.failed.error);
  assert.doesNotMatch(JSON.stringify(usage), /me@example|secret reason/);
  assert.equal(useHostModels.getState().usageLoading[idOf(b)], false);
});

test('a message to the other device queues only behind a reply, or when it didn’t get there', async () => {
  const [a, b] = await two();
  store(b, 'settings').upsertEndpoint(endpoint('theirs'));
  await a.use('@/lib/devices/reach').checkAll();
  const { sendThere } = a.use('@/lib/devices/hosted');
  const { runOf } = a.use('@/lib/devices/runs');
  const { outgoingOf } = a.use('@/lib/devices/sending');
  const start = () => {
    const id = store(a, 'chats').create('theirs', 'm1');
    store(a, 'chats').setRunsOn(id, idOf(b));
    return id;
  };
  const send = (id, words) => sendThere(id, runOf(chats(a)[id]), words, []);
  // Behind a running reply, behind another message on its way, and for a command that sends nothing.
  const busy = start();
  store(a, 'chats').addMessage(busy, { role: 'assistant', content: [], status: 'streaming', model: 'm' });
  send(busy, 'next');
  assert.equal(outgoingOf(chats(a)[busy]), undefined);
  const twice = start();
  send(twice, 'one');
  send(twice, 'two');
  assert.equal(outgoingOf(chats(a)[twice])?.text, 'one');
  const command = start();
  send(command, '/goal pause');
  assert.equal(outgoingOf(chats(a)[command]), undefined);
  // Cut off on the way: it waits in the queue, to send again.
  const lost = start();
  send(lost, 'hi');
  assert.equal(outgoingOf(chats(a)[lost])?.text, 'hi');
  b.online = false;
  await until(() => !outgoingOf(chats(a)[lost]), 'sending to fail', 30_000);
  assert.deepEqual(chats(a)[lost].queue.map((m) => m.text), ['hi']);
});

test('a folder project shows while its computer can be reached, and stays readable after', async () => {
  const [a, b] = await two();
  const p = store(b, 'projects').create('Code', 'default', { device: idOf(b), path: 'C:/code' });
  const opened = chat(b, 'opened', 'yes', { projectId: p });
  const other = chat(b, 'not opened', 'yes', { projectId: p });
  answers(b, ['done']);
  await sync(a, b);
  assert.equal(store(a, 'projects').projects[p], undefined, 'it doesn’t sync');
  a.use('@/lib/devices/hosted').startHosted();
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => chats(a)[other], 'the list');
  const { hostOfProject, awayHost } = a.use('@/lib/devices/listing');
  assert.equal(hostOfProject(p).id, idOf(b));
  assert.equal(chats(a)[opened].snapshot, 0);
  a.use('@/lib/devices/hosted').lookAtChat(opened);
  await until(() => chats(a)[opened].messages.length === 2, 'the chat');
  // Written from here, it runs there.
  const { runOf } = a.use('@/lib/devices/runs');
  a.use('@/lib/devices/hosted').sendThere(opened, runOf(chats(a)[opened]), 'go', []);
  await until(() => chats(a)[opened].messages.at(-1)?.status === 'done' && chats(a)[opened].messages.length === 4, 'the reply');
  assert.deepEqual(said(chats(b)[opened]), ['opened', 'yes', 'go', 'done']);
  // Renaming it here renames it there.
  store(a, 'chats').rename(opened, 'Renamed');
  await until(() => chats(b)[opened].title === 'Renamed', 'the new name');
  b.online = false;
  await a.use('@/lib/devices/reach').checkAll();
  assert.equal(awayHost(p).id, idOf(b));
  assert.equal(said(chats(a)[opened]).length, 4);
  assert.throws(() => a.use('@/lib/devices/hosted').sendThere(opened, runOf(chats(a)[opened]), 'x', []), /can’t be reached/);
  // Back, with one chat deleted there meanwhile.
  store(b, 'chats').remove(other);
  b.online = true;
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => !chats(a)[other], 'the deleted chat to go');
  await sync(a, b);
  assert.ok(chats(b)[opened]);
});

/** Closes Clanker on `d` and opens it again: what it saved is all that's left. */
function reopen(d) {
  d.use('@/lib/storage').flushJsonStorage();
  d.online = false;
  return makeDevice(d.name, { disk: d.storage, secrets: d.secrets });
}
/** What the app does with the devices as it starts (components/AppRoot). */
async function launch(d) {
  d.use('@/lib/chat').resumeInterruptedReplies();
  await d.use('@/store/devices').devicesReady();
  d.use('@/lib/devices/hosted').startHosted();
  await d.use('@/lib/devices/reach').checkAll();
}

test('a folder project’s reply goes on where it is when Clanker closes on the device that asked', async () => {
  const [a, b] = await two();
  const p = store(b, 'projects').create('Code', 'default', { device: idOf(b), path: 'C:/code' });
  const id = chat(b, 'opened', 'yes', { projectId: p });
  answers(b, Array.from({ length: 30 }, (_, i) => `w${i}`));
  a.use('@/lib/devices/hosted').startHosted();
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => chats(a)[id], 'the list');
  a.use('@/lib/devices/hosted').sendThere(id, a.use('@/lib/devices/runs').runOf(chats(a)[id]), 'go', []);
  await until(() => said(chats(a)[id]).at(-1)?.startsWith('w0'), 'part of the reply');
  const again = reopen(a);
  assert.equal(chats(b)[id].messages.at(-1).status, 'streaming');
  // Before the computer is reached, it says the reply goes on rather than that it was cut off.
  assert.match(chats(again)[id].messages.at(-1).interrupted, /goes on/);
  await launch(again);
  // Without the chat being opened: the reply is followed to its end, and never written here.
  await until(() => chats(again)[id].messages.at(-1).status === 'streaming', 'the reply to show again');
  await until(() => chats(again)[id].messages.at(-1).status === 'done', 'the reply');
  assert.deepEqual(said(chats(again)[id]), said(chats(b)[id]));
  assert.equal(chats(b)[id].messages.length, 4);
  assert.equal(chats(b)[id].messages.at(-1).interrupted, undefined);
  assert.equal(said(chats(b)[id]).at(-1).split(' ').length, 30);
});

test('closing Clanker just after sending loses neither the chat nor whether the message got there', async () => {
  const [a, b] = await two();
  const p = store(b, 'projects').create('Code', 'default', { device: idOf(b), path: 'C:/code' });
  const old = chat(b, 'opened', 'yes', { projectId: p });
  answers(b, ['done']);
  a.use('@/lib/devices/hosted').startHosted();
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => chats(a)[old], 'the list');
  a.use('@/lib/devices/hosted').lookAtChat(old);
  await until(() => chats(a)[old].messages.length === 2, 'the chat');
  // As saved between sending and the answer: a new chat with nothing in it, and one with more to say.
  const fresh = store(a, 'chats').create('theirs', 'm1', { projectId: p });
  const unsent = (n, words) => ({ id: `unsent-${Date.now()}-${n}`, text: words, attachments: [], unsent: true });
  store(a, 'chats').setQueue(fresh, [unsent(1, 'start')]);
  store(a, 'chats').setQueue(old, [unsent(2, 'got there'), unsent(3, 'did not')]);
  const again = reopen(a);
  store(b, 'chats').insert({ ...chats(a)[fresh], queue: undefined });
  say(b, fresh, 'start', 'ok');
  say(b, old, 'got there', 'ok');
  await launch(again);
  await until(() => chats(again)[fresh].messages.length === 2, 'the new chat');
  assert.equal(chats(again)[fresh].queue, undefined);
  again.use('@/lib/devices/hosted').lookAtChat(old);
  await until(() => chats(again)[old].messages.length === 4, 'the rest of the other');
  assert.deepEqual(chats(again)[old].queue.map((m) => m.text), ['did not'], 'only what never arrived waits to be sent');
});

test('a chat started for another device’s folder runs there, in the mode picked here', async () => {
  const [a, b] = await two();
  const p = store(b, 'projects').create('Code', 'default', { device: idOf(b), path: 'C:/code' });
  store(b, 'settings').upsertEndpoint(endpoint('theirs'));
  answers(b, ['done']);
  a.use('@/lib/devices/hosted').startHosted();
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => store(a, 'projects').projects[p], 'the project');
  await a.use('@/lib/devices/hosted').refreshHostModels(idOf(b));
  store(a, 'settings').setNewChatMode('auto');
  a.use('@/store/ui').useUI.setState({ newChatProjectId: p });
  const id = a.use('@/lib/chat').submitMessage(null, 'go', []);
  await until(() => chats(a)[id].messages.at(-1)?.status === 'done', 'the reply');
  assert.deepEqual(said(chats(b)[id]), ['go', 'done']);
  assert.equal(chats(b)[id].mode, 'auto');
  assert.equal(chats(b)[id].projectId, p);
});

test('a hosted branch copies the host workspace, not the requesting device workspace', async () => {
  const [a, b] = await two();
  const id = chat(b);
  store(b, 'chats').setRunsOn(id, idOf(b));
  await sync(a, b);
  write(b, `chat:${id}`, 'note.txt', 'host');
  const branch = await a.use('@/lib/devices/hosted').branchChat(id, chats(a)[id].messages[0].id);
  assert.deepEqual(said(chats(a)[branch]), ['hi']);
  assert.equal(chats(b)[branch].branchedFrom, id);
  assert.equal(read(b, `chat:${branch}`, 'note.txt'), 'host');
  assert.equal(a.use('@/lib/devices/runs').runOf(chats(a)[branch]).id, idOf(b));
});

test('paired file actions rename folders and files, reject stale deletes and guard paths', async () => {
  const [a, b] = await two();
  const device = idOf(b);
  const id = chat(b, 'test', 'ok');
  const { hostChange, hostFiles, hostWrite, hostRead } = a.use('@/lib/devices/workspaceFiles');
  const change = (path, op) => hostChange(device, id, path, op);
  const list = (path) => hostFiles(device, id, path);
  await change('src', { op: 'mkdir' });
  await change('src/sub', { op: 'mkdir' });
  await hostWrite(device, id, 'src/sub/a', 'YQ==');
  await change('src', { op: 'rename', directory: true, name: 'lib' });
  const [entry] = await list('lib/sub');
  const file = { directory: false, size: entry.size, modified: entry.modified };
  await change('lib/sub/a', { ...file, op: 'rename', name: 'b' });
  assert.equal(await hostRead(device, id, 'lib/sub/b'), 'YQ==');
  await assert.rejects(change('lib/sub', { op: 'rename', directory: true, name: '../x' }), /relative/);
  await assert.rejects(change('lib/sub/b', { op: 'mkdir' }), /exists/);
  await assert.rejects(change('', { op: 'delete', directory: true }), /relative/);
  await assert.rejects(change('lib/sub/b', { ...file, op: 'delete', size: 999 }), /changed/);
  const [latest] = await list('lib/sub');
  await change('lib/sub/b', { op: 'delete', directory: false, modified: latest.modified, size: latest.size });
  assert.deepEqual(await list('lib/sub'), []);
  await change('lib', { op: 'delete', directory: true });
  assert.deepEqual(await list(''), []);
});

test('paired workbench browses projects and edits only the host copy with conflict protection', async () => {
  const [a, b] = await two();
  const p = store(b, 'projects').create('Code', 'default', { device: idOf(b), path: 'C:/code' });
  const id = chat(b, 'look', 'ok', { projectId: p });
  const key = `project:${p}`;
  const ws = workspace(b, key);
  ws.dir.create({ intermediates: true });
  ws.ensureParent('src/note.txt');
  ws.fileAt('src/note.txt').writeSync('initial');
  const { hostFiles, hostRead, hostWrite } = a.use('@/lib/devices/workspaceFiles');
  const device = idOf(b);
  assert.deepEqual(await hostFiles(device, key, ''), [{ name: 'src', isDirectory: true }]);
  assert.equal((await hostFiles(device, id, 'src'))[0].name, 'note.txt');
  const path = 'src/note.txt';
  const original = await hostRead(device, id, path);
  const encode = (text) => Buffer.from(text).toString('base64');
  assert.equal(original, encode('initial'));
  await hostWrite(device, key, path, encode('✓'), original);
  assert.equal(read(b, key, path), '✓');
  assert.ok(!workspace(a, key).fileAt(path).exists);
  await assert.rejects(hostWrite(device, id, path, '', original), /changed/);
  await assert.rejects(hostWrite(device, id, path, ''), /changed/);
  await hostWrite(device, id, 'empty.txt', '');
  assert.equal(await hostRead(device, key, 'empty.txt'), '');
  for (const bad of ['../escape', 'C:/other', '/absolute', 'a/../../x', 'a\\..\\b', '%2e%2e/x']) {
    await assert.rejects(hostWrite(device, id, bad, ''), /relative/);
  }
  await assert.rejects(hostFiles(device, 'project:missing', ''), /not hosted/);
});

test('files a reply names come from the computer the chat runs on', async () => {
  const [a, b] = await two();
  const p = store(b, 'projects').create('Code', 'default', { device: idOf(b), path: 'C:/code' });
  const id = chat(b, 'look', '![Shot](.scratch/shot.png)', { projectId: p });
  const place = `project:${p}`;
  const pixels = crypto.randomBytes(700 * 1024);
  const put = (path, bytes) => {
    const ws = workspace(b, place);
    if (!ws.dir.exists) ws.dir.create({ intermediates: true });
    ws.ensureParent(path);
    ws.fileAt(path).writeSync(bytes.toString('base64'), { encoding: 'base64' });
  };
  put('.scratch/shot.png', pixels);
  put('secret.txt', Buffer.from('no'));
  const page = (path, text) => put(path, Buffer.from(text));
  page('site/index.html', '<link rel="stylesheet" href="css/main.css?v=2"><script src="./app.js"></script><a href="other.html">x</a><img src="https://example.com/a.png">');
  page('site/css/main.css', 'body{background:url(../img/bg.png)} @import "more.css";');
  page('site/css/more.css', 'p{}');
  page('site/app.js', 'import "./lib/util.js"; img.src = "img/hero.png"; const up = "../../../../etc/x.png";');
  page('site/lib/util.js', '');
  page('site/img/bg.png', 'bg');
  page('site/img/hero.png', 'hero');
  page('site/other.html', 'other');
  a.use('@/lib/devices/hosted').startHosted();
  await a.use('@/lib/devices/reach').checkAll();
  await until(() => chats(a)[id], 'the list');
  const { fetchHostImage, hostFiles, bringFile, bringPage } = a.use('@/lib/devices/replyFiles');
  const { File } = a.use('expo-file-system');
  const bytes = async (uri) => Buffer.from(await new File(uri).bytes());
  const uri = await fetchHostImage(id, '.scratch/shot.png');
  assert.ok(uri, 'it came');
  assert.ok((await bytes(uri)).equals(pixels), 'whole, in more than one piece');
  assert.equal(await fetchHostImage(id, 'missing.png'), null);
  // Files are listed as they are there, and come when they're opened.
  const copies = `host:${id}`;
  const list = await hostFiles(id, ['secret.txt', 'missing.txt', '../../outside.txt']);
  assert.deepEqual(list.map((f) => f && [f.path, f.size]), [['secret.txt', 2], null, null]);
  assert.equal(read(a, copies, 'secret.txt'), null, 'listing brings nothing');
  assert.equal(await bringFile(id, './secret.txt'), 'secret.txt');
  assert.equal(read(a, copies, 'secret.txt'), 'no');
  await assert.rejects(bringFile(id, 'missing.txt'), /no longer on/);
  put('secret.txt', Buffer.from('changed'));
  await bringFile(id, './secret.txt');
  assert.equal(read(a, copies, 'secret.txt'), 'changed', 'a new version replaces the copy');
  // A page comes with what it loads, but not with what it only links to.
  assert.equal(await bringPage(id, 'site/index.html'), 'site/index.html');
  for (const p of ['css/main.css', 'css/more.css', 'app.js', 'lib/util.js', 'img/bg.png', 'img/hero.png']) assert.notEqual(read(a, copies, `site/${p}`), null, p);
  assert.equal(read(a, copies, 'site/other.html'), null);
  // Nothing outside the workspace is given out, whatever the other side asks.
  const { hostedHandlers } = b.use('@/lib/devices/hosted');
  await assert.rejects(hostedHandlers['reply.file']({ id, path: '../../other.png', offset: 0 }), /outside/);
  // Away, the copies stand in, also once they're no longer fresh.
  b.online = false;
  await a.use('@/lib/devices/reach').checkAll();
  const now = Date.now;
  Date.now = () => now() + 60_000;
  try {
    assert.equal(await fetchHostImage(id, '.scratch/shot.png'), uri);
    assert.equal(await bringPage(id, 'site/index.html'), 'site/index.html');
    assert.equal((await hostFiles(id, ['secret.txt']))[0].size, 7);
    await assert.rejects(bringFile(id, 'site/other.html'), /reached/);
  } finally {
    Date.now = now;
  }
});

test('a synced project given a folder moves to that computer', async () => {
  const [a, b] = await two();
  const p = store(a, 'projects').create('Code');
  const id = chat(a, 'hi', 'hello', { projectId: p });
  await sync(a, b);
  store(b, 'projects').setFolder(p, idOf(b), 'C:/code');
  a.use('@/lib/devices/hosted').startHosted();
  await sync(a, b);
  assert.ok(store(a, 'projects').projects[p] && chats(a)[id], 'nothing is deleted by it');
  await a.use('@/lib/devices/reach').checkAll();
  const { hostOfProject } = a.use('@/lib/devices/listing');
  await until(() => hostOfProject(p)?.id === idOf(b), 'the project to be the computer’s');
  assert.deepEqual(said(chats(b)[id]), ['hi', 'hello']);
  assert.deepEqual(said(chats(a)[id]), ['hi', 'hello']);
});

test('sync base64 and workspace hashing match the platform ones, edges included', async () => {
  const d = makeDevice('Phone');
  const { toBase64 } = d.use('@/lib/devices/files');
  const { base64EncodeBytes } = d.use('@/lib/subscriptions/pkce');
  const { sha256HexText } = d.use('@/lib/devices/hashing');
  const b64 = (bytes) => Buffer.from(bytes).toString('base64');
  for (const len of [0, 1, 2, 3, 4, 5, 6, 8189, 8190, 8191, 16380, 65535, 512 * 1024 + 1]) {
    const bytes = new Uint8Array(crypto.randomBytes(len));
    assert.equal(toBase64(bytes), b64(bytes), `base64 of ${len} bytes`);
    assert.equal(base64EncodeBytes(bytes), b64(bytes));
  }
  const every = new Uint8Array(256).map((_, i) => i);
  assert.equal(toBase64(every), b64(every), 'all byte values');
  // The sync hash is the plain SHA-256 in hex, the same whether the pure-JS or the platform path runs.
  for (const n of [0, 10, 4095, 4096, 100_000]) {
    const text = 'x'.repeat(n) + 'ünïcødé';
    assert.equal(await sha256HexText(text), crypto.createHash('sha256').update(text).digest('hex'), `hash of ${n} chars`);
  }
});

test('a chat sent to the other device is its store copy without what stays local', async () => {
  const d = makeDevice('Phone');
  const chats = store(d, 'chats');
  const id = chats.create('ep', 'm');
  chats.rename(id, 'one');
  chats.addMessage(id, { role: 'user', content: [{ type: 'text', text: 'hi' }], status: 'done' });
  const c = store(d, 'chats').conversations[id];
  const sent = d.use('@/lib/devices/sources').exportChat(c);
  assert.equal(JSON.parse(JSON.stringify(sent)).title, 'one');
  for (const local of ['observed', 'queue', 'snapshot']) assert.equal(local in sent, false, local);
  // What it does share is the store's own data, read as the request serializes it.
  assert.equal(sent.messages[0].content[0].text, 'hi');
});

// ---- The always-on agent ----------------------------------------------------------------------

test('new approvals sync before normal chat settling on a reachable phone', async () => {
  const [phone, pc] = await two();
  const agent = pc.use('@/store/agent');
  agent.useAgent.getState().configure({ ...pc.use('@/lib/agent/core').AGENT_DEFAULTS, endpointId: 'ep', model: 'm', runOn: idOf(pc), timezone: 'Asia/Singapore' });
  await pc.use('@/lib/devices/reach').checkAll();
  const engine = pc.use('@/lib/devices/sync');
  engine.startSync();
  await until(() => engine.useSyncStatus.getState().devices[idOf(phone)]?.at, 'initial sync');
  const unrelated = chat(pc);
  const start = Date.now();
  agent.patchAgent((s) => ({ ...s, asks: [{ id: 'q', kind: 'approval', status: 'pending', title: 'Task' }] }));
  await until(() => phone.use('@/store/agent').theAgent()?.state.asks[0]?.id === 'q', 'priority approval', 900);
  console.log('Approval delivery in simulated pair (ms):', Date.now() - start);
  assert.equal(chats(phone)[unrelated], undefined);
  await until(() => chats(phone)[unrelated], 'normal sync still runs');
});

test('the agent syncs: settings from either device, what it does from the one it lives on', async () => {
  const [phone, pc] = await two();
  const agentIn = (d) => d.use('@/store/agent').theAgent();
  const configure = (d, c) => d.use('@/store/agent').useAgent.getState().configure(c);
  configure(phone, {
    name: 'Agent', instructions: '', endpointId: 'ep', model: 'm', runOn: idOf(pc), paused: false, everyHours: 3, from: '08:00', to: '22:00',
    timezone: 'Asia/Singapore', maxRuns: 12, maxSteps: 40, watch: { apps: true, clanker: true },
  });
  await sync(phone, pc);
  assert.equal(agentIn(pc).config.name, 'Agent');

  // The computer works while the phone pauses it: both stay.
  const thread = chat(pc, 'Agent', 'hello', { agent: { id: 'main', role: 'thread' } });
  pc.use('@/store/agent').patchAgent((s) => ({ ...s, threadId: thread, lastCheck: 5 }));
  configure(phone, { paused: true });
  await sync(phone, pc);
  await sync(pc, phone);
  for (const d of [phone, pc]) {
    assert.deepEqual([agentIn(d).config.paused, agentIn(d).state.lastCheck, agentIn(d).state.threadId], [true, 5, thread]);
    assert.equal(chats(d)[thread].agent.role, 'thread');
  }

  // A background run works in the folder of the agent's chat, on every device.
  const run = chat(pc, 'Check-in', 'ok', { agent: { id: 'main', role: 'run', thread } });
  write(pc, `chat:${thread}`, 'notes/index.md', 'likes tea');
  assert.equal(pc.use('@/lib/projects').workspaceKeyOf(chats(pc)[run]), `chat:${thread}`);
  await sync(pc, phone);
  await until(() => read(phone, `chat:${thread}`, 'notes/index.md') === 'likes tea');
  store(pc, 'chats').remove(run);
  assert.equal(read(pc, `chat:${thread}`, 'notes/index.md'), 'likes tea');

  pc.use('@/store/agent').useAgent.getState().remove('main');
  await sync(pc, phone);
  assert.equal(agentIn(phone), undefined);
});

test('allowing what the agent asked for from another device needs full access there', async () => {
  for (const access of ['full', 'sync']) {
    const [phone, pc] = await two(access);
    const did = [];
    pc.use('@/lib/agent/bridge').setActHere((a) => did.push(a));
    const { RemoteDevice } = phone.use('@/lib/devices/client');
    const device = phone.use('@/store/devices').useDevices.getState().devices.find((d) => d.id === idOf(pc));
    const asked = new RemoteDevice(device).app('agent.act', { type: 'allow', id: 'q' });
    if (access === 'full') {
      await asked;
      assert.deepEqual(did, [{ type: 'allow', id: 'q' }]);
    } else {
      await assert.rejects(asked);
      assert.deepEqual(did, []);
    }
  }
});


// ---- Closing the run ---------------------------------------------------------------------------
// A timer the app left running and still holding the event loop makes `node --test` print every test
// and then wait for it for ever, so a run looks finished and never says so. What runs out by itself
// soon (a debounced save, a send that waits to be taken back) is no business of this: give it a few
// seconds and ask again. A poll or retry that never runs out needs noHold (src/lib/devices/timers.ts).
test('nothing left behind keeps the process from closing', async () => {
  const held = () => [...longTimers.values()].filter((t) => t.timer.hasRef());
  const end = Date.now() + 8000;
  while (held().length && Date.now() < end) await wait(200);
  const still = held();
  // Let the run close and say so, rather than pass the failing test and then wait for the poll.
  for (const t of still) t.timer.unref();
  assert.deepEqual(still.map((t) => `${t.kind} of ${t.ms}ms @ ${t.where}`), [], 'These timers hold the event loop open: give them noHold (src/lib/devices/timers.ts).');
});
