// Exercise the real agent loops with scripted provider turns, no network or React Native.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function harness(turn, parallelism = 1, shell) {
  let id = 0;
  const same = (x) => x;
  const noop = () => {};
  const settings = { subagentParallelism: parallelism, subagentMaxDepth: 2, subagentModels: [], maxSteps: 12 };
  const endpoint = { id: 'e', type: parallelism === 1 ? 'local' : 'openai', models: ['m'] };
  const ctx = { conversationId: 'chat', messageId: 'reply', callId: 'top', signal: new AbortController().signal };
  const deps = {
    useSettings: { getState: () => settings, subscribe: noop }, resolveTaskModel: noop,
    useChats: { getState: () => ({ patchTool: noop }) }, engineSync: (_, f) => f, whereItRuns: (_, f) => f,
    apiKeys: { get: noop }, uid: () => String(++id), clip: same, localToolsOn: () => true,
    subagentSystemPrompt: noop, resolveEffort: noop, resolveBudget: noop, modelMediaInputs: noop, optionsForModel: noop,
    compressionLimits: () => ({ trigger: 50000, target: 10000 }), tokensOf: () => 0, estimateFor: (_, __, n) => n,
    CHARS_PER_TOKEN: 4, buildWire: same, unitsOf: same, withRequest: same, untilAborted: same, recordMeasure: noop,
    cutOff: (result) => result.truncated, isOverflow: noop, isDraft: () => false, stepStats: noop, interruptContent: same, isSubscriptionType: () => false,
    forgetMeasure: noop, forgetAgent: noop, observerFor: noop, withReasoning: same, withText: (c, text) => [...c, { type: 'text', text }],
    messageText: ({ content }) => content.map((p) => p.text).join(''),
    availableTools: () => [{}], getAdapter: () => ({ stream: async ({ messages, onToken, onReasoning }) => {
      const result = turn(messages[0].content[0].text, JSON.stringify(messages));
      if (typeof result === 'string') onToken(result);
      if (result.thought) {
        onReasoning(result.thought);
        return { toolCalls: [], truncated: 'output' };
      }
      return { toolCalls: typeof result === 'string' ? [] : [{ ...result, id: String(++id) }] };
    } }),
    executeTool: (call, context) => call.name === 'run_shell' ? shell(context.signal) : tools[call.name === 'spawn_agent' ? 'spawnAgent' : 'messageAgent'].run(call.input, { ...context, callId: call.id }),
  };
  function load(file) {
    const source = readFileSync(new URL(`../src/lib/${file}.ts`, import.meta.url), 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    new Function('exports', 'require', js)(exports, () => deps);
    return exports;
  }
  Object.assign(deps, load('cutThinking'));
  const tools = load('tools/agents');
  Object.assign(deps, tools, { defaultAgentModel: () => ({ endpoint, model: 'm' }) });
  const runtime = load('subagents');
  const next = async () => {
    if (!runtime.hasReports('chat')) await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(), 1500);
      const off = runtime.onAgentsChange('chat', () => { clearTimeout(timer); off(); resolve(); });
    });
    const reports = runtime.takeReports('chat');
    assert.ok(reports.length, 'no message arrived');
    return reports;
  };
  return { ...runtime, tools, next, start: () => tools.spawnAgent.run({ description: 'Top', prompt: 'top' }, ctx),
    send: (agent, message) => tools.messageAgent.run({ agent, message }, ctx) };
}
const msg = (agent, message, wait = false) => ({ name: 'message_agent', input: { agent, message, wait } });
const spawn = { name: 'spawn_agent', input: { description: 'Leaf', prompt: 'leaf' } };

test('a subagent cut off mid-thinking goes on, and gives up after a few tries', async () => {
  let turns = 0;
  const h = harness(() => (turns++ ? 'finished' : { thought: 'planning' }));
  await h.start();
  assert.match(JSON.stringify(await h.next()), /finished/);
  assert.equal(turns, 2);
  let stuck = 0;
  const s = harness(() => (stuck++, { thought: 'planning' }));
  await s.start();
  await s.next();
  assert.equal(stuck, 3);
});

