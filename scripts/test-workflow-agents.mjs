// What workflow agents show and ask: the real launch, graph, subagent loop and ask_user, with only
// the model scripted.
import assert from 'node:assert/strict';
import test from 'node:test';
import { makeDevice } from './devices.mjs';

const until = async (what, get) => {
  for (let i = 0; i < 200; i++) {
    const v = get();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`Never happened: ${what}`);
};

function setup(name, turn, flow = {}) {
  const d = makeDevice(name);
  d.use('@/store/settings').useSettings.setState({
    endpoints: [{ id: 'mock', name: 'Mock', type: 'openai', baseUrl: 'http://mock/v1', models: ['m'] }],
    active: { endpointId: 'mock', model: 'm' },
  });
  let n = 0;
  d.use('@/lib/providers').getAdapter = () => ({
    stream: async (o) => {
      const reply = await turn({ history: JSON.stringify(o.messages), tools: (o.tools ?? []).map((t) => t.name), signal: o.signal, turn: ++n });
      if (typeof reply === 'string') o.onToken(reply);
      // Every step numbers its calls the same way, as some providers do.
      return { toolCalls: typeof reply === 'string' ? [] : [{ id: 'call_0', ...reply }] };
    },
  });
  const notified = [];
  d.use('@/lib/notifications').notifyWorkflow = async (...args) => void notified.push(args);
  const { saveWorkflow, revision } = d.use('@/lib/workflows/library');
  const store = d.use('@/store/workflows');
  const workflow = saveWorkflow({
    id: 'ship',
    updatedAt: 1,
    name: 'Ship',
    slug: 'ship',
    inputs: [],
    steps: [{ id: 'a', title: 'Commit', kind: 'agent', text: 'Commit it' }],
    edges: [],
    ...flow,
  });
  store.useFlowHistory.setState((s) => ({ trusted: { ...s.trusted, [revision(workflow)]: true } }));
  const launch = (opts) => d.use('@/lib/workflows/launch').launchWorkflow({ workflowId: workflow.id, model: { endpointId: 'mock', model: 'm' }, ...opts });
  return {
    d,
    store,
    notified,
    launch,
    workflow,
    revision,
    run: (id) => store.useFlowHistory.getState().runs[id],
    agents: (id) => store.useFlowAgents.getState().runs[id] ?? {},
    asks: (id) => d.use('@/lib/workflows/asks').asksOf(store.useFlowAgents.getState().runs[id]),
  };
}

const ask = (question) => ({ name: 'ask_user', input: { questions: [{ question, options: [{ label: 'dev' }, { label: 'main' }] }] } });

test('an agent asks, the run waits, and the answer reaches it', async () => {
  const h = setup('Asks', ({ history, tools }) => {
    assert.ok(tools.includes('ask_user'));
    return history.includes('Answer: dev') ? 'Committed to dev' : ask('Which branch?');
  }, { questions: true });
  const { runId, done } = h.launch();
  const [{ key, part }] = await until('the question', () => h.asks(runId).length && h.asks(runId));
  assert.equal(key, 'a');
  assert.equal(h.run(runId).status, 'running');
  assert.deepEqual(h.notified, [[runId, 'Ship has a question', 'Which branch?']]);
  // Something typed in the run's chat is for the chat.
  assert.equal(h.d.use('@/lib/tools/ask').answerInWords(h.run(runId).chatId, 'hello'), false);
  h.d.use('@/lib/tools/ask').answerQuestions(part.id, ['dev']);
  await done;
  assert.equal(h.run(runId).status, 'done');
  assert.equal(h.run(runId).logs[0].output, 'Committed to dev');
  const { prompt, run } = h.agents(runId).a;
  assert.match(prompt, /Commit it/);
  assert.deepEqual(run.content.map((p) => p.type), ['tool', 'text']);
  assert.equal(h.asks(runId).length, 0);
});

