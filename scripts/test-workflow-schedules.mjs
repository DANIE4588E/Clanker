/**
 * Tests for a schedule that runs a saved workflow instead of sending its prompt: what the store keeps
 * and what survives a sync, what the runner launches and records, what the claim protocol and Run now
 * make of a device that can't run workflows, and what the schedule tools take.
 *
 * Like scripts/test-schedules.mjs these load the real modules (the schedules store, ./runner,
 * ./targets, ./claims, ./where and the schedule tools) into this process and answer their imports with
 * stubs. The workflow engine is stubbed except for its own input checks, which are loaded for real, so
 * a schedule is held to what a run would actually accept.
 *
 * Run with `node scripts/test-workflow-schedules.mjs`.
 */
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

/** Loads a TypeScript module from src/lib with its imports answered from `stubs`. */
function load(file, stubs = {}) {
  const source = readFileSync(path.join(root, 'src/lib', file), 'utf8');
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

const { create } = nodeRequire('zustand');
const middleware = nodeRequire('zustand/middleware');
let ids = 0;
/** A fresh schedules store (src/store/schedules.ts), kept in memory of its own. */
function loadStore() {
  const memory = new Map();
  const source = readFileSync(path.join(root, 'src/store/schedules.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const stubs = {
    zustand: { create },
    'zustand/middleware': middleware,
    '@/lib/mirror': { mirror: () => {} },
    '@/lib/storage': { jsonFileStorage: { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v), removeItem: (k) => void memory.delete(k) }, uid: () => `s${++ids}` },
  };
  const module = { exports: {} };
  vm.runInThisContext(`(function(require,module,exports){${code}\n})`, { filename: 'schedules.ts' })((n) => stubs[n], module, module.exports);
  return module.exports;
}

const cron = load('schedules/cron.ts');
// The engine's input rules are real, so a schedule is checked against what a run really accepts.
const inputs = load('workflows/inputs.ts');
const hydrated = { persist: { hasHydrated: () => true } };

// Two workflows of the shapes a schedule can run: one with a required input, one with none.
const digest = { id: 'w1', name: 'Digest', slug: 'digest', updatedAt: 1, inputs: [{ name: 'branch', label: 'Branch', required: true }], steps: [], edges: [] };
const loose = { id: 'w2', name: 'Loose', slug: 'loose', updatedAt: 2, inputs: [], steps: [], edges: [] };
const inProject = { id: 'w3', name: 'Release', slug: 'release', projectId: 'p1', updatedAt: 3, inputs: [], steps: [], edges: [] };
// One whose project's folder isn't here, so this device can't tell whether it's trusted.
const away = { id: 'w4', name: 'Away', slug: 'away', projectId: 'p2', away: true, updatedAt: 4, inputs: [], steps: [], edges: [] };
const SOME = { [digest.id]: digest, [loose.id]: loose, [inProject.id]: inProject, [away.id]: away };

/**
 * One device: a real schedules store plus the stores, devices and engine bits a schedule touches.
 * `workflows` is what it has, `trusted` what it has reviewed, `launch` what launching one does,
 * `conversations` its chats, `devices` the ones paired with it (`online` which can be reached).
 */
function world({
  self = 'pc',
  desktop = true,
  devices = [],
  online = {},
  workflows = SOME,
  trusted = {},
  conversations = { c1: { id: 'c1', endpointId: 'e1', model: 'gpt-4o' } },
  projects = { p1: { id: 'p1', name: 'Clanker', path: 'C:/clanker' }, p2: { id: 'p2', name: 'Other', path: 'C:/other' } },
  endpoints = [{ id: 'e1', models: ['gpt-4o'] }],
  answer = () => ({ ok: true }),
  launch,
} = {}) {
  const store = loadStore();
  const launched = [];
  const started = [];
  const calls = [];
  const devicesStub = { selfDeviceId: () => self, useDevices: { getState: () => ({ devices, stayReachable: false }), ...hydrated } };
  const workflowsStub = {
    useWorkflows: { getState: () => ({ workflows }), ...hydrated },
    useFlowHistory: { getState: () => ({ runs: {}, trusted }), ...hydrated },
  };
  const chatsStub = { useChats: { getState: () => ({ conversations }), ...hydrated } };
  const claims = load('schedules/claims.ts', {
    'react-native': { Platform: { OS: 'windows' } },
    '@/platform/desktop': { isDesktop: () => desktop },
    '@/store/devices': devicesStub,
    '@/store/schedules': store,
  });
  const where = load('schedules/where.ts', {
    '@/lib/devices/host': { selfName: () => self.toUpperCase() },
    '@/store/devices': devicesStub,
    '@/store/schedules': store,
    './claims': claims,
  });
  const destination = load('schedules/destination.ts', { '@/store/chats': chatsStub });
  const targets = load('schedules/targets.ts', {
    './destination': destination,
    '@/lib/workflows/inputs': inputs,
    // Trust belongs to one device and one folder, which the real library reads off this machine.
    '@/lib/workflows/library': {
      unapproved: (w) => {
        if (w.broken) throw new Error('its inner workflow is gone');
        return [];
      },
      revision: (w, projectId) => {
        if (w.away) throw new Error('Its project’s folder is on another computer.');
        return `rev:${w.id}:${projectId ?? ''}`;
      },
    },
    '@/store/chats': chatsStub,
    '@/store/workflows': workflowsStub,
  });
  const runner = load('schedules/runner.ts', {
    '@/store/chats': chatsStub,
    './destination': destination,
    'react-native': { AppState: { currentState: 'active', addEventListener() {} } },
    '@/lib/chat': {
      startScheduledRun: (s) => {
        started.push(s.id);
        return { chatId: `chat-${started.length}`, done: Promise.resolve(undefined) };
      },
    },
    '@/lib/devices/client': {
      RemoteDevice: class {
        constructor(d) {
          this.d = d;
        }
        async app(method, body) {
          calls.push([this.d.id, method, body]);
          return answer(this.d, method, body);
        }
      },
    },
    '@/lib/devices/host': { selfName: () => self.toUpperCase() },
    '@/lib/devices/owner': { projectHost: () => undefined },
    '@/lib/devices/reach': { isOnline: (id) => !!online[id], onReached() {} },
    '@/lib/devices/runs': { useHostModels: { getState: () => ({ offers: {} }) } },
    '@/lib/workflows/launch': {
      launchWorkflow: (opts) => {
        launched.push(opts);
        return launch ? launch(opts) : { chatId: 'flow-chat', runId: `run-${launched.length}`, done: Promise.resolve(undefined) };
      },
    },
    '@/platform/desktop': { isDesktop: () => desktop, isWebClient: () => false },
    '@/platform/link': { engineAsync: (_, fn) => fn },
    '@/store/devices': devicesStub,
    '@/store/projects': { useProjects: { getState: () => ({ projects }), ...hydrated } },
    '@/store/schedules': store,
    '@/store/settings': { useSettings: { getState: () => ({ endpoints }), ...hydrated } },
    '@/store/workflows': workflowsStub,
    './claims': claims,
    './cron': cron,
    './targets': targets,
    './where': where,
  });
  const tools = load('tools/schedules.ts', {
    '@/lib/schedules/destination': destination,
    '@/lib/schedules/cron': cron,
    '@/lib/schedules/targets': targets,
    '@/lib/schedules/where': where,
    '@/lib/workflows/inputs': inputs,
    '@/store/chats': chatsStub,
    '@/store/devices': devicesStub,
    '@/store/projects': { useProjects: { getState: () => ({ projects }), ...hydrated } },
    '@/store/schedules': store,
    '@/store/settings': { useSettings: { getState: () => ({ endpoints, active: { endpointId: 'e1', model: 'gpt-4o' } }), ...hydrated } },
    '@/store/workflows': workflowsStub,
  });
  return { store, claims, where, targets, destination, runner, tools, launched, started, calls };
}

const T0 = Date.UTC(2026, 11, 19, 0, 0);
const MIN = 60_000;
const settle = () => new Promise((r) => setTimeout(r, 5));
/** Runs `fn` with Date.now at `t` (moved on with `clock.t`). */
async function at(t, fn) {
  const real = Date.now;
  const clock = { t };
  Date.now = () => clock.t;
  try {
    return await fn(clock);
  } finally {
    Date.now = real;
  }
}
const withSchedules = (d) => ({ permission: 'full', features: ['schedules'], ...d });
const canFlow = (d) => withSchedules({ ...d, features: ['schedules', 'workflows'] });
/** A schedule due at `due`; by default one that runs the Digest workflow with branch=dev. */
const flowAt = (store, due, extra = {}) =>
  store.useSchedules.getState().add({
    title: 'Daily digest',
    prompt: 'Runs the workflow.',
    workflowId: digest.id,
    inputs: { branch: 'dev' },
    when: { at: due },
    timezone: 'UTC',
    enabled: true,
    target: 'same',
    missed: 'catchUp',
    endpointId: 'e1',
    model: 'gpt-4o',
    ...extra,
  });

// ---- The store -----------------------------------------------------------------------------------

test('a schedule of a workflow keeps its id and inputs, and another workflow drops them', () => {
  const w = world();
  const now = () => w.store.useSchedules.getState();
  const id = flowAt(w.store, T0 + MIN);
  const s = now().schedules[id];
  assert.deepEqual([s.workflowId, s.inputs], [digest.id, { branch: 'dev' }]);
  // Another workflow's inputs are its own, so the old ones don't ride along.
  now().update(id, { workflowId: loose.id });
  assert.deepEqual([now().schedules[id].workflowId, now().schedules[id].inputs], [loose.id, undefined]);
  // Inputs for the same workflow stay.
  now().update(id, { workflowId: digest.id, inputs: { branch: 'main' } });
  now().update(id, { title: 'Renamed' });
  assert.equal(now().schedules[id].inputs.branch, 'main');
  // Back to a prompt: both go.
  now().update(id, { workflowId: undefined, inputs: undefined, prompt: 'Summarise the news' });
  assert.deepEqual([now().schedules[id].workflowId, now().schedules[id].inputs, now().schedules[id].prompt], [undefined, undefined, 'Summarise the news']);
});

test('a workflow schedule’s settings, and a run’s id, survive two devices coming together', () => {
  const w = world();
  const id = flowAt(w.store, T0 + MIN, { runOn: 'pc' });
  const mine = w.store.useSchedules.getState().schedules[id];
  // The other copy is older, but has a run this one hasn't seen.
  const theirs = { ...mine, updatedAt: mine.updatedAt - 1000, runCount: 2, lastRun: { slot: String(T0), at: T0, deviceId: 'mate', runId: 'run-9', status: 'done' } };
  const merged = w.store.mergeSchedules(mine, theirs, 'here');
  // Settings (its workflow and inputs) come from the newer one; runs from the one that ran last.
  assert.deepEqual([merged.workflowId, merged.inputs, merged.runCount, merged.lastRun.runId], [digest.id, { branch: 'dev' }, 2, 'run-9']);
});

test('the note kept for an older device says what it is, and reads as one', () => {
  const w = world();
  const note = w.store.workflowNote('Digest');
  assert.match(note, /workflow “Digest”/);
  assert.equal(w.store.isWorkflowNote(note), true);
  assert.equal(w.store.isWorkflowNote('Summarise the news each morning'), false);
});

// ---- What it runs --------------------------------------------------------------------------------

test('a workflow that isn’t here, or inputs that don’t fit, is reported instead of run', () => {
  const w = world();
  const s = { workflowId: digest.id, inputs: { branch: 'dev' } };
  assert.equal(w.targets.targetProblem(s), null);
  // Gone from this device.
  assert.match(w.targets.targetProblem({ ...s, workflowId: 'zz' }).short, /gone/);
  assert.match(w.targets.targetProblem({ ...s, workflowId: 'zz' }).detail, /Edit the schedule/);
  // A required input was never given.
  assert.match(w.targets.targetProblem({ workflowId: digest.id, inputs: {} }).detail, /Missing Branch/);
  // An input the workflow no longer has.
  assert.match(w.targets.targetProblem({ workflowId: loose.id, inputs: { branch: 'dev' } }).detail, /Unknown input/);
  assert.match(w.targets.describeTarget(s), /workflow “Digest” \(\/digest\) with branch=dev/);
  assert.match(w.targets.describeTarget({ workflowId: loose.id }), /workflow “Loose”/);
});

test('what a run is launched with: the schedule’s inputs, model, project, and its own chat', () => {
  const w = world();
  const base = { id: 's1', workflowId: digest.id, inputs: { branch: 'beta34' }, target: 'new', endpointId: 'e1', model: 'gpt-4o' };
  const opts = w.targets.launchOptions({ ...base, projectId: 'p1' });
  assert.equal(opts.scheduleId, 's1');
  assert.equal(opts.unattended, true, 'it runs while the user is away, so it must be trusted already');
  assert.deepEqual(opts.inputs, { prompt: '', branch: 'beta34' }, 'the workflow’s own rules apply to the saved values');
  assert.deepEqual(opts.model, { endpointId: 'e1', model: 'gpt-4o' });
  assert.equal(opts.projectId, 'p1');
  assert.equal(opts.chatId, undefined);
  // Its own chat decides where it runs, so no project is passed with it.
  const same = w.targets.launchOptions({ ...base, target: 'same', chatId: 'c1', projectId: 'p1' });
  assert.equal(same.chatId, 'c1');
  assert.equal('projectId' in same, false);
  // A chat that isn’t here, or isn’t the schedule’s, is left out.
  assert.equal(w.targets.launchOptions({ ...base, target: 'same', chatId: 'gone' }).chatId, undefined);
  assert.equal(w.targets.launchOptions({ ...base, target: 'new', chatId: 'c1' }).chatId, undefined);
  assert.throws(() => w.targets.launchOptions({ ...base, workflowId: 'zz' }), /isn’t on this device/);
  assert.throws(() => w.targets.launchOptions({ ...base, inputs: {} }), /Missing Branch/);
});

test('the inputs shown for it always include the instruction, filled with defaults', () => {
  const w = world();
  assert.deepEqual(w.targets.inputFields(digest).map((f) => f.name), ['prompt', 'branch']);
  assert.deepEqual(w.targets.inputFields(loose).map((f) => f.name), ['prompt']);
  // Shown as they will run, and as they were saved once they no longer fit.
  assert.deepEqual(w.targets.inputRows({ inputs: { branch: 'dev' } }, digest), [['prompt', ''], ['branch', 'dev']]);
  assert.deepEqual(w.targets.inputRows({ inputs: { nope: 'x' } }, digest), [['nope', 'x']]);
});

test('a workflow that hasn’t been trusted here yet says so, and stops once it has', () => {
  const none = world();
  const s = { workflowId: digest.id, projectId: undefined };
  assert.match(none.targets.trustNote(s, digest), /isn’t reviewed and trusted on this device/);
  // Trusting it, for this device and project, is what stops the note.
  const trusted = world({ trusted: { 'rev:w1:': 'me' } });
  assert.equal(trusted.targets.trustNote(s, digest), null);
  assert.match(trusted.targets.trustNote(s, { ...digest, broken: true }), /inner workflow is gone/);
  // Trust for another project doesn't carry over.
  assert.match(trusted.targets.trustNote({ workflowId: inProject.id, projectId: 'p1' }, inProject), /isn’t reviewed/);
  // A project whose folder is elsewhere: this device can't tell, so it says nothing.
  assert.equal(world().targets.trustNote({ workflowId: away.id, projectId: 'p2' }, away), null);
});

// ---- Which device runs it ------------------------------------------------------------------------

test('a claim for a workflow schedule is refused to a device that can’t run workflows', () => {
  const w = world();
  const id = flowAt(w.store, T0 + MIN, { runOn: 'auto' });
  const claim = w.claims.scheduleHandlers['schedule.claim'];
  const old = withSchedules({ id: 'old', platform: 'desktop' });
  const answer = claim({ id, slot: String(T0 + MIN) }, old);
  assert.equal(answer.ok, false);
  assert.match(answer.reason, /workflow/);
  // A device that can run them isn't refused.
  assert.equal(claim({ id, slot: String(T0 + MIN + MIN) }, canFlow({ id: 'mate', platform: 'desktop' })).ok, true);
  // A schedule that sends a prompt is left to it.
  const prompt = flowAt(w.store, T0 + MIN, { runOn: 'auto', workflowId: undefined, prompt: 'p' });
  assert.equal(claim({ id: prompt, slot: String(T0 + MIN) }, old).ok, true);
});

test('only devices that can run workflows are offered for a workflow schedule', () => {
  const devices = [withSchedules({ id: 'a1', name: 'Old', platform: 'desktop' }), canFlow({ id: 'mate', name: 'Mate', platform: 'desktop' }), withSchedules({ id: 'ph', name: 'Phone', platform: 'android' })];
  const w = world({ self: 'pc', devices });
  assert.deepEqual(w.where.deviceChoices(true).map((d) => d.id), ['pc', 'mate'], 'this device, and only the one that can run workflows');
  assert.deepEqual(w.where.deviceChoices().map((d) => d.id), ['pc', 'mate', 'a1', 'ph']);
  assert.deepEqual(w.where.scheduleDevices(devices, true).map((d) => d.id), ['mate']);
  // One from before a device could be picked settles on a device that can run it, though the other
  // computer would otherwise come first.
  assert.equal(w.where.runsOn({ workflowId: digest.id }, 'zz', devices), 'mate');
  assert.equal(w.where.runsOn({}, 'zz', devices), 'a1');
});

// ---- The runner ----------------------------------------------------------------------------------

test('a workflow schedule launches the workflow, records its run, and sends no prompt', async () => {
  await at(T0, async (clock) => {
    const w = world({ conversations: {} });
    const id = flowAt(w.store, T0 + MIN, { runOn: 'pc' });
    clock.t = T0 + 70_000;
    w.runner.tick();
    await settle();
    assert.deepEqual(w.started, [], 'its prompt is never sent');
    assert.equal(w.launched.length, 1);
    assert.equal(w.launched[0].scheduleId, id);
    assert.equal(w.launched[0].unattended, true);
    assert.deepEqual(w.launched[0].inputs, { prompt: '', branch: 'dev' });
    const last = w.store.useSchedules.getState().schedules[id].lastRun;
    assert.deepEqual([last.status, last.chatId, last.runId], ['done', 'flow-chat', 'run-1']);
  });
});

test('a run of a workflow that fails is recorded, with what the engine said', async () => {
  await at(T0, async (clock) => {
    const w = world({
      launch: () => {
        throw new Error('Review and trust /digest for this device in Workflows before scheduling.');
      },
    });
    const id = flowAt(w.store, T0 + MIN, { runOn: 'pc' });
    clock.t = T0 + 70_000;
    w.runner.tick();
    await settle();
    const last = w.store.useSchedules.getState().schedules[id].lastRun;
    assert.equal(last.status, 'error');
    assert.match(last.error, /Review and trust \/digest/);
    assert.deepEqual([w.started.length, last.runId], [0, undefined]);
  });
});

test('a workflow schedule whose workflow isn’t here says so instead of running', async () => {
  await at(T0, async () => {
    const w = world({ workflows: { [loose.id]: loose } });
    const id = flowAt(w.store, T0 + MIN, { runOn: 'pc' });
    const s = w.store.useSchedules.getState().schedules[id];
    assert.match(w.runner.cantRunHere(s), /isn’t on this device/);
    await assert.rejects(() => w.runner.runScheduleNow(id), /isn’t on this device/);
    assert.deepEqual([w.launched.length, w.started.length, w.store.useSchedules.getState().schedules[id].lastRun], [0, 0, undefined]);
  });
});

test('Run now says when the device it runs on can’t run workflows', () => {
  const w = world({ devices: [withSchedules({ id: 'old', name: 'Old PC', platform: 'desktop' })], online: { old: true } });
  const id = flowAt(w.store, T0 + MIN, { runOn: 'old' });
  assert.match(w.runner.cantRunNow(w.store.useSchedules.getState().schedules[id]), /Old PC runs a Clanker that can’t run workflows/);
  // A device that can run them is asked, as with any other schedule.
  const w2 = world({ devices: [canFlow({ id: 'mate', name: 'Mate', platform: 'desktop' })], online: { mate: true } });
  const id2 = flowAt(w2.store, T0 + MIN, { runOn: 'mate' });
  assert.equal(w2.runner.cantRunNow(w2.store.useSchedules.getState().schedules[id2]), null);
  // And a prompt schedule is left to the old one.
  const id3 = flowAt(w2.store, T0 + MIN, { runOn: 'old', workflowId: undefined, prompt: 'p' });
  assert.match(w2.runner.cantRunNow(w2.store.useSchedules.getState().schedules[id3]), /no longer paired/);
});

test('automatic: a device that can’t run workflows isn’t asked and doesn’t take the slot', async () => {
  const devices = [withSchedules({ id: 'old', name: 'Old', platform: 'desktop' })];
  await at(T0, async (clock) => {
    const w = world({ self: 'pc', devices, online: { old: true } });
    const id = flowAt(w.store, T0 + MIN, { runOn: 'auto' });
    clock.t = T0 + 70_000;
    w.runner.tick();
    clock.t += 31_000;
    w.runner.tick();
    await settle();
    assert.deepEqual(w.calls.map(([d, m]) => [d, m]), [], 'it isn’t in line for a run of a workflow');
    assert.equal(w.launched.length, 1);
    assert.equal(w.launched[0].scheduleId, id);
  });
  // The same device is asked for a schedule that sends a prompt.
  await at(T0, async (clock) => {
    const w = world({ self: 'pc', devices, online: { old: true } });
    flowAt(w.store, T0 + MIN, { runOn: 'auto', workflowId: undefined, prompt: 'p' });
    clock.t = T0 + 70_000;
    w.runner.tick();
    clock.t += 31_000;
    w.runner.tick();
    // It ranks behind the other computer, so it waits its turn in line before asking.
    clock.t += 16_000;
    w.runner.tick();
    await settle();
    assert.deepEqual(w.calls.map(([d, m]) => [d, m]), [['old', 'schedule.claim']]);
    assert.deepEqual(w.started.length, 1);
  });
});

// ---- The chat tools ------------------------------------------------------------------------------

const ctx = { conversationId: 'c1' };
const idOf = (out) => out.output.match(/id: (\S+)/)[1];
const created = (w, out) => w.store.useSchedules.getState().schedules[idOf(out)];

test('schedule_create with a workflow: its inputs saved, a note instead of an instruction', async () => {
  const w = world();
  const out = await w.tools.scheduleCreate.run({ title: 'Nightly', cron: '0 3 * * *', workflow: 'Digest', inputs: { branch: 'dev' } }, ctx);
  const s = created(w, out);
  assert.deepEqual([s.workflowId, s.inputs], [digest.id, { prompt: '', branch: 'dev' }]);
  assert.match(s.prompt, /^This schedule runs the workflow “Digest”/);
  assert.equal(s.projectId, undefined);
  assert.match(out.output, /runs: workflow “Digest”/);
  // A workflow of a project brings its schedule along with it, and /slug and id both work.
  const bySlug = created(w, await w.tools.scheduleCreate.run({ title: 'Release run', cron: '0 4 * * *', workflow: '/release' }, ctx));
  assert.deepEqual([bySlug.workflowId, bySlug.projectId], [inProject.id, 'p1']);
  const byId = created(w, await w.tools.scheduleCreate.run({ title: 'By id', at: new Date(Date.now() + 3600_000 * 48).toISOString(), workflow: inProject.id, project: 'Clanker' }, ctx));
  assert.equal(byId.projectId, 'p1');
});

test('schedule_create: a prompt or a workflow is needed, and its required inputs too', async () => {
  const w = world();
  await assert.rejects(() => w.tools.scheduleCreate.run({ title: 'Nothing', cron: '0 3 * * *' }, ctx), /Pass the "prompt" to run, or the "workflow" to run/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ title: 'Bad', cron: '0 3 * * *', workflow: 'Nope' }, ctx), /No workflow "Nope"/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ title: 'Missing', cron: '0 3 * * *', workflow: 'Digest' }, ctx), /Missing Branch/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ title: 'Wrong', cron: '0 3 * * *', workflow: 'Digest', inputs: { branch: 'dev', extra: 'x' } }, ctx), /Unknown input: extra/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ title: 'Wrong project', cron: '0 3 * * *', workflow: 'Release', project: 'Other' }, ctx), /belongs to another project/);
  // Inputs given as one JSON string, as other workflow tools take them.
  const s = created(w, await w.tools.scheduleCreate.run({ title: 'JSON', cron: '0 3 * * *', workflow: 'Digest', inputs: '{"branch":"dev"}' }, ctx));
  assert.equal(s.inputs.branch, 'dev');
});

