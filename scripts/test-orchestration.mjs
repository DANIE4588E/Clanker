import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Exercise the actual completion loop without native storage, networking or paid provider calls.
const source = (file) => readFileSync(new URL('../src/lib/' + file + '.ts', import.meta.url), 'utf8');
const compile = (code) =>
  ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
function load(file) {
  const exports = {};
  Function('exports', compile(source(file)))(exports);
  return exports;
}
const core = load('orchestration');
const chat = ts.createSourceFile('chat.ts', source('chat'), ts.ScriptTarget.Latest, true);
const loop = compile(
  chat.statements
    .filter((n) => ts.isFunctionDeclaration(n) && ['runCompletion', 'withRequest', 'handOver', 'writeSummary'].includes(n.name?.text))
    .map((n) => n.getText(chat))
    .join('\n'),
);
const transfer = { name: core.HANDOFF, input: { summary: 'Implement and test' } };
const shell = { name: 'run_shell', input: {} };
function simulate(script, options = {}) {
  const pair = {
    id: 'p',
    name: 'Mix',
    planner: { endpointId: 'a', model: 'strong', effort: 'high' },
    executor: { endpointId: 'b', model: 'cheap', effort: 'low' },
  };
  if (options.effortOnly) pair.executor = { ...pair.planner, effort: 'low' };
  if (options.identical) pair.executor = pair.planner;
  const settings = {
    endpoints: [
      { id: 'a', baseUrl: 'https://example.com', type: 'openai', models: ['strong'] },
      { id: 'b', type: 'gemini', models: ['cheap'] },
    ],
    tools: true,
    orchestrators: [pair],
    ...options.settings,
  };
  const c = {
    id: 'c',
    model: 'strong',
    endpointId: 'a',
    orchestratorId: 'p',
    titled: true,
    messages: [{ role: 'user', content: [] }],
    ...options.chat,
  };
  let serial = 0;
  const requests = [],
    ran = [],
    steps = [],
    compacted = [],
    pills = [],
    controllers = new Map(),
    wrapUps = new Map();
  if (options.expose) options.expose.controllers = controllers;
  const find = (id) => c.messages.find((m) => m.id === id);
  const store = {
    conversations: { c },
    addMessage(_, m) {
      const id = 'm' + ++serial;
      c.messages.push({ ...m, id });
      return id;
    },
    updateMessage(_, id, patch) {
      Object.assign(find(id), patch);
    },
    settleDrafts(_, id, calls) {
      find(id).content.push(...calls);
    },
    patchTool(_, id, part, patch) {
      Object.assign(
        find(id).content.find((p) => p.id === part),
        patch,
      );
    },
    appendStream(_, id, { text }) {
      if (text) find(id).content.push({ type: 'text', text });
    },
    setQueue(_, q) {
      c.queue = q;
    },
    markReplyUnread() {},
    finishThought() {},
  };
  const noop = () => undefined;
  const env = {
    ...core,
    ...load('abort'),
    ...load('providers/modelOptions'),
    ...load('cutThinking'),
    controllers,
    wrapUps,
    useChats: { getState: () => store },
    useSettings: { getState: () => settings },
    resolveOrchestrator: (state, id) => {
      const pair = state.orchestrators.find(p => p.id === id);
      if (!pair) return null;
      const resolve = ref => ({ ...ref, endpoint: state.endpoints.find(e => e.id === ref.endpointId && e.models.includes(ref.model)) });
      const planner = resolve(pair.planner), executor = resolve(pair.executor);
      return planner.endpoint && executor.endpoint ? {pair, planner, executor} : null;
    },
    resolveEffort: () => ({ levels: ['low', 'high'], level: 'low' }),
    resolveBudget: () => 10000,
    askToNotify: noop,
    painted: options.painted ?? (async () => {}),
    availableTools: () => ['read_file', 'run_shell', 'exit_plan_mode', 'tool_call', 'edit_file', 'retrieve_output'].map((name) => ({ name })),
    toolOn: () => true,
    ensureMemoryBase: noop,
    prepareRecall: async () => {},
    ensureSkillBase: noop,
    findSkillsFor: async () => {},
    skillFolder: noop,
    systemPrompt: () => {
      options.onPrepare?.();
      return '';
    },
    compressionLimits: () => ({ trigger: 8000, target: 5000 }),
    tokensOf: () => 2,
    workspaceOf: () => ({}),
    apiKeys: { get: async (id) => 'key-' + id },
    historyTokens: () => 1,
    estimateFor: () => 1,
    realTokens: (key, model) => (options.tooBig?.includes(model) && !compacted.length ? 9000 : 1),
    seedMeasure: noop,
    lastWriters: (messages) =>
      messages.findLast((m) => m.role === 'assistant' && m.steps)?.steps.map((s) => ({ model: s.model, endpointId: s.endpointId })) ?? [],
    compactEnd: () => 'end',
    compactHistory: (_, end, summary, replyId) => compacted.push({ end, summary, replyId }),
    compactRequest: (_, successor) => 'Summarise for ' + successor,
    setCompaction: (_, state) => pills.push(state?.status),
    readAttachmentBase64: noop,
    isOverflow: (e) => e.message === 'overflow',
    autoCompress: () => true,
    writeContextNote: async () => {},
    historyUnits: () => [],
    buildWire: async () => [{ role: 'user', text: 'Task', images: [] }],
    computerStep: noop,
    recordMeasure: noop,
    cutOff: (result) => result.truncated,
    OUTPUT_CUT_OFF: 'cut',
    stepStats: () => ({ input: 1, tokens: 2, ms: 3 }),
    recordStep: (_c, _m, step) => steps.push(step),
    uid: () => String(++serial),
    queueOf: () => c.queue ?? [],
    uploadsIn: noop,
    steers: (m) => m.steer && !m.uploading,
    takeReports: () => [],
    postUserMessage: (_, text) => c.messages.push({ role: 'user', content: [{ type: 'text', text }] }),
    runToolCalls: async (calls, run) => {
      for (const call of calls) await run(call);
    },
    chatMode: () => (c.plan ? 'plan' : 'auto'),
    executeTool: async (call) => {
      ran.push(call.name);
      if (call.name === 'exit_plan_mode') c.plan = undefined;
      return { output: 'ok', isError: options.fail && call.name === 'run_shell' && ran.length <= 3 };
    },
    getAdapter: () => ({
      stream: async (request) => {
        requests.push(request);
        if (requests.length > script.length) throw Error('unexpected extra request');
        let next = script[requests.length - 1];
        if (typeof next === 'function') next = await next({ c, controllers, wrapUps, pair, request });
        if (typeof next === 'string') request.onToken(next);
        if (next.cut != null) {
          if (next.thought) request.onReasoning(next.thought);
          if (next.cut) request.onToken(next.cut);
          return { toolCalls: [], truncated: 'output' };
        }
        return { toolCalls: typeof next === 'string' ? [] : [{ ...next, id: 'call0' }] };
      },
    }),
    interruptContent: (v) => v,
    hasAgentWork: noop,
    stopChatFlows: noop,
    stopChatAgents: noop,
    killChatJobs: noop,
    tellJobs: noop,
    endPhoneRun: noop,
    flushJsonStorage: noop,
    isSubscriptionType: noop,
    memoryOn: noop,
    shouldReviewSkills: noop,
    carryOn: noop,
    keepGoalGoing: noop,
    notifyReplyFinished: noop,
    pauseGoal: noop,
    withAnswerNow: (msgs) => msgs,
    FLUSH_MS: 40,
  };
  const run = Function('exports', ...Object.keys(env), loop + '\nreturn runCompletion;')({}, ...Object.values(env));
  return run('c', options.resume).then(() => ({
    c,
    steps,
    ran,
    requests,
    compacted,
    pills,
    last: c.messages.at(-1),
    busy: controllers.has('c'),
    models: requests.map((r) => r.model),
  }));
}

