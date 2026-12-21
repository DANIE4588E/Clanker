import { describeWhen, deviceTimeZone, nextRuns, parseCron, validTimeZone, type When } from '@/lib/schedules/cron';
import { acceptsSchedule } from '@/lib/schedules/destination';
import { describeTarget, targetProblem, trustNote, workflowOf } from '@/lib/schedules/targets';
import { deviceChoices, deviceLabel, runsOn } from '@/lib/schedules/where';
import { normalizeInputs } from '@/lib/workflows/inputs';
import type { Values, Workflow } from '@/lib/workflows/types';
import { useChats } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { ANY_DEVICE, MAX_SCHEDULE_PROMPT as MAX_PROMPT, MAX_SCHEDULE_TITLE as MAX_TITLE, runLimit, SCHEDULE_DEFAULTS, limitReached, useSchedules, workflowNote, type Schedule, type ScheduleMissed, type SchedulePatch, type ScheduleTarget } from '@/store/schedules';
import { useSettings } from '@/store/settings';
import { useWorkflows } from '@/store/workflows';
import type { Tool } from './index';

/**
 * Schedules for the model (see store/schedules and lib/schedules): the user asks in chat to have
 * something done at set times, and the model sets it up, changes it or deletes it. Each run sends the
 * schedule's prompt, or runs one of the saved workflows with inputs saved alongside it.
 */

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function when(input: Record<string, unknown>): When | undefined {
  const cron = text(input.cron);
  const at = text(input.at);
  if (cron && at) throw new Error('Pass either "cron" or "at", not both.');
  if (cron) {
    parseCron(cron);
    return { cron };
  }
  if (at) {
    const t = Date.parse(at);
    if (!Number.isFinite(t)) throw new Error(`"${at}" isn't a date and time. Use ISO 8601 with an offset, e.g. 2026-12-18T09:00:00+08:00.`);
    if (t <= Date.now()) throw new Error(`${at} is in the past.`);
    return { at: t };
  }
  return undefined;
}

function timezone(input: Record<string, unknown>, fallback: string) {
  const tz = text(input.timezone);
  if (!tz) return fallback;
  if (!validTimeZone(tz)) throw new Error(`"${tz}" isn't a time zone this device knows. Use an IANA name such as "Asia/Singapore".`);
  return tz;
}

function choice<T extends string>(value: unknown, allowed: readonly T[], name: string): T | undefined {
  const v = text(value);
  if (!v) return undefined;
  if (!(allowed as readonly string[]).includes(v)) throw new Error(`"${name}" must be one of ${allowed.map((a) => `"${a}"`).join(', ')}.`);
  return v as T;
}

/** The project a schedule goes in: by id or name, "none" for none; undefined when not given. */
function project(value: unknown): string | null | undefined {
  const v = text(value);
  if (!v) return undefined;
  if (v.toLowerCase() === 'none') return null;
  const projects = Object.values(useProjects.getState().projects);
  const p = projects.find((x) => x.id === v) ?? projects.find((x) => x.name.toLowerCase() === v.toLowerCase());
  if (!p) throw new Error(`No project "${v}". Projects: ${projects.map((x) => x.name).join(', ') || 'none'}.`);
  return p.id;
}

/** Resolve an existing destination by id or an unambiguous title; "this" means this chat. */
function chatRef(value: unknown, conversationId: string) {
  const v = text(value);
  const chats = Object.values(useChats.getState().conversations);
  const exact = chats.find((c) => c.id === v);
  const matches = exact ? [exact] : /^(this|current)$/i.test(v) || !v
    ? chats.filter((c) => c.id === conversationId)
    : chats.filter((c) => c.title?.toLowerCase() === v.toLowerCase());
  if (!matches.length) throw new Error('No existing chat "' + (v || 'this') + '". Use its chat id or exact title.');
  if (matches.length > 1) throw new Error('Several chats have that title. Pass a chat id instead.');
  const c = matches[0];
  if (!acceptsSchedule(c)) throw new Error('Choose a Clanker chat, not a remote-provider chat, for this schedule.');
  return c;
}