test('schedule_update: inputs, another workflow, and back to a prompt', async () => {
  const w = world();
  const id = flowAt(w.store, T0 + MIN, { runOn: 'pc' });
  const at = () => w.store.useSchedules.getState().schedules[id];
  // Its inputs alone.
  await w.tools.scheduleUpdate.run({ id, inputs: { branch: 'main' } }, ctx);
  assert.deepEqual(at().inputs, { prompt: '', branch: 'main' });
  // Another workflow drops the inputs it wasn't made for.
  await w.tools.scheduleUpdate.run({ id, workflow: 'Loose' }, ctx);
  assert.deepEqual([at().workflowId, at().inputs], [loose.id, { prompt: '' }]);
  // Its instruction can't be changed while it runs a workflow.
  await assert.rejects(() => w.tools.scheduleUpdate.run({ id, prompt: 'Do the thing' }, ctx), /runs the workflow “Loose”/);
  // Back to a prompt, which has to be said, since what’s there now is only a note.
  await assert.rejects(() => w.tools.scheduleUpdate.run({ id, workflow: 'none' }, ctx), /Pass "prompt" too/);
  await w.tools.scheduleUpdate.run({ id, workflow: 'none', prompt: 'Summarise the news' }, ctx);
  assert.deepEqual([at().workflowId, at().inputs, at().prompt], [undefined, undefined, 'Summarise the news']);
  // And a prompt schedule can be set to a workflow with its inputs.
  await w.tools.scheduleUpdate.run({ id, workflow: 'digest', inputs: { branch: 'dev' } }, ctx);
  assert.deepEqual([at().workflowId, at().inputs], [digest.id, { prompt: '', branch: 'dev' }]);
  // Moving it to a project its workflow doesn't belong to is refused.
  const inOne = idOf(await w.tools.scheduleCreate.run({ title: 'Release run', cron: '0 4 * * *', workflow: 'Release' }, ctx));
  await assert.rejects(() => w.tools.scheduleUpdate.run({ id: inOne, project: 'Other' }, ctx), /belongs to another project/);
});

