import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage, uid } from '@/lib/storage';

/**
 * Schedules: a prompt the agent runs on its own at set times, made and changed from chat (the
 * schedule_* tools) or the Schedules page. They sync to every paired device, and whichever device
 * is online when one is due runs it (see lib/schedules/runner).
 */

/** When it runs: a 5-field cron expression, or once at a time (ms). */
export type ScheduleWhen = { cron: string } | { at: number };

/** What each run does: start a new chat, or add to the schedule's own chat. */
export type ScheduleTarget = 'new' | 'same';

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
  status: ScheduleRunStatus;
  error?: string;
}

export interface Schedule {
  id: string;
  title: string;
  prompt: string;
  when: ScheduleWhen;
  /** IANA time zone the cron is read in: the one of the device it was made on. */
  timezone: string;
  enabled: boolean;
  target: ScheduleTarget;
  /** With target "same": the chat runs go to, once the first run made it. */
  chatId?: string;
  missed: ScheduleMissed;
  projectId?: string;
  endpointId: string;
  model: string;
  createdAt: number;
  /** When its settings last changed (not when it last ran). */
  updatedAt: number;
  /** When it was last turned back on: runs missed while it was off aren't caught up. */
  resumedAt?: number;
  lastRun?: ScheduleRun;
}

export type ScheduleInput = Omit<Schedule, 'id' | 'createdAt' | 'updatedAt' | 'lastRun' | 'chatId'>;
export type SchedulePatch = Partial<Omit<Schedule, 'id' | 'createdAt' | 'updatedAt' | 'lastRun'>>;

interface SchedulesState {
  schedules: Record<string, Schedule>;
  add: (input: ScheduleInput) => string;
  update: (id: string, patch: SchedulePatch) => void;
  setEnabled: (id: string, enabled: boolean) => void;
  remove: (id: string) => void;
  /** Records a run (or its outcome); with target "same", also the chat it went to. */
  recordRun: (id: string, run: ScheduleRun) => void;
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
            // A new time starts counting from now, and turning it on is a resumption.
            ...(('when' in changes && JSON.stringify(changes.when) !== JSON.stringify(s.when)) || (changes.enabled && !s.enabled) ? { resumedAt: Date.now() } : {}),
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
          })),
      };
    },
    { name: 'schedules', storage: jsonFileStorage, partialize: (s) => ({ schedules: s.schedules }) }
  )
);

mirror('schedules', useSchedules);