test('planner answers directly; normal and identical model paths do not orchestrate', async () => {
  const simple = await simulate(['Answer']);
  assert.deepEqual(simple.models, ['strong']);
  assert.equal(simple.last.status, 'done', simple.last.error);
  for (const opts of [{ identical: true }, { chat: { orchestratorId: undefined } }]) {
    const direct = await simulate([shell, 'Done'], opts);
    assert.deepEqual(direct.ran, ['run_shell']);
    assert.equal(direct.last.status, 'done', direct.last.error);
    assert.ok(!direct.requests[0].tools.some((t) => t.name === core.HANDOFF));
  }
});
test('planner cannot execute hidden tools; execution and final review share one reply', async () => {
  const out = await simulate([shell, { name: 'disabled_tool', input: {} }, transfer, shell, transfer, 'Verified']);
  assert.equal(out.last.status, 'done', out.last.error);
  assert.deepEqual(out.ran, ['run_shell', 'run_shell']);
  assert.equal(out.last.content[1].status, 'error');
  assert.equal(out.c.messages.length, 2);
  assert.deepEqual(out.models, ['strong', 'strong', 'strong', 'cheap', 'cheap', 'strong']);
  assert.deepEqual(
    out.steps.map((s) => s.model),
    out.models,
  );
  assert.deepEqual(
    out.requests.map((r) => r.apiKey),
    ['key-a', 'key-a', 'key-a', 'key-b', 'key-b', 'key-a'],
  );
  assert.deepEqual(
    out.requests.map((r) => r.effort),
    ['high', 'high', 'high', 'low', 'low', 'high'],
  );
  assert.equal(out.last.content.at(-1).text, 'Verified');
});
test('a response cut off mid-thinking is carried on with its thoughts, and one cut off while writing is not', async () => {
  const single = { chat: { orchestratorId: undefined } };
  const cut = { cut: '', thought: 'Use a chunk size of 16.' };
  const out = await simulate([shell, cut, shell, 'Done'], single);
  const asked = out.requests.map((r) => r.messages.at(-1).text);
  assert.equal(out.last.status, 'done', out.last.error);
  assert.equal(out.last.interrupted, undefined);
  assert.deepEqual(out.ran, ['run_shell', 'run_shell']);
  assert.match(asked[2], /output token limit[\s\S]*Use a chunk size of 16\./);
  // Only the request right after it.
  assert.doesNotMatch(asked[3], /chunk size/);

  // It gives up after two more tries, the last of them at the lowest effort.
  const stuck = await simulate([cut, cut, cut], { ...single, settings: { endpoints: [
    { id: 'a', baseUrl: 'https://example.com', type: 'openai', models: ['strong'], efforts: { strong: ['minimal', 'low'] } },
  ] } });
  assert.equal(stuck.requests.length, 3);
  assert.deepEqual(stuck.requests.map((r) => r.effort), ['low', 'low', 'minimal']);
  assert.ok(stuck.last.interrupted);

  // Thinking written inline is closed, so the answer isn't read as part of it.
  const inline = await simulate([{ cut: '<think>Plan A' }, 'Done'], single);
  assert.match(inline.requests[1].messages.at(-1).text, /Plan A/);
  assert.equal(inline.last.content.map((p) => p.text).join(''), '<think>Plan A\n</think>\n\nDone');

  const writing = await simulate([{ cut: 'Half an answ', thought: 'Hm.' }], single);
  assert.equal(writing.requests.length, 1);
  assert.ok(writing.last.interrupted);
});
test('executor prose becomes a report, not a second answer', async () => {
  const out = await simulate([transfer, 'Tests passed', 'Checked']);
  assert.match(out.requests.at(-1).messages.at(-1).text, /Tests passed/);
  assert.deepEqual(
    out.last.content.filter((p) => p.type === 'text').map((p) => p.text),
    ['Checked'],
  );
});
test('approval gates execution; repeated verification failure escalates for replanning', async () => {
  const out = await simulate([transfer, { name: 'exit_plan_mode', input: {} }, transfer, shell, shell, transfer, transfer, 'Done'], {
    chat: { plan: {} },
    fail: true,
  });
  assert.equal(out.last.status, 'done', out.last.error);
  assert.deepEqual(out.models, ['strong', 'strong', 'strong', 'cheap', 'cheap', 'strong', 'cheap', 'strong']);
  assert.match(out.steps[5].reason, /failure/);
  assert.equal(out.last.content[0].status, 'error');
});
test('missing pair, disabled tools and incompatible media fail before provider requests', async () => {
  for (const opts of [
    { settings: { orchestrators: [] } },
    { settings: { tools: false } },
    {
      chat: { messages: [{ role: 'user', content: [{ type: 'file', mimeType: 'video/mp4' }] }] },
      settings: {
        endpoints: [
          { id: 'a', baseUrl: 'https://api.openai.com', type: 'openai', models: ['strong'] },
          { id: 'b', type: 'gemini', models: ['cheap'] },
        ],
      },
    },
  ]) {
    const out = await simulate([], opts);
    assert.equal(out.last.status, 'error');
    assert.equal(out.models.length, 0);
  }
});
test('steering, Stop and Answer now interrupt the executor without another action', async () => {
  const steer = await simulate([
    transfer,
    ({ c }) => {
      c.queue = [{ steer: true, text: 'Change course', attachments: [] }];
      return shell;
    },
    'OK',
  ]);
  assert.equal(steer.last.orchestration.reason, 'User correction');
  assert.equal(steer.last.status, 'done', steer.last.error);
  const stop = await simulate([
    transfer,
    ({ controllers }) => {
      controllers.get('c').abort();
      return shell;
    },
  ]);
  assert.equal(stop.last.interrupted, 'Stopped by user');
  assert.deepEqual(stop.ran, []);
  const now = await simulate([
    transfer,
    ({ wrapUps }) => {
      wrapUps.get('c')();
      return shell;
    },
    'Partial',
  ]);
  assert.deepEqual(now.models, ['strong', 'cheap', 'strong']);
  assert.deepEqual(now.ran, []);
});
test('long tasks run until handoff, transfer loops and step limits are bounded', async () => {
  const long = await simulate([transfer, ...Array(65).fill(shell), transfer, 'Reviewed']);
  assert.deepEqual(long.models, ['strong', ...Array(66).fill('cheap'), 'strong']);
  const looped = await simulate([...Array(16).fill(transfer), 'Enough']);
  assert.equal(looped.last.status, 'done', looped.last.error);
  assert.equal(looped.models.length, 17);
  const limit = await simulate([transfer, shell], { settings: { maxSteps: 2 } });
  assert.match(limit.last.interrupted, /2 rounds/);
  assert.deepEqual(limit.ran, []);
});