/** Destination fields shared by create/update. An explicit project must match an existing chat. */
function destination(input: Record<string, unknown>, conversationId: string, projectId: string | undefined, current?: Schedule): { target: ScheduleTarget; chatId?: string } {
  const asked = choice<ScheduleTarget>(input.target, ['new', 'same', 'existing'], 'target');
  const named = !!text(input.chat);
  if (named && asked && asked !== 'existing') throw new Error('Pass "target": "existing" with "chat", or leave "target" out.');
  const target = asked ?? (named ? 'existing' : current?.target ?? 'existing');
  if (target !== 'existing') return { target };
  // An update that only changes timing/settings retains its destination; selecting existing anew
  // defaults to this chat, just as creation does.
  const ref = named ? input.chat : !asked && current?.target === 'existing' ? current.chatId : undefined;
  const c = chatRef(ref, conversationId);
  if (c.projectId !== projectId) {
    // A schedule explicitly put elsewhere cannot deliver back into this chat's workspace.
    if (!current && !asked && !named) return { target: 'same' };
    throw new Error('The destination chat belongs to a different project. Choose its project too, or use "same"/"new".');
  }
  return { target, chatId: c.id };
}

/** The model a schedule uses: one named, or the chat's own. */
function model(value: unknown, conversationId: string): { endpointId: string; model: string } {
  const name = text(value);
  const { endpoints, active } = useSettings.getState();
  if (name) {
    const endpoint = endpoints.find((e) => e.models.includes(name));
    if (!endpoint) throw new Error(`No model "${name}" is set up. Leave "model" out to use this chat's.`);
    return { endpointId: endpoint.id, model: name };
  }
  const c = useChats.getState().conversations[conversationId];
  if (c?.endpointId && c.model) return { endpointId: c.endpointId, model: c.model };
  if (active) return active;
  throw new Error('No model is set up to run it with.');
}

/** The workflow to run: by id, name or /slug; "none" to run the schedule's own prompt; undefined when not given. */
function workflowRef(value: unknown): string | null | undefined {
  const v = text(value).replace(/^\//, '');
  if (!v) return undefined;
  if (v.toLowerCase() === 'none') return null;
  const all = Object.values(useWorkflows.getState().workflows);
  const w =
    all.find((x) => x.id === v) ??
    all.find((x) => x.name.toLowerCase() === v.toLowerCase()) ??
    all.find((x) => x.slug === v.toLowerCase());
  if (!w)
    throw new Error(
      `No workflow "${text(value)}". Workflows: ${all.map((x) => `${x.name} (/${x.slug})`).join(', ') || 'none — make one on the Workflows page first.'}`
    );
  return w.id;
}

/** The values for a workflow's inputs, given as an object of name to text (or that object as JSON). */
function inputValues(value: unknown): Values {
  if (value === undefined || value === null) return {};
  let obj: unknown = value;
  if (typeof value === 'string') {
    try {
      obj = value.trim() ? JSON.parse(value) : {};
    } catch {
      obj = null;
    }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj))
    throw new Error('"inputs" is an object of the workflow\'s input names to their values, e.g. {"branch":"dev"}.');
  const out: Values = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
    else throw new Error(`The input "${k}" has to be text, not ${v === null ? 'null' : typeof v}.`);
  }
  return out;
}

/** The device a schedule runs on: "this", "auto", or a paired device by handle or name; undefined when not given. */
function device(value: unknown): string | undefined {
  const v = text(value).toLowerCase();
  if (!v) return undefined;
  if (v === 'auto' || v === 'automatic') return ANY_DEVICE;
  const choices = deviceChoices();
  if (v === 'this' || v === 'here' || v === 'this device') return selfDeviceId();
  const paired = useDevices.getState().devices;
  const d =
    choices.find((c) => c.id.toLowerCase() === v || c.name.toLowerCase() === v) ??
    choices.find((c) => paired.find((p) => p.id === c.id)?.handle === v);
  if (!d) throw new Error(`No device "${text(value)}" can run schedules. Use "this", "auto", or one of: ${choices.filter((c) => !c.self).map((c) => c.name).join(', ') || '(no other devices paired)'}.`);
  return d.id;
}