test('schedule_list says what a schedule runs, and what needs reviewing', async () => {
  const w = world();
  flowAt(w.store, T0 + MIN, { runOn: 'pc' });
  const out = (await w.tools.scheduleList.run({}, ctx)).output;
  assert.match(out, /runs: workflow “Digest” \(\/digest\) with branch=dev/);
  assert.equal(/prompt: /.test(out), false, 'a workflow schedule has no instruction to show');
  // Once its workflow is gone, and for one whose inputs no longer fit, the list says what to fix.
  const w2 = world({ workflows: { [loose.id]: loose } });
  flowAt(w2.store, T0 + MIN, { runOn: 'pc' });
  assert.match((await w2.tools.scheduleList.run({}, ctx)).output, /needs review: The workflow it runs isn’t on this device/);
  const w3 = world();
  flowAt(w3.store, T0 + MIN, { runOn: 'pc', inputs: {} });
  assert.match((await w3.tools.scheduleList.run({}, ctx)).output, /needs review: .*Missing Branch/);
  // A schedule that runs here and hasn't trusted its workflow says so too.
  assert.match((await w.tools.scheduleList.run({}, ctx)).output, /note: “Digest” isn’t reviewed and trusted on this device/);
});


// ---- Existing-chat destinations -----------------------------------------------------------------