test('host workflow controls answer the live question once and cancel a waiting run', async () => {
  const h = setup('Paired', ({ history }) => history.includes('Answer: dev') ? 'Selected dev' : ask('Branch?'), { questions: true });
  const api = h.d.use('@/lib/devices/workflowRuns').workflowHandlers;
  const { runId, done } = h.launch();
  await until('host question', () => h.asks(runId).length);
  const snapshot = api['workflow.details']({ runId });
  const [{ part }] = h.d.use('@/lib/workflows/asks').asksOf(snapshot.agents[runId]);
  const request = { runId, partId: part.id, answers: ['dev'], requestId: 'once' };
  api['workflow.answer'](request, { id: 'phone' });
  await done;
  api['workflow.answer'](request, { id: 'phone' });
  assert.equal(h.run(runId).logs[0].output, 'Selected dev');
  const next = h.launch();
  await until('second question', () => h.asks(next.runId).length);
  api['workflow.stop']({ runId: next.runId });
  await next.done;
  assert.equal(h.run(next.runId).status, 'stopped');
});

test('steps asking side by side with the same call id each get their own answer', async () => {
  const h = setup('Parallel', ({ history }) => {
    const step = history.includes('Do one') ? 'one' : 'two';
    const answer = history.match(/Answer: (\w+)/)?.[1];
    return answer ? `${step} got ${answer}` : ask(`For ${step}?`);
  }, {
    questions: true,
    steps: [
      { id: 'one', title: 'One', kind: 'agent', text: 'Do one' },
      { id: 'two', title: 'Two', kind: 'agent', text: 'Do two' },
    ],
  });
  const { runId, done } = h.launch();
  const asks = await until('both questions', () => h.asks(runId).length === 2 && h.asks(runId));
  for (const a of asks) h.d.use('@/lib/tools/ask').answerQuestions(a.part.id, [`x${a.key}`]);
  await done;
  assert.deepEqual(h.run(runId).logs.map((l) => l.output).sort(), ['one got xone', 'two got xtwo']);
});

test('questions are off by default and in scheduled runs', async () => {
  const seen = [];
  const turn = ({ tools }) => (seen.push(tools.includes('ask_user')), 'ok');
  const off = setup('Off', turn);
  await off.launch().done;
  const scheduled = setup('Scheduled', turn, { questions: true });
  await scheduled.launch({ unattended: true }).done;
  assert.deepEqual(seen, [false, false]);
});

test('the switch is part of what the user approves, and leaves older approvals alone', () => {
  const { workflow, revision } = setup('Trust', () => 'ok');
  assert.equal('questions' in workflow, false);
  assert.notEqual(revision(workflow), revision({ ...workflow, questions: true }));
});

test('a failure notifies and stays flagged until its run is opened', async () => {
  const h = setup('Fails', () => 'FAILED: no remote');
  const { runId, done } = h.launch();
  await done.catch(() => {});
  assert.equal(h.run(runId).status, 'error');
  assert.equal(h.run(runId).alert, true);
  assert.equal(h.notified.length, 1);
  assert.equal(h.notified[0][1], 'Ship failed');
  assert.match(h.notified[0][2], /no remote/);
  h.d.use('@/lib/workflows/launch').seenRun(runId);
  assert.ok(!h.run(runId).alert);
});

test('stopping a run that waits on a question ends it without a failure notice', async () => {
  const h = setup('Stops', () => ask('Which branch?'), { questions: true });
  const { runId, done } = h.launch();
  await until('the question', () => h.asks(runId).length);
  h.d.use('@/lib/workflows/launch').stopRun(runId);
  await done.catch(() => {});
  assert.notEqual(h.run(runId).status, 'running');
  assert.ok(!h.run(runId).alert);
  assert.equal(h.asks(runId).length, 0);
  assert.equal(h.notified.length, 1);
});