test('long work outlives many milestones; only handoffs without work are a loop', async () => {
  // Ten stretches up to a milestone: twenty transfers, past the limit, with work done in each.
  const stretches = Array(10).fill([transfer, shell, transfer]).flat();
  const long = await simulate([...stretches, 'Finished']);
  assert.equal(long.last.status, 'done', long.last.error);
  assert.equal(long.ran.length, 10);
  assert.equal(long.last.content.at(-1).text, 'Finished');
  assert.doesNotMatch(long.requests.at(-1).messages.at(-1).text, /limit/);

  const read = { name: 'read_file', failed: false };
  for (const [results, exhausted] of [
    [[read], true],
    [[{ name: 'todo_write', failed: false }], true],
    [[{ name: 'edit_file', failed: true }], true],
    [[{ name: 'edit_file', failed: false }], false],
  ]) {
    const o = new core.Orchestration();
    for (let i = 0; i < 8; i++) {
      o.handoff('plan', false, true);
      o.afterBatch(results);
      o.handoff('report', false, true);
    }
    assert.equal(o.exhausted, exhausted, JSON.stringify(results));
    if (exhausted) assert.match(o.handoff('again', false, true).output, /limit/);
  }
});

test('planner takes over a failed check and delegates integration after its own fix', async () => {
  const fix = { name: 'edit_file', input: { path: 'main' } };
  const out = await simulate([transfer, shell, shell, fix, transfer, shell, transfer, 'Verified'], { fail: true });
  assert.deepEqual(out.models, ['strong', 'cheap', 'cheap', 'strong', 'strong', 'cheap', 'cheap', 'strong']);
  assert.deepEqual(out.ran, ['run_shell', 'run_shell', 'edit_file', 'run_shell']);
  assert.match(out.requests[3].messages.at(-1).text, /Take over/);
  assert.equal(out.last.content[3].status, 'done');
  const o = new core.Orchestration();
  o.handoff('plan', false, true);
  const failure = { name: 'run_shell', failed: true };
  o.afterBatch([failure, failure]);
  assert.equal(o.role, 'executor');
  o.afterBatch([failure]);
  assert.equal(o.role, 'planner');
});