test('agent-created prompt and workflow schedules default to the requesting chat', async () => {
  const w = world({ conversations: { c1: { id: 'c1', title: 'My chat', endpointId: 'e1', model: 'gpt-4o' } } });
  for (const task of [{ prompt: 'Summarise the news' }, { workflow: 'Loose' }]) {
    const out = await w.tools.scheduleCreate.run({ title: 'Morning', cron: '0 8 * * *', ...task }, ctx);
    const s = created(w, out);
    assert.deepEqual([s.target, s.chatId], ['existing', 'c1']);
    assert.match(out.output, /destination chat: My chat \(chat_id: c1\)/);
  }
  for (const target of ['same', 'new']) {
    const s = created(w, await w.tools.scheduleCreate.run({ title: 'Separate', prompt: 'p', cron: '@daily', target }, ctx));
    assert.deepEqual([s.target, s.chatId], [target, undefined]);
  }
});

test('tools select a chat by id or unique title and infer its project; ambiguous/invalid destinations are rejected', async () => {
  const conversations = {
    c1: { id: 'c1', title: 'Origin', endpointId: 'e1', model: 'gpt-4o' },
    c2: { id: 'c2', title: 'Reports', projectId: 'p1' },
    c3: { id: 'c3', title: 'Duplicate' }, c4: { id: 'c4', title: 'Duplicate' },
    remote: { id: 'remote', title: 'Remote', remote: {} },
  };
  const w = world({ conversations });
  const base = { title: 'Daily', prompt: 'p', cron: '@daily' };
  for (const chat of ['c2', 'Reports']) {
    const s = created(w, await w.tools.scheduleCreate.run({ ...base, chat }, ctx));
    assert.deepEqual([s.target, s.chatId, s.projectId], ['existing', 'c2', 'p1']);
  }
  await assert.rejects(() => w.tools.scheduleCreate.run({ ...base, chat: 'Duplicate' }, ctx), /Several chats/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ ...base, chat: 'gone' }, ctx), /No existing chat/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ ...base, chat: 'remote' }, ctx), /Clanker chat/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ ...base, chat: 'c2', project: 'none' }, ctx), /different project/);
  await assert.rejects(() => w.tools.scheduleCreate.run({ ...base, chat: 'c2', target: 'new' }, ctx), /target/);
});

