import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

function load(file, stubs) {
  const source = readFileSync(path.join(root, file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const require = (name) => {
    if (name in stubs) return stubs[name];
    throw new Error(`${file} imports ${name}, which the test doesn't stub`);
  };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: file })(require, module, module.exports);
  return module.exports;
}

const { overview, taskActivity, agentUsage } = load('src/components/swarmView.ts', {});

test('board prioritizes blockers and shows milestones only from the current attempt', () => {
  const task = { id: 'a', status: 'running', owner: 'w1', startedAt: 10, dependsOn: [], brief: 'Check links' };
  const run = { status: 'running', tasks: { a: task, b: { id: 'b', status: 'blocked' } }, order: ['a', 'b'], messages: [] };
  assert.equal(overview(run, {}).tasks[0].id, 'b');
  assert.equal(overview(run, {}).status, 'Blocked');
  run.messages.push({ at: 5, taskId: 'a', from: 'w1', kind: 'blocker', text: 'Old problem' });
  assert.deepEqual(taskActivity(run, task), { steps: 1, text: 'Check links' });
  run.messages.push({ at: 11, taskId: 'a', from: 'w1', kind: 'finding', text: 'Found links' });
  assert.deepEqual(taskActivity(run, task), { steps: 2, text: 'Found links' });
  task.status = 'done';
  task.result = 'Passed';
  assert.deepEqual(taskActivity(run, task), { steps: 3, text: 'Passed' });
});

test('usage keeps active zero-token agents visible and never counts cache twice', () => {
  const agents = core.rosterFor(20, 'lead', 'worker');
  assert.equal(agentUsage({ agents }).peak, 1);
  Object.assign(agents[0], { input: 150, cached: 120, output: 10 });
  Object.assign(agents[1], { status: 'working', taskId: 'a' });
  Object.assign(agents[2], { input: 250, output: 30 });
  const { busy, idle, peak } = agentUsage({ agents });
  assert.equal(peak, 280);
  assert.equal(idle.length, 17);
  assert.deepEqual(busy.map((r) => r.tokens), [160, 0, 280]);
});

const globMatch = load('src/lib/tools/globMatch.ts', {});
const core = load('src/lib/swarm/core.ts', { '../tools/globMatch': globMatch });
const { orchestrateSwarm } = load('src/lib/swarm/orchestrator.ts', { './core': core });