test('plan approval unlocks planner tools only after approval in the same reply', async () => {
  const out = await simulate([shell, { name: 'exit_plan_mode', input: {} }, shell, 'Done'], { chat: { plan: {} } });
  assert.deepEqual(out.ran, ['exit_plan_mode', 'run_shell']);
  assert.equal(out.requests[0].tools.some(t => t.name === 'run_shell'), false);
  assert.equal(out.requests[2].tools.some(t => t.name === 'run_shell'), true);
});

test('only the planner asks for a long cache', async () => {
  const out = await simulate([transfer, shell, transfer, 'Done']);
  assert.deepEqual(out.requests.map((r) => !!r.longCache), [true, false, false, true]);
});

test('same model with distinct efforts still hands off, freezing both role choices', async () => {
  const out = await simulate(
    [
      ({ pair }) => {
        pair.executor.effort = 'high';
        return transfer;
      },
      transfer,
      'Done',
    ],
    { effortOnly: true },
  );
  assert.deepEqual(
    out.requests.map((r) => r.effort),
    ['high', 'low', 'high'],
  );
  assert.deepEqual(
    out.steps.map((s) => s.role),
    ['planner', 'executor', 'planner'],
  );
});

test('overflow retry keeps the executor and does not replay a successful tool', async () => {
  const out = await simulate([
    transfer,
    shell,
    () => {
      throw Error('overflow');
    },
    transfer,
    'Done',
  ]);
  assert.equal(out.last.status, 'done', out.last.error);
  assert.deepEqual(out.ran, ['run_shell']);
  assert.deepEqual(out.models, ['strong', 'cheap', 'cheap', 'cheap', 'strong']);
});