test('updates preserve a destination, can retarget across projects, and can return to separate chats', async () => {
  const w = world({ conversations: { c1: { id: 'c1' }, c2: { id: 'c2', title: 'Reports', projectId: 'p1' } } });
  const out = await w.tools.scheduleCreate.run({ title: 'Daily', prompt: 'p', cron: '@daily' }, ctx);
  const id = idOf(out);
  const s = () => w.store.useSchedules.getState().schedules[id];
  await w.tools.scheduleUpdate.run({ id, title: 'Renamed' }, { conversationId: 'other' });
  assert.deepEqual([s().target, s().chatId], ['existing', 'c1']);
  await w.tools.scheduleUpdate.run({ id, chat: 'Reports' }, ctx);
  assert.deepEqual([s().target, s().chatId, s().projectId], ['existing', 'c2', 'p1']);
  await assert.rejects(() => w.tools.scheduleUpdate.run({ id, project: 'none' }, ctx), /different project/);
  await w.tools.scheduleUpdate.run({ id, target: 'same' }, ctx);
  assert.deepEqual([s().target, s().chatId], ['same', undefined]);
  await w.tools.scheduleUpdate.run({ id, target: 'existing', chat: 'this', project: 'none' }, ctx);
  assert.deepEqual([s().target, s().chatId, s().projectId], ['existing', 'c1', undefined]);
});