test('transcripts survive a restart, with one cut short marked as stopped', async () => {
  const h = setup('Restart', () => ask('Which branch?'), { questions: true });
  const { runId } = h.launch();
  await until('the question', () => h.asks(runId).length);
  h.d.use('@/lib/storage').flushJsonStorage();
  const again = makeDevice('Restarted', { disk: h.d.storage });
  const store = again.use('@/store/workflows');
  const agent = store.useFlowAgents.getState().runs[runId].a;
  assert.equal(agent.run.status, 'stopped');
  assert.ok(agent.run.content.every((p) => p.status !== 'running'));
  assert.equal(store.useFlowHistory.getState().runs[runId].alert, true);
  h.d.use('@/lib/workflows/launch').stopRun(runId);
});

test('log keys name their place and pass', () => {
  const { d } = setup('Keys', () => 'ok');
  const { stepPath, stepTurn, stepAt } = d.use('@/lib/workflows/asks');
  assert.deepEqual(stepPath('loop/1/fix'), ['loop', 'fix']);
  assert.equal(stepTurn('loop/1/fix'), '2');
  assert.equal(stepTurn('fix'), '');
  const inner = { id: 'fix', title: 'Fix', kind: 'agent' };
  const run = { workflow: { steps: [{ id: 'loop', kind: 'loop', loop: { limit: 2, graph: { steps: [inner], edges: [] } } }] } };
  assert.equal(stepAt(run, 'loop/1/fix'), inner);
});

// ---- Workflows that start others, and the chat tools that follow them --------------------------

const agent = (id, text, extra = {}) => ({ id, title: id, kind: 'agent', text, ...extra });
const callStep = (workflow, inputs) => ({ id: 'call', title: 'Call it', kind: 'workflow', call: { workflow, inputs } });

/** A child that asks for a branch, and a parent that starts it (by its slash command) between two agents. */
function nested(name, turn, { child = {}, parent = {} } = {}) {
  const h = setup(name, turn, {
    id: 'child', name: 'Child', slug: 'child', inputs: [{ name: 'branch', required: true }],
    steps: [agent('one', 'First on {{inputs.branch}}'), agent('two', 'Second')], edges: [{ from: 'one', to: 'two' }], ...child,
  });
  const { saveWorkflow, revision } = h.d.use('@/lib/workflows/library');
  const outer = saveWorkflow({
    id: 'parent', updatedAt: 0, name: 'Parent', slug: 'parent', inputs: [],
    steps: [agent('pick', 'Pick'), callStep('/child', { branch: '{{steps.pick.output}}' }), agent('after', 'After: {{steps.call.output}}')],
    edges: [{ from: 'pick', to: 'call' }, { from: 'call', to: 'after' }], ...parent,
  });
  const trust = (w) => h.store.useFlowHistory.setState((s) => ({ trusted: { ...s.trusted, [revision(w)]: true } }));
  trust(outer);
  const launchModule = h.d.use('@/lib/workflows/launch');
  const model = { endpointId: 'mock', model: 'm' };
  return {
    ...h, outer, trust, saveWorkflow, launchModule,
    start: (opts) => launchModule.launchWorkflow({ workflowId: 'parent', model, ...opts }),
    log: (id, key) => h.run(id).logs.find((l) => l.key === key),
    childOf: (id) => h.run(h.run(id)?.logs.find((l) => l.key === 'call')?.child),
    tool: async (chat, tool, input = {}) => {
      const t = h.d.use('@/lib/tools/workflows').WORKFLOW_TOOLS.find((x) => x.name === `workflow_${tool}`);
      const { output } = await t.run(input, { conversationId: chat, signal: new AbortController().signal });
      return tool === 'read' ? output : JSON.parse(output);
    },
  };
}
const replies = ({ history }) =>
  history.includes('Pick') ? 'dev' : history.includes('First on dev') ? 'first ok' : history.includes('Second') ? 'child result' : history.includes('After: child result') ? 'all ok' : 'FAILED: unexpected brief';

