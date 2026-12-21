import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage, uid } from '@/lib/storage';
import type { Values } from '@/lib/workflows/types';

/**
 * Schedules: a task the agent runs on its own at set times, made and changed on the Schedules page
 * or from chat (the schedule_* tools). Each run does one of two things: sends a prompt (see
 * lib/chat) or runs a saved workflow (see lib/schedules/targets). They sync to every paired device,
 * and each runs on the one device picked for it (`runOn`), or, set to Automatic, on whichever device
 * is online when it's due (see lib/schedules/runner). The chats its runs make sync like any other.
 */

/** `runOn` for a schedule that runs on whichever device can (experimental). */
export const ANY_DEVICE = 'auto';

/** When it runs: a 5-field cron expression, or once at a time (ms). */
export type ScheduleWhen = { cron: string } | { at: number };

/** Where runs go: a new chat each time, the schedule’s own chat, or a chosen existing chat. */
export type ScheduleTarget = 'new' | 'same' | 'existing';

/** What happens to runs that were due while no device could run them: one run catches up, or they're skipped. */
export type ScheduleMissed = 'catchUp' | 'skip';

export type ScheduleRunStatus = 'running' | 'done' | 'error';

export interface ScheduleRun {
  /** The due time it ran for (ms), or "manual:<ms>" for Run now. */
  slot: string;
  at: number;
  /** The device that ran it. */
  deviceId: string;
  deviceName?: string;
  chatId?: string;
  /** A run of a workflow: its id, for the run's page (route /workflows?runId=). Only means something on the device that ran it. */
  runId?: string;
  status: ScheduleRunStatus;
  error?: string;
}

export interface Schedule {
  id: string;
  title: string;
  prompt: string;
  /**
   * Set when each run launches a saved workflow instead of sending `prompt`: its id, with the values
   * for its inputs in `inputs` (see lib/schedules/targets). Such a schedule keeps a note in `prompt`
   * rather than its own instruction, so a device on an older Clanker, which only knows how to send
   * prompts, can't run the real task by mistake.
   */
  workflowId?: string;
  /** With `workflowId`: the values for the workflow's inputs, as saved (filled in with its defaults when it runs). */
  inputs?: Values;
  when: ScheduleWhen;
  /** IANA time zone the cron is read in: the one of the device it was made on. */
  timezone: string;
  enabled: boolean;
  target: ScheduleTarget;
  /** With "existing": the chosen chat. With "same": the chat created by the first run. */
  chatId?: string;
  missed: ScheduleMissed;
  projectId?: string;
  /**
   * The id of the device that runs it, or ANY_DEVICE for whichever can. Unset in schedules from
   * before it could be picked: see lib/schedules/where for where those run.
   */
  runOn?: string;
  endpointId: string;
  model: string;
  createdAt: number;
  /** When its settings last changed (not when it last ran). */
  updatedAt: number;
  /** When it was last turned back on: runs missed while it was off aren't caught up. */
  resumedAt?: number;
  lastRun?: ScheduleRun;
  /** How many runs it makes before it stops; unset for no limit. Run now doesn't count. */
  maxRuns?: number;
  /** Runs it has made since `runsSince` (or since it was made), toward `maxRuns`. */
  runCount?: number;
  /** When the count last started again from 0, so two devices' counts can be told apart. */
  runsSince?: number;
}

/** How new schedules run unless said: each run adds to one chat, and a missed one is caught up. */
export const SCHEDULE_DEFAULTS = { target: 'same', missed: 'catchUp' } as const;
export const MAX_SCHEDULE_PROMPT = 8000;
export const MAX_SCHEDULE_TITLE = 80;

/** Whether each run launches a saved workflow rather than sending `prompt`. */
export const runsWorkflow = (s: Pick<Schedule, 'workflowId'>) => !!s.workflowId;

/**
 * What a schedule that runs a workflow keeps in `prompt`, which is not its instruction. Only a device
 * on a Clanker too old to run workflows ever sends it: a schedule for a workflow whose id it doesn't
 * know would otherwise run whatever the user last typed there, so this is written to explain itself
 * instead of asking for the task to be done.
 */
export const workflowNote = (name: string) =>
  `This schedule runs the workflow “${name}”, which this version of Clanker can’t run. Say so to the user and stop: don’t try to do the task itself.`;

/** `prompt` for a schedule set back to sending its own instruction, from one that ran a workflow. */
export const isWorkflowNote = (prompt: string) => /^This schedule runs the workflow “/.test(prompt.trim());

export type ScheduleInput = Omit<Schedule, 'id' | 'createdAt' | 'updatedAt' | 'lastRun' | 'runCount' | 'runsSince'>;
export type SchedulePatch = Partial<Omit<Schedule, 'id' | 'createdAt' | 'updatedAt' | 'lastRun' | 'runCount' | 'runsSince'>>;

/** Whether it has made all the runs its limit allows. */
export const limitReached = (s: Pick<Schedule, 'maxRuns' | 'runCount'>) => !!s.maxRuns && (s.runCount ?? 0) >= s.maxRuns;

/** A run limit as given: a whole number of at least 1, or undefined for none (0, empty or not a number). */
export function runLimit(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v.trim() || NaN) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;
}