function find(input: Record<string, unknown>): Schedule {
  const id = text(input.id);
  if (!id) throw new Error('Pass the schedule\'s "id" (schedule_list shows them).');
  const s = useSchedules.getState().schedules[id];
  if (!s) throw new Error(`No schedule with id "${id}". schedule_list shows them.`);
  return s;
}

function stamp(t: number, tz: string) {
  try {
    return new Date(t).toLocaleString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  } catch {
    return new Date(t).toISOString();
  }
}

/**
 * What the schedule will run, from what was asked: a saved workflow (its inputs checked and filled with
 * its defaults, and a note kept in `prompt` rather than an instruction) or its own prompt. `current` is
 * the schedule being changed, whose prompt and inputs carry over when not given again.
 */
function targetFields(input: Record<string, unknown>, current?: Schedule): { prompt?: string; workflowId?: string; inputs?: Values } {
  const ref = workflowRef(input.workflow); // id, "none" as null, or undefined when not given
  const flows = useWorkflows.getState().workflows;
  const prompt = text(input.prompt);
  if (ref === undefined && input.inputs === undefined && !prompt) return {};
  const w = ref === undefined ? (current?.workflowId ? flows[current.workflowId] : undefined) : ref ? flows[ref] : undefined;
  if (ref === null) {
    // Back to sending a prompt: what a workflow schedule keeps in `prompt` is only a note, not one.
    if (current?.workflowId && !prompt)
      throw new Error('Pass "prompt" too: a schedule that runs a workflow has no instruction of its own, only a note where one would be.');
    return { workflowId: undefined, inputs: undefined, ...(prompt ? { prompt } : {}) };
  }
  if (!w) {
    if (!prompt) throw new Error('Pass the "prompt" to run each time, or the "workflow" to run.');
    return { prompt };
  }
  if (current?.workflowId && prompt)
    throw new Error(
      `This schedule runs the workflow “${w.name}”, so it has no prompt to change: pass "inputs" (like {"branch":"dev"}), or "workflow": "none" together with a "prompt" to send a prompt instead.`
    );
  // Its inputs: the ones asked for, or the ones it was saved with when the same workflow is kept.
  const asked = input.inputs !== undefined ? inputValues(input.inputs) : current?.workflowId === w.id ? (current.inputs ?? {}) : {};
  return { workflowId: w.id, inputs: normalizeInputs(w, asked), prompt: workflowNote(w.name) };
}

/**
 * The project of a schedule that runs `w`: a workflow of a project only runs in it, so an unset project
 * takes the workflow's and another one is refused.
 */
function flowProject(projectId: string | undefined, w?: Workflow): string | undefined {
  if (!w?.projectId) return projectId;
  if (projectId && projectId !== w.projectId) {
    const name = useProjects.getState().projects[projectId]?.name ?? 'that project';
    throw new Error(
      `“${w.name}” belongs to another project, so a schedule in “${name}” can’t run it: put the schedule in the workflow’s project, or pick a workflow with no project.`
    );
  }
  return projectId ?? w.projectId;
}