test('a reply resumed on another model keeps what each response before ran on', async () => {
  const old = {
    id: 'old', role: 'assistant', content: [], interrupted: 'Stopped', model: 'before', endpointId: 'z', orchestration: { name: 'Earlier' },
    steps: [{ tokens: 1, ms: 1 }, { tokens: 1, ms: 1, role: 'executor', model: 'small', endpointId: 'y' }],
  };
  const out = await simulate(['Done'], { resume: { resumeMessageId: 'old' }, chat: { messages: [{ role: 'user', content: [] }, old] } });
  const reply = out.c.messages.find((m) => m.id === 'old');
  assert.equal(reply.model, 'strong');
  assert.deepEqual(reply.steps, [
    { tokens: 1, ms: 1, model: 'before', endpointId: 'z' },
    { tokens: 1, ms: 1, role: 'executor', model: 'small', endpointId: 'y', orchestrator: 'Earlier' },
  ]);
  assert.equal(out.steps[0].orchestrator, 'Mix');
});

test('continue resumes an interrupted reply in place under planner review', async () => {
  const out = await simulate(['Checked'], {
    resume: { resumeMessageId: 'old' },
    chat: {
      messages: [
        { role: 'user', content: [] },
        { id: 'old', role: 'assistant', status: 'error', content: [{ type: 'text', text: 'Earlier' }] },
      ],
    },
  });
  assert.equal(out.last.status, 'done', out.last.error);
  assert.equal(out.c.messages.length, 2);
  assert.equal(out.last.content[0].text, 'Earlier');
  assert.match(out.steps[0].reason, /interrupted/);
});

test('a handoff cannot grant an executor permission within a planner batch', () => {
  const controller = new core.Orchestration();
  assert.equal(controller.handoff('write', false, false).isError, true);
  assert.equal(controller.handoff('', false, true).isError, true);
  assert.equal(controller.role, 'planner');
});

test('scheduled prompts use the scheduled model without replacing the destination pair', async () => {
  const out = await simulate([shell, 'Done'], { resume: { scheduled: { endpointId: 'b', model: 'cheap' } } });
  assert.equal(out.last.status, 'done', out.last.error);
  assert.deepEqual(out.models, ['cheap', 'cheap']);
  assert.equal(out.c.orchestratorId, 'p');
  assert.equal(out.last.orchestration, undefined);
});

test('a reply shows before anything slow is prepared for it', async () => {
  const events = [];
  const out = await simulate([() => (events.push('request'), 'Done')], {
    chat: { orchestratorId: undefined },
    painted: async () => events.push('painted'),
    onPrepare: () => events.push('prepare'),
    resume: { complete: () => void events.push('complete') },
  });
  assert.equal(out.last.status, 'done', out.last.error);
  assert.deepEqual(events, ['painted', 'complete', 'prepare', 'request']);
});

test('a message that cannot be completed fails its reply and frees the chat', async () => {
  const out = await simulate([], {
    resume: { complete: () => { throw Error('Folder is gone'); } },
  });
  assert.equal(out.last.status, 'error');
  assert.equal(out.last.error, 'Folder is gone');
  assert.equal(out.requests.length, 0);
  assert.equal(out.busy, false);
});

test('retrying a failed reply keeps its finished steps and asks only for the failed response again', async () => {
  const single = { orchestratorId: undefined };
  const failed = await simulate(
    [
      shell,
      ({ request }) => {
        request.onToken('Half an ans');
        throw Error('No connection');
      },
    ],
    { chat: single },
  );
  assert.equal(failed.last.status, 'error');
  assert.equal(failed.last.error, 'No connection');
  assert.equal(failed.last.failedAt, 1);
  assert.equal(failed.last.content.length, 2);

  const retried = await simulate(['Done'], {
    chat: { ...single, messages: failed.c.messages },
    resume: { resumeMessageId: failed.last.id },
  });
  assert.equal(retried.last.status, 'done', retried.last.error);
  assert.equal(retried.last.id, failed.last.id);
  assert.equal(retried.last.failedAt, undefined);
  assert.deepEqual(retried.ran, []);
  assert.deepEqual(
    retried.last.content.map((p) => p.name ?? p.text),
    ['run_shell', 'Done'],
  );
});

