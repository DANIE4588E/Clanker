import { AppState } from 'react-native';
import { startScheduledRun } from '@/lib/chat';
import { RemoteDevice } from '@/lib/devices/client';
import { selfName } from '@/lib/devices/host';
import { projectHost } from '@/lib/devices/owner';
import { isOnline, onReached } from '@/lib/devices/reach';
import { useHostModels } from '@/lib/devices/runs';
import { isDesktop, isWebClient } from '@/platform/desktop';
import { engineSync } from '@/platform/link';
import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { limitReached, slotTime, useSchedules, type Schedule, type ScheduleRun } from '@/store/schedules';
import { useSettings } from '@/store/settings';
import { claimKey, claiming, compareRank, markTaken, ranFor, runningHere, selfRanked, takenElsewhere, type ClaimAnswer } from './claims';
import { dueSlot } from './cron';

/**
 * Runs schedules when they come due, on whichever device can (see ./claims for who that is). Every
 * device with the app open checks every few seconds; the first in line claims the run from the others
 * online and runs it. The rest wait a little longer each, so one that can't run it (it doesn't have
 * the model, say) leaves it to the next.
 */

const TICK_MS = 15_000;
/** How much later each device in line tries than the one before it. */
const STEP_MS = 15_000;
const MAX_WAIT_MS = 90_000;
/** How long ago a missed run may have been due to be caught up, and to still count as on time. */
export const CATCH_UP_MS = 24 * 3_600_000;
export const ON_TIME_MS = 2 * 60_000;

/** When this device first saw each slot due, so its turn in line counts from then. */
const seen = new Map<string, number>();

/** Whether this app can run things now: on a computer, or a phone that's open or kept reachable. */
const awake = () => isDesktop() || AppState.currentState === 'active' || useDevices.getState().stayReachable;

/** Why the schedule can't run on this device, or null when it can. */
export function cantRunHere(s: Schedule): string | null {
  if (isWebClient()) return 'Runs in the desktop app.';
  const project = s.projectId ? useProjects.getState().projects[s.projectId] : undefined;
  const host = projectHost(project);
  if (host && host !== selfDeviceId()) return 'Its project’s folder is on another computer.';
  if (!useSettings.getState().endpoints.some((e) => e.id === s.endpointId)) return 'Its model isn’t set up on this device.';
  return null;
}

/** Whether a paired device could run the schedule, as far as this one can tell. */
function peerCanRun(d: PairedDevice, s: Schedule) {
  if (!isOnline(d.id) || d.platform === 'server' || !d.features?.includes('schedules')) return false;
  const host = projectHost(s.projectId ? useProjects.getState().projects[s.projectId] : undefined);
  if (host && host !== d.id) return false;
  // What models it offers is known for devices that let this one run chats there.
  const offer = useHostModels.getState().offers[d.id];
  return !offer || offer.endpoints.some((e) => e.id === s.endpointId);
}

/** Where this device is in line to run the schedule (0: first), or -1 when it can't. */
function placeInLine(s: Schedule) {
  if (cantRunHere(s)) return -1;
  const me = selfRanked();
  const line = [me, ...useDevices.getState().devices.filter((d) => peerCanRun(d, s))].sort(compareRank);
  return line.findIndex((d) => d.id === me.id);
}

/** The slot a schedule is due to run for now, or null. */
export function dueNow(s: Schedule, now = Date.now()): string | null {
  if (!s.enabled || limitReached(s)) return null;
  const since = Math.max(slotTime(s.lastRun?.slot), s.createdAt, s.resumedAt ?? 0);
  try {
    const due = dueSlot(s.when, s.timezone, since, now, s.missed === 'catchUp' ? CATCH_UP_MS : ON_TIME_MS);
    return due === null ? null : String(due);
  } catch {
    return null;
  }
}