/** A schedule as the model reads it. */
function show(s: Schedule, upcoming = 3) {
  const projectName = s.projectId ? useProjects.getState().projects[s.projectId]?.name : undefined;
  const next = s.enabled && !limitReached(s) ? nextRuns(s.when, s.timezone, Date.now(), upcoming) : [];
  const last = s.lastRun;
  const problem = targetProblem(s);
  const workflow = workflowOf(s);
  // Only the device that runs it can have reviewed and trusted its workflow.
  const where = runsOn(s);
  const review = workflow && (where === ANY_DEVICE || where === selfDeviceId()) ? trustNote(s, workflow) : null;
  return [
    `- id: ${s.id}`,
    `  title: ${s.title}`,
    `  when: ${'cron' in s.when ? `cron "${s.when.cron}"` : `once at ${new Date(s.when.at).toISOString()}`} (${describeWhen(s.when, s.timezone)}), time zone ${s.timezone}`,
    `  enabled: ${s.enabled}`,
    ...(s.maxRuns ? [`  run limit: ${s.maxRuns} (${s.runCount ?? 0} done${limitReached(s) ? ', so it won\u2019t run again' : ''})`] : []),
    `  each run: ${s.target === 'new' ? 'starts a new chat' : s.target === 'existing' ? 'adds to an existing chat' : 'adds to the schedule’s own chat'}; missed runs: ${s.missed === 'catchUp' ? 'caught up once' : 'skipped'}`,
    ...(s.target !== 'new' && s.chatId ? ['  destination chat: ' + (useChats.getState().conversations[s.chatId]?.title ?? '(unavailable)') + ' (chat_id: ' + s.chatId + ')'] : []),
    // What it runs: the workflow and the inputs it will use, or the prompt it sends.
    ...(s.workflowId
      ? [`  runs: ${describeTarget(s)}`, ...(problem ? [`  needs review: ${problem.detail}`] : [])]
      : [`  prompt: ${s.prompt.length > 300 ? `${s.prompt.slice(0, 300)}…` : s.prompt}`]),
    `  model: ${s.model}${projectName ? `; project: ${projectName}` : ''}`,
    `  runs on: ${deviceLabel(where)}`,
    `  next: ${next.length ? next.map((t) => stamp(t, s.timezone)).join('; ') : s.enabled ? 'never again' : 'paused'}`,
    ...(last ? [`  last run: ${stamp(last.at, s.timezone)} on ${last.deviceName ?? 'a device'}, ${last.status}${last.error ? ` (${last.error})` : ''}${last.runId ? `; run id ${last.runId}` : ''}`] : []),
    ...(review ? [`  note: ${review}`] : []),
  ].join('\n');
}

const WHEN_PROPS = {
  cron: {
    type: 'string',
    description:
      'When it repeats: a 5-field cron expression "minute hour day-of-month month day-of-week" in the schedule\'s time zone, e.g. "0 8 * * *" (daily 08:00), "30 9 * * 1-5" (weekdays 09:30), "0 */6 * * *", "0 9 1 * *". Names (mon, jan) and @daily/@weekly/@monthly work.',
  },
  at: { type: 'string', description: 'Instead of cron, for a one-off run: ISO 8601 date and time with offset, e.g. "2026-12-18T09:00:00+08:00".' },
  timezone: { type: 'string', description: 'IANA time zone the cron is read in. Default: this device\'s.' },
  target: { type: 'string', enum: ['existing', 'new', 'same'], description: '"existing": send runs into an existing chat (default: this chat). "same": create a separate chat on the first run and reuse it. "new": start a fresh chat for every run. Updates keep the destination unless changed.' },
  chat: { type: 'string', description: 'Existing destination chat id, exact unique title, or "this" for the current chat. Implies target "existing". Default when creating: this chat; when updating: keep its destination. Its project must match; with an explicit chat, the project defaults to that chat’s.' },
  missed: {
    type: 'string',
    enum: ['catchUp', 'skip'],
    description: 'When it couldn\'t run at the time (Clanker was closed on its device): "catchUp" runs once when it can, within 24 hours (default); "skip" drops it.',
  },
  project: { type: 'string', description: 'Project name or id its runs go in, or "none". Default: this chat\'s project.' },
  model: { type: 'string', description: 'Model name to run it with. Default: this chat\'s model.' },
  device: {
    type: 'string',
    description:
      'Which device runs it, and only it: "this" (the device you run on; default for a new schedule), a paired device\'s name or handle, or "auto" (experimental: whichever device is online when it\'s due, computers first).',
  },
  max_runs: { type: 'integer', description: 'Stop after this many runs at their set time (Run now doesn\'t count). 0 removes the limit. Default: no limit.' },
};