test('a workflow step runs another workflow and hands on its result', async () => {
  const h = nested('Nested', replies);
  assert.equal(h.outer.steps[1].call.workflow, 'child', 'the slash command is kept as an id');
  const { runId, done } = h.start();
  await done;
  assert.equal(h.run(runId).status, 'done', h.run(runId).error);
  assert.equal(h.childOf(runId).model, 'm', 'the model its run started with');
  assert.equal(h.log(runId, 'call').output, 'child result');
  assert.equal(h.log(runId, 'after').output, 'all ok');
  const child = h.childOf(runId);
  assert.deepEqual(child.parent, { runId, key: 'call' });
  assert.equal(child.inputs.branch, 'dev');
  assert.equal(child.chatId, h.run(runId).chatId);
});

test('switching the chat model stops an inner run too', async () => {
  let chatId;
  const h = nested('Switch', (o) => {
    if (o.history.includes('First on dev'))
      h.d.use('@/store/chats').useChats.setState((s) => ({ conversations: { ...s.conversations, [chatId]: { ...s.conversations[chatId], model: 'switched' } } }));
    return replies(o);
  });
  const started = h.start();
  chatId = started.chatId;
  await started.done;
  assert.equal(h.childOf(started.runId).model, 'm');
  assert.match(h.run(started.runId).error, /model changed/);
});