const draft = (id, extra = {}) => ({ id, title: `Task ${id}`, brief: `Do ${id}`, role: 'Builder', deliverable: 'A result', acceptance: 'It works', scope: [], dependsOn: [], ...extra });
const planJson = (tasks, extra = {}) => JSON.stringify({ summary: 'A plan', tasks, verification: 'Run the checks', ...extra });
const tokens = (n = 0) => ({ calls: 1, input: 10 + n, output: 5 + n, cached: n });
const tick = () => new Promise((r) => setTimeout(r, 1));
async function until(cond, label = 'condition') {
  for (let i = 0; i < 1000; i++) {
    if (cond()) return;
    await tick();
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function makeRun(overrides = {}) {
  const teamSize = overrides.options?.teamSize ?? 3;
  const run = {
    id: 'sw_run',
    conversationId: 'c1',
    goal: 'Ship the feature',
    status: 'planning',
    phase: 'Waiting',
    options: { teamSize, verify: true, ...(overrides.options ?? {}) },
    endpointId: 'e1',
    model: 'lead-model',
    createdAt: 1,
    agents: core.rosterFor(teamSize, 'lead-model', 'worker-model'),
    tasks: {},
    order: [],
    messages: [],
    seq: 0,
    stats: core.ZERO_STATS(),
    fixes: 0,
    ...overrides,
  };
  run.options.teamSize = teamSize;
  return run;
}

function harness(run) {
  let current = run;
  const port = {
    load: () => current,
    commit: (_id, fn) => {
      const next = JSON.parse(JSON.stringify(current));
      fn(next);
      current = next;
      return next;
    },
  };
  return { port, get run() { return current; } };
}

test('preferences survive settings reload and apply only to new rosters', () => {
  let persisted = { version: 7, state: { endpoints: [] } };
  const settings = () => load('src/store/settings.ts', {
    zustand: nodeRequire('zustand'),
    'zustand/middleware': nodeRequire('zustand/middleware'),
    '@/lib/providers': {},
    '@/lib/speech/models': {},
    '@/platform/desktop': { isDesktop: () => true },
    '@/lib/swarm/core': core,
    '@/lib/mirror': { mirror() {} },
    '@/lib/secrets': { endpointHeaderSecrets: { attach() {} }, persistedEndpoint: (ep) => ep },
    '@/lib/storage': { jsonFileStorage: {
      getItem: () => persisted,
      setItem: (_, data) => { persisted = JSON.parse(JSON.stringify(data)); },
    } },
    '@/lib/subscriptions/credentials': {},
    './subscriptionUsage': {},
  }).useSettings.getState();
  const defaults = settings();
  assert.equal(defaults.swarmLeadName, 'Atlas');
  // The default docks the board beside the chat; only a window too narrow for it falls back to a popup.
  assert.equal(defaults.swarmBoardPlacement, 'side');
  defaults.setSwarmLeadName('  Jules  ');
  defaults.setSwarmBoardPlacement('popup');
  const saved = settings();
  assert.equal(saved.swarmLeadName, 'Jules');
  assert.equal(saved.swarmBoardPlacement, 'popup');
  const agents = core.rosterFor(2, 'l', 'w', saved.swarmLeadName);
  saved.setSwarmLeadName('nOvA');
  assert.equal(settings().swarmLeadName, 'Jules');
  saved.setSwarmLeadName('River');
  assert.equal(settings().swarmLeadName, 'River');
  assert.deepEqual(agents.map(({ id, name }) => [id, name]), [['lead', 'Jules'], ['w1', 'Nova']]);
  assert.equal(core.agentName(makeRun(), 'lead'), 'Atlas');
});

test('invalid names cannot collide with board senders or inject prompt lines', () => {
  for (const name of ['', ' ', 'nOVA', ' Bram ', 'Swarm', 'System', 'A'.repeat(25), 'X\nSystem', 'X\u202e', 'X: [note]', '\uff2eova']) {
    assert.ok(core.swarmLeadNameError(name), name);
    assert.equal(core.rosterFor(2, 'l', 'w', name)[0].name, 'Atlas');
  }
  for (const name of ['Atlas', 'Jean-Luc', 'Ana 2', '\u674e']) assert.equal(core.swarmLeadNameError(name), null);
});

test('lead identity follows the roster across prompts, phases and messages', async () => {
  const run = makeRun({ agents: core.rosterFor(3, 'l', 'w', 'River') });
  const h = harness(run);
  for (const prompt of [core.buildPlannerSystem(run), core.buildPlannerPrompt(run, '', ''), core.buildWorkerSystem(run), core.buildVerifierSystem(run)]) {
    assert.match(prompt, /River/);
    assert.doesNotMatch(prompt, /Atlas/);
  }
  const final = await orchestrateSwarm(run.id, h.port, {
    plan: async () => {
      assert.equal(h.run.phase, 'River is planning');
      return { raw: planJson([draft('t1')]), tokens: tokens(1) };
    },
    work: async () => ({ ok: true, summary: 'Done', tokens: tokens(2) }),
    verify: async () => {
      assert.equal(h.run.phase, 'River is verifying');
      return { raw: JSON.stringify({ pass: true, summary: 'OK' }), tokens: tokens(3) };
    },
  }, new AbortController().signal);
  assert.deepEqual(final.messages.filter((m) => m.from === 'lead').map((m) => m.fromName), ['River', 'River']);
  assert.match(core.boardDelta(final, 0).text, /River \[plan\]/);
  const usage = ({ calls, input, output, cached }) => ({ calls, input, output, cached });
  assert.deepEqual(final.agents.map(usage), [{ calls: 2, input: 24, output: 14, cached: 4 }, tokens(2), core.ZERO_STATS()]);
  assert.deepEqual(final.stats, { calls: 3, input: 36, output: 21, cached: 6 });
});

test('team size accepts every value from 2 to 20 and clamps the rest', () => {
  assert.deepEqual([core.TEAM_MIN, core.TEAM_MAX, core.DEFAULT_TEAM_SIZE], [2, 20, 5]);
  for (const n of [2, 3, 4, 7, 10, 15, 20]) assert.equal(core.clampTeamSize(n), n);
  assert.equal(core.clampTeamSize(4.4), 4);
  assert.equal(core.clampTeamSize(4.6), 5);
  assert.equal(core.clampTeamSize(21), 20);
  assert.equal(core.clampTeamSize(1), 2);
  assert.equal(core.clampTeamSize(-3), 2);
  assert.equal(core.clampTeamSize(NaN), 5);
  assert.equal(core.maxTasksFor(2), 4);
  assert.equal(core.maxTasksFor(5), 10);
  assert.equal(core.maxTasksFor(12), 24);
  assert.equal(core.maxTasksFor(20), 24);
});

test('roster provides 20 unique named agents with Atlas leading and scales with team size', () => {
  const all = core.rosterFor(20, 'lead', 'worker');
  assert.equal(all.length, 20);
  assert.equal(all[0].name, 'Atlas');
  assert.equal(all[0].kind, 'lead');
  assert.equal(all.filter((a) => a.kind === 'worker').length, 19);
  assert.equal(new Set(all.map((a) => a.name)).size, 20);
  assert.equal(new Set(all.map((a) => a.id)).size, 20);
  assert.equal(new Set(all.map((a) => a.color)).size, 20);
  assert.deepEqual(core.rosterFor(2, 'l', 'w').map((a) => a.name), ['Atlas', 'Nova']);
  assert.equal(core.rosterFor(12, 'l', 'w').length, 12);
  assert.equal(core.rosterFor(99, 'l', 'w').length, 20);
  const run = makeRun({ options: { teamSize: 20, verify: true } });
  run.agents = core.rosterFor(20, 'lead-model', 'worker-model');
  assert.match(core.buildPlannerPrompt(run, '', ''), /Atlas \(lead and verifier\) \+ 19 workers/);
});

// ---- Core: plan parsing, scopes, scheduling, board and prompts ------------------------------------

test('parsePlan pulls JSON out of prose and fences, normalizes ids and fields', () => {
  const raw = 'Here is the plan:\n```json\n' + JSON.stringify({
    summary: 'Split it',
    tasks: [
      { id: 'alpha', title: 'Read the code', role: 'Scout', brief: 'Look around', scope: [], dependsOn: [] },
      { id: 'beta', title: 'Write it', brief: 'Change things', scope: ['src/a.ts', 'src/a.ts'], dependsOn: ['alpha', 'ghost'] },
    ],
    verification: 'Run tests',
  }) + '\n```\nGood luck.';
  const plan = core.parsePlan(raw, 3);
  assert.equal(plan.summary, 'Split it');
  assert.equal(plan.verification, 'Run tests');
  assert.deepEqual(plan.tasks.map((t) => t.id), ['t1', 't2']);
  assert.deepEqual(plan.tasks[1].dependsOn, ['t1']);
  assert.deepEqual(plan.tasks[1].scope, ['src/a.ts']);
  assert.equal(plan.tasks[0].acceptance, 'The deliverable is complete and checked.');
});

test('parsePlan breaks dependency cycles, drops self-deps and caps task count', () => {
  const tasks = Array.from({ length: 12 }, (_, i) => ({
    id: `x${i + 1}`,
    title: `T${i + 1}`,
    brief: 'B',
    dependsOn: i === 0 ? ['x3'] : i === 1 ? ['x1'] : i === 2 ? ['x1'] : [],
  }));
  const plan = core.parsePlan(planJson(tasks), 3);
  assert.equal(plan.tasks.length, 6);
  const ids = new Set(plan.tasks.map((t) => t.id));
  for (const t of plan.tasks) for (const d of t.dependsOn) assert.ok(ids.has(d) && d !== t.id);
  // The acyclic chain still holds: t2 -> t1.
  assert.deepEqual(plan.tasks[1].dependsOn, ['t1']);
  assert.throws(() => core.parsePlan('no json here', 3), /JSON plan/);
  assert.throws(() => core.parsePlan('{"tasks":[]}', 3), /no tasks/);
});

test('parseVerdict normalizes issues and tolerates plain text', () => {
  const v = core.parseVerdict('```json\n{"pass":false,"issues":[{"task":"t1","problem":"Missing test","fix":"Add a test"}, "oops"],"summary":"Almost there"}\n```');
  assert.equal(v.pass, false);
  assert.equal(v.summary, 'Almost there');
  assert.equal(v.issues.length, 2);
  assert.equal(v.issues[0].taskId, 't1');
  assert.equal(v.issues[0].instructions, 'Add a test');
  assert.equal(v.issues[1].problem, 'oops');
  const plain = core.parseVerdict('All good, no issues.');
  assert.equal(plain.pass, false);
  assert.equal(plain.summary, 'All good, no issues.');
  assert.equal(core.parseVerdict('{"pass":true,"issues":[],"summary":"Done"}').pass, true);
});

test('write scopes detect overlap conservatively and guard paths', () => {
  assert.equal(core.scopesOverlap([], ['src/**']), false);
  assert.equal(core.scopesOverlap(['src/a.ts'], ['src/b.ts']), false);
  assert.equal(core.scopesOverlap(['src/a.ts'], ['src/a.ts']), true);
  assert.equal(core.scopesOverlap(['src/**'], ['src/a.ts']), true);
  assert.equal(core.scopesOverlap(['src/lib/'], ['src/lib/x.ts']), true);
  assert.equal(core.scopesOverlap(['**'], ['docs/readme.md']), true);
  assert.equal(core.scopesOverlap(['docs/a.md'], ['src/a.ts']), false);

  assert.equal(core.pathInScope('src/a.ts', ['src/a.ts']), true);
  assert.equal(core.pathInScope('src/lib/a.ts', ['src/**']), true);
  assert.equal(core.pathInScope('src/lib/a.ts', ['src/lib/']), true);
  assert.equal(core.pathInScope('src/a.ts', ['src/b.ts']), false);
  assert.equal(core.pathInScope('src/a.ts', []), false);
  assert.deepEqual(core.writePathsOf('move_path', { from: 'a', to: 'b' }), ['a', 'b']);
  assert.equal(core.writePathsOf('run_shell', { command: 'x' }), null);
});

test('pickReadyTask respects dependencies, write scopes and unblocks the most work first', () => {
  const run = makeRun();
  const add = (d) => {
    const task = core.newTask(d);
    run.tasks[task.id] = task;
    run.order.push(task.id);
  };
  add(draft('t1', { scope: ['src/a.ts'] }));
  add(draft('t2', { scope: ['src/b.ts'] }));
  add(draft('t3', { scope: ['src/c.ts'], dependsOn: ['t1'] }));
  add(draft('t4', { scope: ['src/d.ts'], dependsOn: ['t3'] }));
  // t1 unblocks two tasks, so it goes before t2.
  assert.equal(core.pickReadyTask(run, []).id, 't1');
  // While t1's scope is busy, t2 is picked instead.
  assert.equal(core.pickReadyTask(run, [['src/a.ts']]).id, 't2');
  run.tasks.t1.status = 'done';
  assert.equal(core.pickReadyTask(run, [['src/b.ts']]).id, 't3');
  run.tasks.t3.status = 'done';
  assert.equal(core.pickReadyTask(run, []).id, 't2');
  run.tasks.t2.status = 'done';
  assert.equal(core.pickReadyTask(run, []).id, 't4');
});

test('skipUnreachable cascades through failed prerequisites', () => {
  const run = makeRun();
  for (const d of [draft('t1'), draft('t2', { dependsOn: ['t1'] }), draft('t3', { dependsOn: ['t2'] }), draft('t4')]) {
    run.tasks[d.id] = core.newTask(d);
    run.order.push(d.id);
  }
  run.tasks.t1.status = 'failed';
  assert.deepEqual(core.skipUnreachable(run), ['t2', 't3']);
  assert.equal(run.tasks.t2.status, 'skipped');
  assert.equal(run.tasks.t3.status, 'skipped');
  assert.equal(run.tasks.t4.status, 'todo');
});

test('boardDelta sends only newer messages with a cursor and a compact task table', () => {
  const run = makeRun({ status: 'running', phase: 'Workers are on it' });
  run.tasks.t1 = core.newTask(draft('t1', { title: 'Read', scope: ['src/a.ts'] }), { status: 'done', owner: 'w1', result: 'Found it' });
  run.order = ['t1'];
  run.agents[1].name = 'Nova';
  for (const [from, text] of [['lead', 'plan'], ['w1', 'one'], ['w1', 'two']]) {
    run.seq++;
    run.messages.push({ id: `m${run.seq}`, seq: run.seq, at: run.seq, from, fromName: core.agentName(run, from), kind: from === 'lead' ? 'plan' : 'note', text });
  }
  const first = core.boardDelta(run, 0, 'w2');
  assert.match(first.text, /#1 Atlas \[plan\]: plan/);
  assert.match(first.text, /#3 Nova \[note\]: two/);
  assert.match(first.text, /\(cursor: 3\)/);
  assert.equal(first.cursor, 3);
  assert.match(first.text, /t1 done @Nova: Read \[write: src\/a\.ts\]/);
  const delta = core.boardDelta(run, 3, 'w2');
  assert.doesNotMatch(delta.text, /#1 Atlas/);
  assert.match(delta.text, /No new messages since #3/);
});

test('worker prompts carry only own task, dependency reports and relevant notes', () => {
  const run = makeRun();
  run.tasks.t1 = core.newTask(draft('t1', { title: 'Data layer' }), { status: 'done', owner: 'w1', result: 'Added the model' });
  run.tasks.t2 = core.newTask(draft('t2', { title: 'UI', scope: ['src/ui/**'], dependsOn: ['t1'] }));
  run.tasks.t3 = core.newTask(draft('t3', { title: 'Unrelated' }), { status: 'done', result: 'SECRET-THREE' });
  run.order = ['t1', 't2', 't3'];
  run.seq = 2;
  run.messages.push(
    { id: 'm1', seq: 1, at: 1, from: 'w1', fromName: 'Nova', kind: 'note', taskId: 't1', text: 'API shape is ready' },
    { id: 'm2', seq: 2, at: 2, from: 'w1', fromName: 'Nova', kind: 'done', taskId: 't1', text: 'done t1' }
  );
  const prompt = core.buildWorkerPrompt(run, run.tasks.t2, 2);
  assert.match(prompt, /Your task t2: UI/);
  assert.match(prompt, /Write scope .*src\/ui\/\*\*/);
  assert.match(prompt, /Added the model/);
  assert.match(prompt, /API shape is ready/);
  assert.doesNotMatch(prompt, /SECRET-THREE/);
  assert.doesNotMatch(prompt, /attempt 2/);
  run.tasks.t2.error = 'Tests failed';
  assert.match(core.buildWorkerPrompt(run, run.tasks.t2, 2), /attempt 2.*Tests failed/);
  const readOnly = core.buildWorkerPrompt(run, core.newTask(draft('t4')), 1);
  assert.match(readOnly, /read-only/i);
});

// ---- Orchestrator: parallel DAG, scope serialization, verify/fix, retry, stop ---------------------

test('independent tasks run in parallel, dependents wait, then Atlas verifies', async () => {
  const run = makeRun({ options: { teamSize: 3, verify: true } });
  const h = harness(run);
  const events = [];
  let active = 0;
  let peak = 0;
  const gates = { t1: null, t2: null };
  const makeGate = () => {
    let open;
    const promise = new Promise((r) => (open = r));
    return { promise, open };
  };
  gates.t1 = makeGate();
  gates.t2 = makeGate();
  const models = {
    plan: async () => ({ raw: planJson([draft('t1'), draft('t2'), draft('t3', { dependsOn: ['t1', 't2'] })]), tokens: tokens(1) }),
    work: async (_run, task, agent) => {
      events.push(`start:${task.id}:${agent.name}`);
      active++;
      peak = Math.max(peak, active);
      if (gates[task.id]) await gates[task.id].promise;
      await tick();
      active--;
      events.push(`end:${task.id}`);
      return { ok: true, summary: `did ${task.id}`, files: [`f-${task.id}.ts`], tokens: tokens(2) };
    },
    verify: async (_run, round) => {
      events.push(`verify:${round}`);
      return { raw: JSON.stringify({ pass: true, issues: [], summary: '**All done**' }), tokens: tokens(3) };
    },
  };
  const done = orchestrateSwarm(run.id, h.port, models, new AbortController().signal);
  const has = (prefix) => events.some((e) => e.startsWith(prefix));
  await until(() => has('start:t1:') && has('start:t2:'), 't1 and t2 to start');
  assert.equal(peak, 2, 'two workers should be running t1 and t2 together');
  assert.ok(!has('start:t3:'), 't3 must wait for its dependencies');
  gates.t2.open();
  await until(() => has('end:t2'), 't2 to finish');
  assert.ok(!has('start:t3:'), 't3 still waits for t1');
  gates.t1.open();
  const final = await done;
  const start3 = events.findIndex((e) => e.startsWith('start:t3:'));
  assert.ok(start3 > events.indexOf('end:t1') && start3 > events.indexOf('end:t2'));
  assert.equal(peak, 2);
  assert.equal(final.status, 'done');
  assert.equal(final.summary, '**All done**');
  assert.equal(final.tasks.t1.status, 'done');
  assert.equal(final.tasks.t3.status, 'done');
  assert.equal(final.fixes, 0);
  assert.ok(events.includes('verify:0'));
  // Plan (1 call) + 3 tasks + verifier = 5 model calls; stats sum every role.
  assert.equal(final.stats.calls, 5);
  assert.equal(final.stats.input, 10 + 1 + 3 * 12 + 13);
  assert.equal(final.agents.find((a) => a.id === 'lead').calls, 2);
  assert.equal(final.agents.find((a) => a.id === 'w1').calls, 2);
  assert.ok(final.messages.some((m) => m.kind === 'plan'));
  assert.equal(final.messages.filter((m) => m.kind === 'done').length, 3);
  assert.ok(final.messages.some((m) => m.kind === 'verdict'));
});

test('overlapping write scopes are serialized even when workers are free', async () => {
  const run = makeRun({ options: { teamSize: 5, verify: false } });
  const h = harness(run);
  const events = [];
  let active = 0;
  let peak = 0;
  let open;
  const gate = new Promise((r) => (open = r));
  const models = {
    plan: async () => ({ raw: planJson([draft('t1', { scope: ['src/shared.ts'] }), draft('t2', { scope: ['src/shared.ts'] }), draft('t3', { scope: ['src/other.ts'] })]), tokens: tokens(0) }),
    work: async (_run, task) => {
      events.push(`start:${task.id}`);
      active++;
      peak = Math.max(peak, active);
      if (task.id === 't1') await gate;
      await tick();
      active--;
      events.push(`end:${task.id}`);
      return { ok: true, summary: `done ${task.id}`, tokens: tokens(0) };
    },
    verify: async () => {
      throw new Error('verify should be off');
    },
  };
  const done = orchestrateSwarm(run.id, h.port, models, new AbortController().signal);
  await until(() => events.includes('start:t1') && events.includes('start:t3'), 't1 and t3 to start');
  assert.ok(!events.includes('start:t2'), 't2 conflicts with t1 on src/shared.ts');
  assert.equal(peak, 2);
  open();
  const final = await done;
  assert.ok(events.indexOf('start:t2') > events.indexOf('end:t1'));
  assert.equal(final.status, 'done');
  assert.ok(final.summary.includes('Ship the feature'));
  assert.ok(final.summary.includes('Task t1'));
});

test('verification issues create one fix round, then re-verify and finish', async () => {
  const run = makeRun({ options: { teamSize: 3, verify: true } });
  const h = harness(run);
  const calls = [];
  const models = {
    plan: async () => ({ raw: planJson([draft('t1', { scope: ['src/a.ts'], title: 'Build A' }), draft('t2', { scope: ['src/b.ts'] })]), tokens: tokens(0) }),
    work: async (_run, task, agent) => {
      calls.push(`work:${task.id}:${agent.name}`);
      return { ok: true, summary: `did ${task.id}`, files: task.scope, tokens: tokens(0) };
    },
    verify: async (_run, round) => {
      calls.push(`verify:${round}`);
      if (round === 0) {
        return { raw: JSON.stringify({ pass: false, issues: [{ taskId: 't1', problem: 'Missing edge case', instructions: 'Handle empty input' }], summary: 'Needs one fix' }), tokens: tokens(0) };
      }
      return { raw: JSON.stringify({ pass: true, issues: [], summary: 'Fixed and verified' }), tokens: tokens(0) };
    },
  };
  const final = await orchestrateSwarm(run.id, h.port, models, new AbortController().signal);
  assert.equal(final.status, 'done');
  assert.equal(final.fixes, 1);
  assert.equal(final.summary, 'Fixed and verified');
  assert.equal(calls.filter((c) => c.startsWith('verify:')).length, 2);
  const fix = final.tasks.f1;
  assert.ok(fix);
  assert.equal(fix.fixOf, 't1');
  assert.deepEqual(fix.scope, ['src/a.ts']);
  assert.equal(fix.status, 'done');
  assert.match(fix.brief, /Missing edge case/);
  assert.ok(final.order.indexOf('f1') > final.order.indexOf('t2'));
  assert.ok(final.messages.some((m) => m.kind === 'note' && /Fix round/.test(m.text)));
});

test('issues left after the one fix round are reported as unresolved', async () => {
  const run = makeRun({ options: { teamSize: 3, verify: true } });
  const h = harness(run);
  let verifies = 0;
  const models = {
    plan: async () => ({ raw: planJson([draft('t1')]), tokens: tokens(0) }),
    work: async () => ({ ok: true, summary: 'did it', tokens: tokens(0) }),
    verify: async () => {
      verifies++;
      return { raw: JSON.stringify({ pass: false, issues: [{ taskId: 't1', problem: verifies === 1 ? 'First issue' : 'Still broken', instructions: 'Fix it' }], summary: 'Verified with caveats' }), tokens: tokens(0) };
    },
  };
  const final = await orchestrateSwarm(run.id, h.port, models, new AbortController().signal);
  assert.equal(verifies, 2);
  assert.equal(final.status, 'done');
  assert.equal(final.summary, 'Verified with caveats');
  assert.match(final.verificationNote, /Unresolved after fix round: t1: Still broken/);
  assert.equal(Object.keys(final.tasks).filter((id) => id.startsWith('f')).length, 1);
});

test('a failed attempt retries once, and a twice-failed task skips its dependents', async () => {
  // Retry succeeds.
  const run = makeRun({ options: { teamSize: 3, verify: false } });
  const h = harness(run);
  let tries = 0;
  const models = {
    plan: async () => ({ raw: planJson([draft('t1')]), tokens: tokens(0) }),
    work: async (_run, task, _agent, attempt) => {
      tries++;
      if (task.id === 't1' && attempt === 1) throw new Error('Transient failure');
      return { ok: true, summary: `ok on ${attempt}`, tokens: tokens(0) };
    },
    verify: async () => {
      throw new Error('off');
    },
  };
  const ok = await orchestrateSwarm(run.id, h.port, models, new AbortController().signal);
  assert.equal(tries, 2);
  assert.equal(ok.tasks.t1.status, 'done');
  assert.equal(ok.tasks.t1.attempts, 2);
  assert.match(ok.tasks.t1.result, /ok on 2/);

  // Always blocked: failed after two attempts, dependent skipped, final summary is still produced.
  const run2 = makeRun({ options: { teamSize: 3, verify: false } });
  const h2 = harness(run2);
  const models2 = {
    plan: async () => ({ raw: planJson([draft('t1'), draft('t2', { dependsOn: ['t1'] })]), tokens: tokens(0) }),
    work: async () => ({ ok: true, summary: 'blocked', blockedReason: 'Needs the API key', tokens: tokens(0) }),
    verify: async () => {
      throw new Error('off');
    },
  };
  const bad = await orchestrateSwarm(run2.id, h2.port, models2, new AbortController().signal);
  assert.equal(bad.tasks.t1.status, 'failed');
  assert.equal(bad.tasks.t1.attempts, 2);
  assert.match(bad.tasks.t1.error, /Needs the API key/);
  assert.equal(bad.tasks.t2.status, 'skipped');
  assert.equal(bad.status, 'done');
  assert.ok(bad.messages.some((m) => m.kind === 'blocker'));
  for (const a of bad.agents) assert.notEqual(a.status, 'working');
});

test('stopping aborts running work and leaves a stopped run with what was done', async () => {
  const run = makeRun({ options: { teamSize: 3, verify: true } });
  const h = harness(run);
  const controller = new AbortController();
  let started = false;
  const models = {
    plan: async () => ({ raw: planJson([draft('t1'), draft('t2', { dependsOn: ['t1'] })]), tokens: tokens(0) }),
    work: (_run, task, _agent, _attempt, signal) => {
      started = true;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Stopped')));
      });
    },
    verify: async () => {
      throw new Error('should not verify after stop');
    },
  };
  const done = orchestrateSwarm(run.id, h.port, models, controller.signal);
  await until(() => started, 'work to start');
  controller.abort();
  const stopped = await done;
  assert.equal(stopped.status, 'stopped');
  assert.match(stopped.summary, /stopped/i);
  assert.equal(stopped.tasks.t1.status, 'skipped');
  assert.equal(stopped.tasks.t2.status, 'skipped');
  assert.ok(stopped.agents.filter((a) => a.kind === 'worker').every((a) => a.status === 'stopped'));
  assert.equal(stopped.finishedAt != null, true);
});

test('a planner error marks the run failed with a clear summary and frees the team', async () => {
  const run = makeRun({ options: { teamSize: 3, verify: false } });
  const h = harness(run);
  const models = {
    plan: async () => ({ raw: 'I cannot plan this', tokens: tokens(0) }),
    work: async () => {
      throw new Error('should not run');
    },
    verify: async () => {
      throw new Error('should not verify');
    },
  };
  const bad = await orchestrateSwarm(run.id, h.port, models, new AbortController().signal);
  assert.equal(bad.status, 'error');
  assert.match(bad.error, /JSON plan/);
  assert.deepEqual(bad.stats, tokens(0));
  for (const key of Object.keys(bad.stats)) assert.equal(bad.agents[0][key], bad.stats[key]);
  assert.ok(bad.agents.every((a) => a.status !== 'planning' && a.status !== 'working'));
});

// ---- Store: board posts, blocks, immutability and interrupted-run revival --------------------------

test('swarm store keeps runs, posts board messages, records blocks and revives running runs as stopped', () => {
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k),
  };
  const stubs = {
    zustand: { create: nodeRequire('zustand').create },
    '@/lib/mirror': { mirror: () => {} },
    '@/lib/storage': { uid: () => 'u1' },
    '@/lib/swarm/core': core,
  };
  const storeMod = load('src/store/swarms.ts', stubs);
  const { useSwarms, swarmForChat, runsForChat } = storeMod;
  const run = makeRun({ id: 'sw_a', status: 'running' });
  run.tasks.t1 = core.newTask(draft('t1'));
  run.order = ['t1'];
  useSwarms.getState().create(run);
  assert.equal(swarmForChat(useSwarms.getState(), 'c1').id, 'sw_a');
  assert.equal(runsForChat(useSwarms.getState(), 'c1').length, 1);

  const seq1 = useSwarms.getState().post('sw_a', 'w1', 'note', 'Found the bug', 't1');
  const seq2 = useSwarms.getState().post('sw_a', 'w1', 'note', 'Second note');
  assert.deepEqual([seq1, seq2], [1, 2]);
  useSwarms.getState().block('sw_a', 't1', 'w1', 'Need credentials');
  const after = useSwarms.getState().runs.sw_a;
  assert.equal(after.seq, 3);
  assert.equal(after.tasks.t1.blockedReason, 'Need credentials');
  assert.equal(after.messages.at(-1).kind, 'blocker');
  assert.equal(after.messages.at(-1).taskId, 't1');
  // Earlier snapshots are not mutated by later updates.
  assert.equal(run.messages.length, 0);
  assert.equal(run.seq, 0);

  // An interrupted run saved by a previous session comes back stopped.
  memory.set('clanker-swarms', JSON.stringify({ runs: { sw_b: { ...run, id: 'sw_b', status: 'verifying', seq: 0, agents: core.rosterFor(3, 'l', 'w') } }, active: { c1: 'sw_b' } }));
  const revivedMod = load('src/store/swarms.ts', stubs);
  const revived = revivedMod.useSwarms.getState().runs.sw_b;
  assert.equal(revived.status, 'stopped');
  assert.equal(revived.tasks.t1.status, 'skipped');
  assert.ok(revived.agents.every((a) => a.status === 'stopped'));
  assert.match(revived.messages.at(-1).text, /Interrupted/);
});

// --- role-based orchestration ---

const rolePicks = (planner, worker, verifier = planner) => ({
  planner: { endpointId: 'e1', model: planner, effort: 'high' },
  worker: { endpointId: 'e2', model: worker, effort: 'low' },
  verifier: { endpointId: 'e1', model: verifier, effort: null },
});

test('defaultRoles starts from the chat model, the subagent model and saved efforts', () => {
  const chat = { endpointId: 'e1', model: 'chat-model' };
  const roles = core.defaultRoles(chat, { worker: { endpointId: 'e2', model: 'sub-model' } }, { planner: 'max', worker: 'medium' });
  assert.deepEqual(roles.planner, { endpointId: 'e1', model: 'chat-model', effort: 'max' });
  assert.deepEqual(roles.worker, { endpointId: 'e2', model: 'sub-model', effort: 'medium' });
  assert.deepEqual(roles.verifier, { endpointId: 'e1', model: 'chat-model', effort: null });
  const plain = core.defaultRoles(chat, { worker: null }, {});
  assert.deepEqual(plain.worker, { endpointId: 'e1', model: 'chat-model', effort: null });
});

test('rosterForRoles gives each worker its role model', () => {
  const agents = core.rosterForRoles(3, rolePicks('plan-model', 'fast-model'), 'Atlas');
  assert.deepEqual(agents.map((a) => [a.id, a.name, a.model]), [
    ['lead', 'Atlas', 'plan-model'],
    ['w1', 'Nova', 'fast-model'],
    ['w2', 'Kai', 'fast-model'],
  ]);
});

test('roleModelFor reads a run record and falls back to the fields old runs saved', () => {
  const roles = rolePicks('plan-model', 'fast-model');
  assert.deepEqual(core.roleModelFor({ roles }, 'worker'), roles.worker);
  const legacy = { endpointId: 'e1', model: 'old-lead', workerEndpointId: 'e9', workerModel: 'old-worker', effort: 'high' };
  assert.deepEqual(core.roleModelFor(legacy, 'planner'), { endpointId: 'e1', model: 'old-lead', effort: 'high' });
  assert.deepEqual(core.roleModelFor(legacy, 'worker'), { endpointId: 'e9', model: 'old-worker', effort: 'high' });
  assert.deepEqual(core.roleModelFor(legacy, 'verifier'), { endpointId: 'e1', model: 'old-lead', effort: 'high' });
  assert.deepEqual(core.roleModelFor({ endpointId: 'e1', model: 'only' }, 'verifier'), { endpointId: 'e1', model: 'only', effort: null });
});

test('role defaults persist in settings and follow a deleted endpoint back to null', () => {
  let persisted = { version: 7, state: { endpoints: [] } };
  const settings = () => load('src/store/settings.ts', {
    zustand: nodeRequire('zustand'),
    'zustand/middleware': nodeRequire('zustand/middleware'),
    '@/lib/providers': {},
    '@/lib/speech/models': {},
    '@/platform/desktop': { isDesktop: () => true },
    '@/lib/swarm/core': core,
    '@/lib/mirror': { mirror() {} },
    '@/lib/secrets': { endpointHeaderSecrets: { attach() {}, remove() {} }, persistedEndpoint: (ep) => ep },
    '@/lib/storage': { apiKeys: { remove() {} }, jsonFileStorage: {
      getItem: () => persisted,
      setItem: (_, data) => { persisted = JSON.parse(JSON.stringify(data)); },
    } },
    '@/lib/subscriptions/credentials': { subscriptionAuth: { removeAll: async () => {} } },
    './subscriptionUsage': { useSubscriptionUsage: { getState: () => ({ removeEndpointUsage() {} }) } },
    // removeEndpoint also checks the provider type.
    ...{ '@/lib/providers': { isSubscriptionType: () => false } },
  }).useSettings.getState();
  const first = settings();
  assert.equal(first.swarmRoleModels.worker, null);
  assert.equal(first.swarmRoleEfforts.planner, null);
  first.setSwarmRoleModel('verifier', { endpointId: 'e2', model: 'strict-model' });
  first.setSwarmRoleEffort('worker', 'low');
  const saved = settings();
  assert.deepEqual(saved.swarmRoleModels.verifier, { endpointId: 'e2', model: 'strict-model' });
  assert.equal(saved.swarmRoleEfforts.worker, 'low');
  assert.equal(saved.swarmRoleModels.planner, null);
  saved.upsertEndpoint({ id: 'e2', name: 'Gone', type: 'openai', baseUrl: 'http://x', models: ['strict-model'] });
  settings().removeEndpoint('e2');
  assert.equal(settings().swarmRoleModels.verifier, null);
});