/** What each run runs: a prompt of its own, or one of the saved workflows with its inputs saved alongside. */
const TARGET_PROPS = {
  workflow: {
    type: 'string',
    description:
      'Name it to have every run launch that saved workflow (by name, /slug or the id from workflow_list) instead of sending a prompt: the workflow runs its own steps, including its shell and script steps, and nothing is sent as a prompt. Pass "none" to send a prompt again. The device that runs the schedule must have that workflow, and must have been used to review and trust it, or its runs fail with that message; never grant trust yourself.',
  },
  inputs: {
    type: 'object',
    description:
      'With "workflow": the values for the workflow inputs, as an object of input names to text, e.g. {"branch":"dev"}. Saved with the schedule, so every run uses them; the workflow’s own defaults fill in what you leave out. A required input left out is refused, so ask the user rather than guess.',
    additionalProperties: { type: 'string' },
  },
};

export const scheduleList: Tool = {
  name: 'schedule_list',
  description: "List the user's schedules: tasks that run on their own at set times on any of their devices, each one a prompt or a saved workflow, with ids, timing, next runs and the last run.",
  parameters: { type: 'object', properties: {} },
  async run() {
    const all = Object.values(useSchedules.getState().schedules).sort((a, b) => a.createdAt - b.createdAt);
    if (!all.length) return { output: 'No schedules yet.' };
    return { output: all.map((s) => show(s)).join('\n\n') };
  },
};

export const scheduleCreate: Tool = {
  name: 'schedule_create',
  description:
    'Create a schedule: a prompt that runs on its own at set times (cron) or once (at), on one of the user\'s devices ("device"; this one unless said), whose chats sync to the others. Each run sends the prompt as a new user turn with your tools, while the user is away, so write it as a complete, self-contained instruction. ' +
    'A schedule runs its prompt, or a saved workflow ("workflow" with "inputs"), which runs the workflow\u2019s own steps, scripts included, rather than sending anything to a model. ' +
    'By default, runs are sent back into this existing chat. Use when the user asks for something to happen regularly or later ("every morning summarise…", "remind me at 5pm…"). Returns the next run times: confirm them to the user.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short name shown in the sidebar, e.g. "Morning news digest".' },
      prompt: { type: 'string', description: 'What to do each run, written as a complete instruction to yourself. Not used with "workflow".' },
      ...TARGET_PROPS,
      ...WHEN_PROPS,
    },
    required: ['title'],
  },
  async run(input, { conversationId }) {
    const title = text(input.title).slice(0, MAX_TITLE);
    if (!title) throw new Error('Pass a "title".');
    // A workflow schedule keeps a note in `prompt`, not its instruction (see store/schedules).
    const what = targetFields(input);
    const prompt = what.prompt ?? '';
    if (!prompt) throw new Error('Pass the "prompt" to run, or the "workflow" to run.');
    if (prompt.length > MAX_PROMPT) throw new Error(`The prompt is too long (at most ${MAX_PROMPT} characters).`);
    const flow = what.workflowId ? useWorkflows.getState().workflows[what.workflowId] : undefined;
    const tz = timezone(input, deviceTimeZone());
    const w = when(input);
    if (!w) throw new Error('Pass "cron" for a repeating schedule or "at" for a one-off.');
    const p = project(input.project);
    const chatProject = useChats.getState().conversations[conversationId]?.projectId;
    const namedChat = text(input.chat) ? chatRef(input.chat, conversationId) : undefined;
    const projectId = flowProject(p === undefined ? (namedChat ? namedChat.projectId : chatProject) : (p ?? undefined), flow);
    const delivery = destination(input, conversationId, projectId);
    const id = useSchedules.getState().add({
      title,
      prompt,
      ...(flow ? { workflowId: flow.id, inputs: what.inputs } : {}),
      when: w,
      timezone: tz,
      enabled: true,
      ...delivery,
      target: delivery.target,
      missed: choice<ScheduleMissed>(input.missed, ['catchUp', 'skip'], 'missed') ?? SCHEDULE_DEFAULTS.missed,
      ...(projectId ? { projectId } : {}),
      runOn: device(input.device) ?? selfDeviceId(),
      ...(runLimit(input.max_runs) ? { maxRuns: runLimit(input.max_runs) } : {}),
      ...model(input.model, conversationId),
    });
    return { output: `Created the schedule:\n${show(useSchedules.getState().schedules[id])}` };
  },
};