test('leaf can ask but cannot delegate or ask the user', () => {
  const { tools } = harness();
  assert.equal(tools.spawnAgentSpec(2), null);
  assert.equal(tools.isSubagentExcluded('message_agent'), false);
  assert.equal(tools.isSubagentExcluded('ask_user'), true);
  assert.ok(tools.messageAgentSpec(2).parameters.properties.wait);
  assert.ok(!tools.messageAgentSpec(0).parameters.properties.wait);
});

for (const slots of [1, 3]) test(`nested escalation, progress and final report (${slots} slots)`, async () => {
  let top = 0, leaf = 0, handle;
  const h = harness((brief, history) => {
    if (brief === 'leaf') {
      if (!leaf++) return msg('parent', 'choose a color', true);
      assert.match(history, /use blue/);
      return 'leaf completed';
    }
    if (!top++) return spawn;
    if (!history.includes('choose a color')) return 'waiting';
    handle = history.match(/your subagent (agent-\w+)/)[1];
    if (!history.includes('blue selected')) return msg('parent', 'need user decision', true);
    if (!history.includes('use blue')) return msg(handle, 'use blue');
    if (!history.includes('leaf completed')) return 'waiting';
    if (!history.includes('milestone')) return msg('parent', 'milestone');
    return 'top completed';
  }, slots);
  await h.start();
  const [q] = await h.next();
  assert.equal(q.output, 'need user decision');
  assert.equal(q.kind, 'question');
  assert.equal(leaf, 1);
  assert.ok((await h.send(handle, 'skip parent')).isError);
  await h.send(q.handle, 'blue selected');
  const events = await h.next();
  if (events.length === 1) events.push(...await h.next());
  assert.deepEqual(events.map((r) => r.output), ['milestone', 'top completed']);
  assert.equal(events[0].kind, 'progress');
  assert.equal(h.hasAgentWork('chat'), false);
});

test('ignored question gets one reminder, then no implicit approval', async () => {
  const h = harness((_, history) => history.includes('No decision received') ? 'blocked' : msg('parent', 'permission?', true));
  await h.start();
  await h.next();
  h.remindWaitingAgents('chat');
  assert.match((await h.next())[0].output, /Still waiting/);
  h.remindWaitingAgents('chat');
  assert.equal((await h.next())[0].output, 'blocked');
});

test('stop releases a paused agent without a late report', async () => {
  const h = harness(() => msg('parent', 'decision?', true));
  await h.start();
  await h.next();
  h.stopChatAgents('chat');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(h.hasAgentWork('chat'), false);
});

const workflowStep = (h, signal = new AbortController().signal) => h.runWorkflowAgent({
  conversationId: 'chat', runId: 'run1', stepId: 's1', title: 'Bump', prompt: 'Bump', signal,
});

test('workflow agents return to the runner without posting to the chat', async () => {
  const h = harness(brief => `done: ${brief}`);
  const result = await workflowStep(h);
  assert.equal(result.status, 'done', result.output);
  assert.match(result.output, /done: Bump/);
  assert.equal(h.hasReports('chat'), false);
});

test('workflow questions do not wait on an absent parent', async () => {
  let turns = 0;
  const h = harness((_, history) => ++turns === 1 ? msg('parent','which branch?',true) : history.includes('no agent above you') ? 'FAILED: ambiguous branch' : 'wrong');
  const result = await workflowStep(h, AbortSignal.timeout(2000));
  assert.match(result.output, /FAILED: ambiguous branch/);
});

test('stopping a workflow aborts its running agent tool', async () => {
  const c = new AbortController();
  let aborted = false;
  const h = harness(() => ({name:'run_shell',input:{command:'sleep'}}), 1, signal => new Promise(resolve => {
    signal.addEventListener('abort', () => {aborted = true; resolve({output:'Stopped',isError:true});});
    c.abort();
  }));
  const result = await workflowStep(h,c.signal);
  assert.equal(result.status, 'stopped');
  assert.equal(aborted,true);
});