test('a circle, a missing input and an unknown workflow are refused when saving', () => {
  const h = nested('Refused', replies);
  const child = h.store.useWorkflows.getState().workflows.child;
  assert.throws(() => h.saveWorkflow({ ...child, steps: [callStep('parent')], edges: [] }), /circle: Child . Parent . Child/);
  assert.throws(() => h.saveWorkflow({ ...child, steps: [callStep('child')], edges: [] }), /circle/);
  assert.throws(() => h.saveWorkflow({ ...h.outer, steps: [callStep('child', {})], edges: [] }), /needs a value for branch/);
  assert.throws(() => h.saveWorkflow({ ...h.outer, steps: [callStep('child', { branch: 'x', nope: 'y' })], edges: [] }), /doesn't ask for/);
  assert.throws(() => h.saveWorkflow({ ...h.outer, steps: [callStep('gone')], edges: [] }), /isn't available/);
  assert.throws(() => h.saveWorkflow({ ...h.outer, steps: [callStep('child', { branch: '{{inputs.nope}}' })], edges: [] }), /doesn't ask for/);
});

test('a changed inner workflow needs approval again, which one review covers', async () => {
  const h = nested('Review', replies);
  const child = h.saveWorkflow({ ...h.store.useWorkflows.getState().workflows.child, name: 'Child again' });
  assert.throws(() => h.start({ unattended: true }), /trust \/parent again/);
  const { runId } = h.start();
  assert.equal(h.run(runId).status, 'review');
  assert.deepEqual(h.run(runId).nested.map((n) => n.name), ['Child again']);
  // Changed while the review was open: what was on show isn't what would run.
  const later = h.saveWorkflow({ ...child, name: 'Child three' });
  assert.throws(() => h.launchModule.reviewRun(runId, h.run(runId).revision, true), /changed/);
  const next = h.start().runId;
  h.launchModule.reviewRun(next, h.run(next).revision, true);
  await until('the run', () => h.run(next).endedAt);
  assert.equal(h.run(next).status, 'done', h.run(next).error);
  assert.equal(h.childOf(next).workflow.name, later.name);
});

test('a failure inside is told once, and a retry carries on inside it', async () => {
  let broken = true;
  const seen = [];
  const h = nested('Retry', (o) => {
    if (o.history.includes('First on dev')) seen.push('one');
    return broken && o.history.includes('Second') ? 'FAILED: offline' : replies(o);
  });
  const { runId, done } = h.start();
  await done;
  assert.equal(h.run(runId).status, 'error');
  assert.match(h.run(runId).error, /offline/);
  assert.deepEqual(h.notified.map((n) => n[1]), ['Parent failed']);
  assert.ok(!h.childOf(runId).alert);
  assert.throws(() => h.launchModule.retryRun(h.childOf(runId).id), /Retry the run/);
  broken = false;
  const again = h.launchModule.retryRun(runId);
  await until('the retry', () => h.run(again).endedAt);
  assert.equal(h.run(again).status, 'done', h.run(again).error);
  assert.deepEqual(seen, ['one'], 'the step that had succeeded is not run again');
  assert.equal(h.childOf(again).parent.runId, again);
});

test('chat tools list, wait for, read and stop runs, inner ones included', async () => {
  const h = nested('Tools', (o) => (o.history.includes('Second') ? ask('Go on?') : replies(o)), { child: { questions: true } });
  const { runId, chatId, done } = h.start();
  const status = await h.tool(chatId, 'status', { runId, wait_seconds: 5 });
  assert.equal(status.status, 'running');
  assert.deepEqual(status.waitingForUser, ['Go on?']);
  const { childRunId } = status.steps.find((s) => s.key === 'call');
  assert.deepEqual((await h.tool(chatId, 'status')).map((r) => r.runId), [runId]);
  const text = await h.tool(chatId, 'read', { runId: childRunId, step: 'two' });
  assert.match(text, /## Brief\nSecond/);
  assert.match(text, /\[tool ask_user, running\].*Go on\?/);
  assert.match(await h.tool(chatId, 'read', { runId, step: 'call' }), new RegExp(childRunId));
  await assert.rejects(h.tool(chatId, 'read', { runId, step: 'nope' }), /pick, call/);
  assert.equal((await h.tool(chatId, 'stop', { runId })).status, 'stopped');
  await done;
  assert.equal(h.run(childRunId).status, 'stopped');
  await assert.rejects(h.tool(chatId, 'stop', { runId }), /isn't going/);
  // Another project's chat doesn't reach it.
  h.d.use('@/store/chats').useChats.setState((s) => ({ conversations: { ...s.conversations, other: { ...s.conversations[chatId], id: 'other', projectId: 'p2' } } }));
  await assert.rejects(h.tool('other', 'stop', { runId }), /not found/);
});

test('scheduled runs keep the workflows they start from asking', async () => {
  const tools = [];
  const h = nested('Unattended', (o) => (tools.push(o.tools.includes('ask_user')), replies(o)), { child: { questions: true } });
  await h.start({ unattended: true }).done;
  assert.ok(tools.length === 4 && tools.every((t) => !t));
});

test('a run in review that was cancelled can be reviewed again', () => {
  const h = nested('Again', replies);
  h.store.useFlowHistory.setState({ trusted: {} });
  const { runId } = h.start();
  h.launchModule.stopRun(runId);
  assert.equal(h.run(h.launchModule.retryRun(runId)).status, 'review');
});

test('loops start a run per pass, and history keeps families together', async () => {
  const h = nested('Loop', replies, {
    parent: { steps: [{ id: 'each', title: 'Each', kind: 'loop', loop: { limit: 2, graph: { steps: [callStep('child', { branch: 'dev' })], edges: [] } } }], edges: [] },
  });
  const { runId, done } = h.start();
  await done;
  const kids = h.run(runId).logs.filter((l) => l.child).map((l) => l.child);
  assert.equal(new Set(kids).size, 2);
  const { recordRun, useFlowHistory } = h.store;
  for (let i = 1; i <= 40; i++) recordRun({ ...h.run(runId) ?? useFlowHistory.getState().runs['x1'], id: `x${i}`, logs: [], startedAt: Date.now() + i * 1000 });
  assert.equal(h.run(runId), undefined);
  for (const k of kids) assert.equal(h.run(k), undefined);
});