export const scheduleUpdate: Tool = {
  name: 'schedule_update',
  description: 'Change a schedule: any of its fields, or "enabled" to pause or resume it. Pass only what changes. Returns it as it is now, with its next runs.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The schedule\'s id, from schedule_list.' },
      title: { type: 'string' },
      prompt: { type: 'string', description: 'Its instruction. A schedule that runs a workflow has none: change its "inputs", or pass "workflow": "none" together with a "prompt".' },
      ...TARGET_PROPS,
      enabled: { type: 'boolean', description: 'false pauses it; true resumes it (runs missed while paused are not caught up).' },
      ...WHEN_PROPS,
    },
    required: ['id'],
  },
  async run(input, { conversationId }) {
    const s = find(input);
    const patch: SchedulePatch = {};
    if (text(input.title)) patch.title = text(input.title).slice(0, MAX_TITLE);
    // What it runs: the workflow and its inputs, or a prompt. A workflow schedule keeps only a note in `prompt`.
    const what = targetFields(input, s);
    if (what.prompt !== undefined) {
      if (what.prompt.length > MAX_PROMPT) throw new Error(`The prompt is too long (at most ${MAX_PROMPT} characters).`);
      patch.prompt = what.prompt;
    }
    // The workflow it will run, whether or not this change touches it.
    const flow = 'workflowId' in what ? (what.workflowId ? useWorkflows.getState().workflows[what.workflowId] : undefined) : workflowOf(s);
    if ('workflowId' in what) {
      patch.workflowId = what.workflowId;
      patch.inputs = what.inputs;
    }
    const tz = timezone(input, s.timezone);
    if (tz !== s.timezone) patch.timezone = tz;
    const w = when(input);
    if (w) patch.when = w;
    const missed = choice<ScheduleMissed>(input.missed, ['catchUp', 'skip'], 'missed');
    if (missed) patch.missed = missed;
    const p = project(input.project);
    // A workflow of a project ties the schedule to that project.
    const namedChat = text(input.chat) ? chatRef(input.chat, conversationId) : undefined;
    const projectId = flowProject(p === undefined ? (namedChat ? namedChat.projectId : s.projectId) : (p ?? undefined), flow);
    if (text(input.target) || namedChat) Object.assign(patch, destination(input, conversationId, projectId, s));
    else if (s.target === 'existing' && projectId !== s.projectId) destination(input, conversationId, projectId, s);
    if (projectId !== s.projectId) patch.projectId = projectId;
    if (text(input.model)) Object.assign(patch, model(input.model, conversationId));
    const runOn = device(input.device);
    if (runOn) patch.runOn = runOn;
    if (input.max_runs !== undefined && input.max_runs !== null) patch.maxRuns = runLimit(input.max_runs);
    if (typeof input.enabled === 'boolean') patch.enabled = input.enabled;
    if (!Object.keys(patch).length) throw new Error('Nothing to change: pass the fields that change.');
    useSchedules.getState().update(s.id, patch);
    return { output: `Updated:\n${show(useSchedules.getState().schedules[s.id])}` };
  },
};

export const scheduleDelete: Tool = {
  name: 'schedule_delete',
  description: 'Delete a schedule on every device. Chats its runs made stay. To stop it for a while instead, pause it with schedule_update enabled: false.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'string', description: 'The schedule\'s id, from schedule_list.' } },
    required: ['id'],
  },
  async run(input) {
    const s = find(input);
    useSchedules.getState().remove(s.id);
    return { output: `Deleted the schedule "${s.title}".` };
  },
};

export const SCHEDULE_TOOLS: Tool[] = [scheduleList, scheduleCreate, scheduleUpdate, scheduleDelete];