test('existing-chat workflow runs use the selected chat; missing, moved, and remote chats never create a substitute', async () => {
  const w = world({ conversations: { c1: { id: 'c1' }, moved: { id: 'moved', projectId: 'p1' }, remote: { id: 'remote', remote: {} } } });
  const id = flowAt(w.store, T0 + MIN, { target: 'existing', chatId: 'c1' });
  const s = w.store.useSchedules.getState().schedules[id];
  assert.equal(w.targets.launchOptions(s).chatId, 'c1');
  assert.throws(() => w.targets.launchOptions({ ...s, chatId: 'gone' }), /destination chat isn’t on this device/);
  assert.throws(() => w.targets.launchOptions({ ...s, chatId: 'moved' }), /different project/);
  assert.throws(() => w.targets.launchOptions({ ...s, chatId: 'remote' }), /Clanker chat/);
  assert.match(w.runner.cantRunHere({ ...s, chatId: 'gone' }), /destination chat/);
  await at(T0, async (clock) => {
    const missing = world({ conversations: {} });
    const id = flowAt(missing.store, T0 + MIN, { target: 'existing', chatId: 'gone', runOn: 'pc' });
    clock.t += 70_000;
    missing.runner.tick();
    await settle();
    assert.equal(missing.launched.length, 0);
    assert.equal(missing.store.useSchedules.getState().schedules[id].lastRun.status, 'error');
  });
});

