import { describeWhen, deviceTimeZone, nextRuns, parseCron, validTimeZone, type When } from '@/lib/schedules/cron';
import { deviceChoices, deviceLabel, runsOn } from '@/lib/schedules/where';
import { useChats } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { ANY_DEVICE, MAX_SCHEDULE_PROMPT as MAX_PROMPT, MAX_SCHEDULE_TITLE as MAX_TITLE, runLimit, SCHEDULE_DEFAULTS, limitReached, useSchedules, type Schedule, type ScheduleMissed, type SchedulePatch, type ScheduleTarget } from '@/store/schedules';
import { useSettings } from '@/store/settings';
import type { Tool } from './index';

/**
 * Schedules for the model (see store/schedules and lib/schedules): the user asks in chat to have
 * something done at set times, and the model sets it up, changes it or deletes it.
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

/** A schedule as the model reads it. */
function show(s: Schedule, upcoming = 3) {
  const projectName = s.projectId ? useProjects.getState().projects[s.projectId]?.name : undefined;
  const next = s.enabled && !limitReached(s) ? nextRuns(s.when, s.timezone, Date.now(), upcoming) : [];
  const last = s.lastRun;
  return [
    `- id: ${s.id}`,
    `  title: ${s.title}`,
    `  when: ${'cron' in s.when ? `cron "${s.when.cron}"` : `once at ${new Date(s.when.at).toISOString()}`} (${describeWhen(s.when, s.timezone)}), time zone ${s.timezone}`,
    `  enabled: ${s.enabled}`,
    ...(s.maxRuns ? [`  run limit: ${s.maxRuns} (${s.runCount ?? 0} done${limitReached(s) ? ', so it won\u2019t run again' : ''})`] : []),
    `  each run: ${s.target === 'new' ? 'starts a new chat' : 'adds to the same chat'}; missed runs: ${s.missed === 'catchUp' ? 'caught up once' : 'skipped'}`,
    `  model: ${s.model}${projectName ? `; project: ${projectName}` : ''}`,
    `  runs on: ${deviceLabel(runsOn(s))}`,
    `  next: ${next.length ? next.map((t) => stamp(t, s.timezone)).join('; ') : s.enabled ? 'never again' : 'paused'}`,
    ...(last ? [`  last run: ${stamp(last.at, s.timezone)} on ${last.deviceName ?? 'a device'}, ${last.status}${last.error ? ` (${last.error})` : ''}`] : []),
    `  prompt: ${s.prompt.length > 300 ? `${s.prompt.slice(0, 300)}…` : s.prompt}`,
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
  target: { type: 'string', enum: ['new', 'same'], description: '"same": every run adds to one chat, so it can build on earlier runs (default for a new schedule). "new": each run starts a fresh chat.' },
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

export const scheduleList: Tool = {
  name: 'schedule_list',
  description: "List the user's schedules: prompts that run on their own at set times on any of their devices, with ids, timing, next runs and the last run.",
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
    'Use when the user asks for something to happen regularly or later ("every morning summarise…", "remind me at 5pm…"). Returns the next run times: confirm them to the user.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short name shown in the sidebar, e.g. "Morning news digest".' },
      prompt: { type: 'string', description: 'What to do each run, written as a complete instruction to yourself.' },
      ...WHEN_PROPS,
    },
    required: ['title', 'prompt'],
  },
  async run(input, { conversationId }) {
    const title = text(input.title).slice(0, MAX_TITLE);
    const prompt = text(input.prompt);
    if (!title) throw new Error('Pass a "title".');
    if (!prompt) throw new Error('Pass the "prompt" to run.');
    if (prompt.length > MAX_PROMPT) throw new Error(`The prompt is too long (at most ${MAX_PROMPT} characters).`);
    const tz = timezone(input, deviceTimeZone());
    const w = when(input);
    if (!w) throw new Error('Pass "cron" for a repeating schedule or "at" for a one-off.');
    const p = project(input.project);
    const chatProject = useChats.getState().conversations[conversationId]?.projectId;
    const projectId = p === undefined ? chatProject : (p ?? undefined);
    const id = useSchedules.getState().add({
      title,
      prompt,
      when: w,
      timezone: tz,
      enabled: true,
      target: choice<ScheduleTarget>(input.target, ['new', 'same'], 'target') ?? SCHEDULE_DEFAULTS.target,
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
      prompt: { type: 'string' },
      enabled: { type: 'boolean', description: 'false pauses it; true resumes it (runs missed while paused are not caught up).' },
      ...WHEN_PROPS,
    },
    required: ['id'],
  },
  async run(input, { conversationId }) {
    const s = find(input);
    const patch: SchedulePatch = {};
    if (text(input.title)) patch.title = text(input.title).slice(0, MAX_TITLE);
    if (text(input.prompt)) {
      if (text(input.prompt).length > MAX_PROMPT) throw new Error(`The prompt is too long (at most ${MAX_PROMPT} characters).`);
      patch.prompt = text(input.prompt);
    }
    const tz = timezone(input, s.timezone);
    if (tz !== s.timezone) patch.timezone = tz;
    const w = when(input);
    if (w) patch.when = w;
    const target = choice<ScheduleTarget>(input.target, ['new', 'same'], 'target');
    if (target) patch.target = target;
    const missed = choice<ScheduleMissed>(input.missed, ['catchUp', 'skip'], 'missed');
    if (missed) patch.missed = missed;
    const p = project(input.project);
    if (p !== undefined) patch.projectId = p ?? undefined;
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