test('nothing is requested until the attachments have uploaded', async () => {
  let finish;
  const uploading = new Promise((resolve) => (finish = resolve));
  let asked = false;
  const run = simulate([() => ((asked = true), 'Seen')], { resume: { complete: () => uploading } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(asked, false);
  finish();
  const out = await run;
  assert.equal(out.requests.length, 1);
  assert.equal(out.last.status, 'done', out.last.error);
});
test('a failed upload ends the reply without a request, and so does Stop while one is under way', async () => {
  const failed = await simulate([], { resume: { complete: () => Promise.reject(Error('Could not attach: too big')) } });
  assert.equal(failed.requests.length, 0);
  assert.equal(failed.last.status, 'error');
  assert.equal(failed.last.error, 'Could not attach: too big');
  assert.equal(failed.busy, false);

  const seen = {};
  const stopped = await simulate([], {
    resume: { complete: () => (setTimeout(() => seen.controllers.get('c').abort(), 5), new Promise(() => {})) },
    expose: seen,
  });
  assert.equal(stopped.requests.length, 0);
  assert.equal(stopped.last.interrupted, 'Stopped by user');
  assert.equal(stopped.busy, false);
});

const SUMMARY = 'Everything that happened in the chat so far.';
const switched = (from, more) => ({
  tooBig: ['cheap'],
  chat: {
    orchestratorId: undefined, model: 'cheap', endpointId: 'b',
    messages: [{ role: 'user', content: [] }, { id: 'old', role: 'assistant', content: [], steps: [from] }, { role: 'user', content: [] }],
  },
  ...more,
});

test('a chat too big for the model it was switched to is summed up by the one before', async () => {
  const out = await simulate([SUMMARY, 'Done'], switched({ model: 'strong', endpointId: 'a' }));
  assert.equal(out.last.status, 'done', out.last.error);
  assert.deepEqual(out.models, ['strong', 'cheap']);
  assert.deepEqual(out.requests.map((r) => r.apiKey), ['key-a', 'key-b']);
  assert.match(out.requests[0].messages.at(-1).text, /Summarise for cheap/);
  assert.deepEqual(out.compacted, [{ end: 'end', summary: SUMMARY, replyId: out.last.id }]);
  assert.deepEqual(out.pills, ['running', undefined]);
  assert.deepEqual(out.last.content.map((p) => p.text), ['Done']);
});

test('no summary is asked for when the chat fits, the model stayed, or the one before is gone', async () => {
  const strong = { model: 'strong', endpointId: 'a' };
  for (const opts of [
    switched(strong, { tooBig: [] }),
    switched({ model: 'cheap', endpointId: 'b' }),
    switched({ model: 'removed', endpointId: 'a' }),
  ]) {
    const out = await simulate(['Done'], opts);
    assert.deepEqual(out.models, ['cheap']);
    assert.equal(out.last.status, 'done', out.last.error);
  }
});

test('a handover that fails goes on without it; Stop ends the reply and Answer now skips to the answer', async () => {
  const strong = { model: 'strong', endpointId: 'a' };
  const failed = await simulate([() => { throw Error('No connection'); }, 'Done'], switched(strong));
  assert.deepEqual(failed.models, ['strong', 'cheap']);
  assert.equal(failed.last.status, 'done', failed.last.error);
  assert.deepEqual(failed.compacted, []);

  const stopped = await simulate([({ controllers }) => (controllers.get('c').abort(), SUMMARY)], switched(strong));
  assert.deepEqual(stopped.models, ['strong']);
  assert.equal(stopped.last.interrupted, 'Stopped by user');
  assert.deepEqual(stopped.compacted, []);
  assert.deepEqual(stopped.pills, ['running', undefined]);

  const now = await simulate([({ wrapUps }) => (wrapUps.get('c')(), SUMMARY), 'Short answer'], switched(strong));
  assert.deepEqual(now.models, ['strong', 'cheap']);
  assert.equal(now.last.status, 'done', now.last.error);
  assert.deepEqual(now.compacted, []);
});