test('existing-chat selection survives a run and sync without resurrecting a cleared destination', () => {
  const w = world();
  const state = () => w.store.useSchedules.getState();
  const id = flowAt(w.store, T0 + MIN, { target: 'existing', chatId: 'c1' });
  const before = state().schedules[id];
  state().recordRun(id, { slot: '100', at: 1, deviceId: 'pc', status: 'done', chatId: 'old-inflight-chat' });
  assert.equal(state().schedules[id].chatId, 'c1');
  const changed = { ...before, updatedAt: before.updatedAt + 1, chatId: 'c2' };
  assert.equal(w.store.mergeSchedules(changed, before, 'here').chatId, 'c2');
  const cleared = { ...changed, chatId: undefined };
  assert.equal(w.store.mergeSchedules(cleared, before, 'here').chatId, undefined);
  state().update(id, { projectId: 'p1', chatId: 'c2' });
  assert.equal(state().schedules[id].chatId, 'c2');
});

/** Exercise the real chat entry point, with its imports and completion stubbed (no network). */
function promptEntry({ chats = {}, busy = false, elsewhere = false } = {}) {
  const source = readFileSync(path.join(root, 'src/lib/chat.ts'), 'utf8');
  const ast = ts.createSourceFile('chat.ts', source, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find((n) => ts.isFunctionDeclaration(n) && n.name?.text === 'startScheduledRun');
  assert.ok(node);
  const code = ts.transpileModule(node.getText(ast), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const events = [];
  const state = {
    conversations: chats,
    create: (...args) => { events.push(['create', ...args]); const id = 'fresh'; chats[id] = { id, messages: [] }; return id; },
    rename: (...args) => events.push(['rename', ...args]),
    setModel: (...args) => events.push(['model', ...args]),
  };
  const destination = load('schedules/destination.ts', { '@/store/chats': { useChats: { getState: () => state } } });
  const sandbox = {
    exports: {}, Date, Promise,
    useSettings: { getState: () => ({ endpoints: [{ id: 'e1' }] }) },
    useChats: { getState: () => state }, useProjects: { getState: () => ({ projects: {} }) },
    controllers: new Map(busy ? [['c1', {}]] : []),
    isWorking: () => false, runOf: () => elsewhere ? {} : undefined,
    destinationChat: destination.destinationChat, describeWhen: () => 'Daily',
    dismissCompactionError() {},
    postUserMessage: (...args) => events.push(['post', ...args]),
    runCompletion: async (id) => { events.push(['complete', id]); },
  };
  vm.runInNewContext(code, sandbox);
  return { start: sandbox.exports.startScheduledRun, events };
}

test('prompt schedules append to the actual existing chat without renaming it or marking it schedule-owned', async () => {
  const chat = { id: 'c1', title: 'Keep me', messages: [] };
  const w = promptEntry({ chats: { c1: chat } });
  const s = { id: 's1', title: 'Digest', prompt: 'Read the news', target: 'existing', chatId: 'c1', endpointId: 'e1', model: 'm', when: { cron: '@daily' } };
  const run = w.start(s);
  assert.equal(run.chatId, 'c1');
  await run.done;
  assert.deepEqual(w.events.map((e) => e[0]), ['model', 'post', 'complete']);
  assert.deepEqual(w.events.find((e) => e[0] === 'post').slice(1, 3), ['c1', 'Read the news']);
  assert.equal(chat.title, 'Keep me');
  assert.equal(chat.scheduleId, undefined);
  for (const options of [{ busy: true }, { elsewhere: true }]) {
    const blocked = promptEntry({ chats: { c1: chat }, ...options });
    assert.throws(() => blocked.start(s), /busy|another device/);
    assert.equal(blocked.events.length, 0);
  }
  assert.throws(() => promptEntry().start(s), /destination chat/);
  const separate = promptEntry();
  await separate.start({ ...s, target: 'same', chatId: undefined }).done;
  assert.deepEqual(separate.events.slice(0, 2).map((e) => e[0]), ['create', 'rename']);
});