interface SchedulesState {
  schedules: Record<string, Schedule>;
  add: (input: ScheduleInput) => string;
  update: (id: string, patch: SchedulePatch) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  remove: (id: string) => void;
  /** Records a run (or its outcome); with target "same", also the chat it went to. A new scheduled run counts toward its limit. */
  recordRun: (id: string, run: ScheduleRun) => void;
  /** Starts counting its runs from 0 again, so a schedule that reached its limit runs again. */
  resetRuns: (id: string) => void;
}

/** Slots are compared as numbers; manual runs sort by when they were asked for. */
export const slotTime = (slot: string | undefined) => (slot ? Number(slot.startsWith('manual:') ? slot.slice(7) : slot) || 0 : 0);

export const useSchedules = create<SchedulesState>()(
  persist(
    (set) => {
      const patch = (id: string, fn: (s: Schedule) => Partial<Schedule>) =>
        set((st) => {
          const s = st.schedules[id];
          return s ? { schedules: { ...st.schedules, [id]: { ...s, ...fn(s) } } } : st;
        });
      return {
        schedules: {},
        add: (input) => {
          const id = uid();
          const now = Date.now();
          set((st) => ({ schedules: { ...st.schedules, [id]: { ...input, id, createdAt: now, updatedAt: now } } }));
          return id;
        },
        update: (id, changes) =>
          patch(id, (s) => ({
            ...changes,
            updatedAt: Date.now(),
            // A destination explicitly chosen with a project change wins. Other modes start afresh.
            ...(!('chatId' in changes) && (('projectId' in changes && changes.projectId !== s.projectId) ||
              ('target' in changes && changes.target !== s.target)) ? { chatId: undefined } : {}),
            // Saved inputs belong to the workflow they were made for, so another one starts without them.
            ...('workflowId' in changes && changes.workflowId !== s.workflowId && !('inputs' in changes) ? { inputs: undefined } : {}),
            // A new time starts counting from now, and turning it on is a resumption, as is a higher
            // limit for one that had reached its limit: runs due meanwhile aren't caught up.
            ...(('when' in changes && JSON.stringify(changes.when) !== JSON.stringify(s.when)) ||
            ('timezone' in changes && changes.timezone !== s.timezone) ||
            (changes.enabled && !s.enabled) ||
            ('maxRuns' in changes && limitReached(s) && !limitReached({ ...s, maxRuns: changes.maxRuns }))
              ? { resumedAt: Date.now() }
              : {}),
          })),
        setEnabled: (id, enabled) =>
          patch(id, (s) => (s.enabled === enabled ? {} : { enabled, updatedAt: Date.now(), ...(enabled ? { resumedAt: Date.now() } : {}) })),
        remove: (id) =>
          set((st) => {
            if (!st.schedules[id]) return st;
            const { [id]: _, ...rest } = st.schedules;
            return { schedules: rest };
          }),
        recordRun: (id, run) =>
          patch(id, (s) => ({
            lastRun: run,
            ...(s.target === 'same' && run.chatId && run.chatId !== s.chatId ? { chatId: run.chatId } : {}),
            ...(run.status === 'running' && !run.slot.startsWith('manual:') && run.slot !== s.lastRun?.slot ? { runCount: (s.runCount ?? 0) + 1 } : {}),
          })),
        resetRuns: (id) => patch(id, () => ({ runCount: 0, runsSince: Date.now(), updatedAt: Date.now(), resumedAt: Date.now() })),
      };
    },
    { name: 'schedules', storage: jsonFileStorage, partialize: (s) => ({ schedules: s.schedules }) }
  )
);

mirror('schedules', useSchedules);

/**
 * One schedule from two devices' copies that changed apart: the settings of the one changed last,
 * the later run, and the count of runs of the later restart of the count (the higher, when both
 * count from the same time). `newer` is the side whose settings changed last.
 */
export function mergeSchedules(here: Schedule, there: Schedule, newer: 'here' | 'there'): Schedule {
  const [top, under] = newer === 'here' ? [here, there] : [there, here];
  const runs = [top.lastRun, under.lastRun].filter((r): r is ScheduleRun => !!r);
  const lastRun = runs.sort((a, b) => slotTime(b.slot) - slotTime(a.slot) || Number(b.status !== 'running') - Number(a.status !== 'running') || b.at - a.at)[0];
  // Only auto-created chats can be learned from an older settings copy. Never resurrect a
  // cleared/changed existing destination or a chat from another project.
  const chatId = top.chatId ?? (top.target === 'same' && under.target === 'same' && top.projectId === under.projectId ? under.chatId : undefined);
  const since = (s: Schedule) => s.runsSince ?? 0;
  const counted = since(top) === since(under) ? (top.runCount ?? 0) >= (under.runCount ?? 0) ? top : under : since(top) > since(under) ? top : under;
  const { runCount: _c, runsSince: _s, ...settings } = top;
  return {
    ...settings,
    ...(lastRun ? { lastRun } : {}),
    ...(chatId ? { chatId } : {}),
    ...(counted.runCount ? { runCount: counted.runCount } : {}),
    ...(counted.runsSince ? { runsSince: counted.runsSince } : {}),
  };
}