function tick() {
  if (!useSchedules.persist.hasHydrated() || !awake()) return;
  const now = Date.now();
  for (const s of Object.values(useSchedules.getState().schedules)) {
    const slot = dueNow(s, now);
    if (!slot) continue;
    const key = claimKey(s.id, slot);
    if (takenElsewhere(key) || claiming.has(key) || runningHere.has(key)) continue;
    const place = placeInLine(s);
    if (place < 0) continue;
    const first = seen.get(key) ?? now;
    seen.set(key, first);
    if (now - first < Math.min(place * STEP_MS, MAX_WAIT_MS)) continue;
    void claimAndRun(s.id, slot);
  }
  // Slots long gone needn't be kept.
  for (const [key, at] of seen) if (now - at > CATCH_UP_MS) seen.delete(key);
}

/** Asks the others online for the slot, and runs it when none says no. */
async function claimAndRun(id: string, slot: string) {
  const key = claimKey(id, slot);
  claiming.set(key, { lost: false });
  try {
    const peers = useDevices.getState().devices.filter((d) => isOnline(d.id) && d.platform !== 'server' && d.features?.includes('schedules'));
    const answers = await Promise.all(
      peers.map((d) =>
        new RemoteDevice(d).app<ClaimAnswer>('schedule.claim', { id, slot }).then(
          (a) => ({ d, ok: a?.ok !== false }),
          // One that can't be asked can't run it either.
          () => ({ d, ok: true })
        )
      )
    );
    const refused = answers.find((a) => !a.ok);
    if (refused || claiming.get(key)?.lost) {
      markTaken(key, refused?.d.id ?? 'another device');
      return;
    }
    // It may have arrived from another device meanwhile.
    if (ranFor(id, slot)) return;
    await runSchedule(id, slot);
  } finally {
    claiming.delete(key);
  }
}

/** Runs a schedule on this device for `slot`, recording the run on the schedule. */
async function runSchedule(id: string, slot: string) {
  const s = useSchedules.getState().schedules[id];
  if (!s) return;
  const key = claimKey(id, slot);
  const base: ScheduleRun = { slot, at: Date.now(), deviceId: selfDeviceId(), deviceName: selfName(), status: 'running' };
  const record = (run: Partial<ScheduleRun>) => useSchedules.getState().recordRun(id, { ...base, ...run });
  runningHere.add(key);
  record({});
  try {
    const { chatId, done } = startScheduledRun(s);
    record({ chatId });
    const error = await done;
    record({ chatId, status: error ? 'error' : 'done', ...(error ? { error } : {}) });
  } catch (e) {
    record({ status: 'error', error: e instanceof Error ? e.message : String(e) });
  } finally {
    runningHere.delete(key);
  }
}

/** Runs a schedule now, on this device (the desktop app, for its web version). */
export const runScheduleNow = engineSync('runScheduleNow', (id: string) => {
  const s = useSchedules.getState().schedules[id];
  if (!s) throw new Error('That schedule is gone.');
  const why = cantRunHere(s);
  if (why) throw new Error(why);
  void runSchedule(id, `manual:${Date.now()}`);
});

let timer: ReturnType<typeof setInterval> | undefined;

/** Starts checking for schedules that are due, once the app has; not in the desktop app's web version. */
export function startSchedules() {
  if (timer || isWebClient()) return;
  const begin = () => {
    // A run this device was writing when the app closed won't finish.
    const self = selfDeviceId();
    for (const s of Object.values(useSchedules.getState().schedules)) {
      if (s.lastRun?.status === 'running' && s.lastRun.deviceId === self && !runningHere.has(claimKey(s.id, s.lastRun.slot))) {
        useSchedules.getState().recordRun(s.id, { ...s.lastRun, status: 'error', error: 'Clanker closed before the run finished.' });
      }
    }
    tick();
  };
  if (useSchedules.persist.hasHydrated()) begin();
  else useSchedules.persist.onFinishHydration(begin);
  timer = setInterval(tick, TICK_MS);
  // Soon after a change (one made here or synced from another device) and when a device comes back.
  let soon: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    if (soon) clearTimeout(soon);
    soon = setTimeout(tick, 1_000);
  };
  useSchedules.subscribe(check);
  onReached(check);
  AppState.addEventListener('change', (state) => state === 'active' && check());
}
