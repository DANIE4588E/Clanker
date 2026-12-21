import { AppState } from 'react-native';
import { startScheduledRun } from '@/lib/chat';
import { RemoteDevice } from '@/lib/devices/client';
import { selfName } from '@/lib/devices/host';
import { projectHost } from '@/lib/devices/owner';
import { isOnline, onReached } from '@/lib/devices/reach';
import { useHostModels } from '@/lib/devices/runs';
import { launchWorkflow } from '@/lib/workflows/launch';
import { isDesktop, isWebClient } from '@/platform/desktop';
import { engineAsync } from '@/platform/link';
import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { useChats } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { ANY_DEVICE, limitReached, slotTime, useSchedules, type Schedule, type ScheduleRun } from '@/store/schedules';
import { useSettings } from '@/store/settings';
import { useFlowHistory, useWorkflows } from '@/store/workflows';
import { canDo, claimKey, claiming, compareRank, markTaken, ranFor, runningHere, selfRanked, setRunHere, takenElsewhere, WORKFLOW_FEATURE, type ClaimAnswer } from './claims';
import { dueSlot } from './cron';
import { destinationChat } from './destination';
import { launchOptions, targetProblem } from './targets';
import { runsOn, scheduleDevices } from './where';

/**
 * Runs schedules when they come due. Every device with the app open checks every few seconds.
 *
 * A schedule set to one device (see ./where) runs there and nowhere else: that device is the only one
 * that records its runs, so it always knows whether it ran, and no other needs asking.
 *
 * One set to Automatic (experimental) runs on whichever device can (see ./claims): the first in line
 * claims the run from the others online and runs it; the rest wait a little longer each, so one that
 * can't run it (it doesn't have the model, say) leaves it to the next. Two things kept that from being
 * safe, and are guarded against here:
 * - A device that had just opened (or woken) decided before syncing had brought in the run another
 *   device made meanwhile, and caught it up again. It now waits a while after waking first.
 * - A device that couldn't be asked counted as agreeing, although it may have run it (it was asleep,
 *   or on another network). Now a run goes ahead only when every device online agreed, and a
 *   missed run is caught up only when every device that could have run it agreed.
 *
 * A schedule that runs a workflow (see ./targets) launches the workflow instead of sending a prompt,
 * unattended, and only on a device that has it and can run workflows: a device on an older Clanker
 * would only send the note kept in the schedule's `prompt`.
 */

const TICK_MS = 15_000;
/** How much later each device in line tries than the one before it. */
const STEP_MS = 15_000;
const MAX_WAIT_MS = 90_000;
/** Automatic only: how long after waking a device waits, for syncing to bring in runs made meanwhile. */
const SETTLE_MS = 30_000;
/** Automatic only: how long a device waits to ask again when not every device could be asked. */
const RETRY_MS = 60_000;
/** How long ago a missed run may have been due to be caught up, and to still count as on time. */
export const CATCH_UP_MS = 24 * 3_600_000;
export const ON_TIME_MS = 2 * 60_000;

/** When this device first saw each slot due, so its turn in line counts from then. */
const seen = new Map<string, number>();
/** Since when this app has been able to run things (0: it can't now). */
let awakeSince = 0;

/** Whether this app can run things now: on a computer, or a phone that's open or kept reachable. */
const awake = () => isDesktop() || AppState.currentState === 'active' || useDevices.getState().stayReachable;

/** Why the schedule can't run on this device, or null when it can. */
export function cantRunHere(s: Schedule): string | null {
  try {
    destinationChat(s);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  const project = s.projectId ? useProjects.getState().projects[s.projectId] : undefined;
  const host = projectHost(project);
  if (host && host !== selfDeviceId()) return 'Its project’s folder is on another computer.';
  if (!useSettings.getState().endpoints.some((e) => e.id === s.endpointId)) return 'Its model isn’t set up on this device.';
  const problem = targetProblem(s);
  if (problem) return problem.detail;
  return null;
}

/** Why Run now can't run it from here (on this device, or by asking the one it runs on), or null. */
export function cantRunNow(s: Schedule): string | null {
  const where = runsOn(s);
  if (where === ANY_DEVICE || where === selfDeviceId()) return cantRunHere(s);
  const d = useDevices.getState().devices.find((x) => x.id === where);
  if (!d) return 'The device it runs on is no longer paired. Pick another one.';
  if (!isOnline(d.id)) return `${d.name} can’t be reached right now.`;
  if (d.permission !== 'full') return `${d.name} only syncs with this device, so it can’t be asked to run it.`;
  if (s.workflowId && !canDo(d, WORKFLOW_FEATURE)) return `${d.name} runs a Clanker that can’t run workflows. Update it there, or run it on a device that can.`;
  return null;
}

/** Whether a paired device could run the schedule, as far as this one can tell; `online` too, when asked. */
function peerCanRun(d: PairedDevice, s: Schedule, online = true) {
  if ((online && !isOnline(d.id)) || d.platform === 'server' || !canDo(d, 'schedules')) return false;
  // One that can only send prompts mustn't take a run of a workflow: it would send the note in its prompt.
  if (s.workflowId && !canDo(d, WORKFLOW_FEATURE)) return false;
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

/** Everything a schedule's run goes by has been read back from storage. */
const loaded = () => [useSchedules, useChats, useDevices, useSettings, useProjects, useWorkflows, useFlowHistory].every((s) => s.persist.hasHydrated());

let lastTick = 0;

/** Looks for schedules due now and runs those this device should (every few seconds; exported for tests). */
export function tick() {
  if (!loaded()) return;
  const now = Date.now();
  // A computer that slept (its timers stopped) wakes as if just opened.
  if (!awake() || now - lastTick > 3 * TICK_MS) awakeSince = 0;
  lastTick = now;
  if (!awake()) return;
  if (!awakeSince) awakeSince = now;
  const self = selfDeviceId();
  for (const s of Object.values(useSchedules.getState().schedules)) {
    const where = runsOn(s, self);
    // One from before a device could be picked that runs here says so, for every device to see.
    if (!s.runOn && where === self) useSchedules.getState().update(s.id, { runOn: self });
    const slot = dueNow(s, now);
    if (!slot) continue;
    const key = claimKey(s.id, slot);
    if (claiming.has(key) || runningHere.has(key)) continue;
    if (where === self) {
      const why = cantRunHere(s);
      // Said on the schedule, rather than tried again every few seconds.
      if (why) useSchedules.getState().recordRun(s.id, { slot, at: now, deviceId: self, deviceName: selfName(), status: 'error', error: why });
      else void runSchedule(s.id, slot);
      continue;
    }
    if (where !== ANY_DEVICE || takenElsewhere(key) || now - awakeSince < SETTLE_MS) continue;
    const place = placeInLine(s);
    if (place < 0) continue;
    const first = seen.get(key) ?? now;
    seen.set(key, first);
    if (now - first < Math.min(place * STEP_MS, MAX_WAIT_MS)) continue;
    void claimAndRun(s, slot);
  }
  // Slots long gone needn't be kept.
  for (const [key, at] of seen) if (now - at > CATCH_UP_MS) seen.delete(key);
}

/** Automatic: asks the others for the slot, and runs it when all that had to agree did. */
async function claimAndRun(s: Schedule, slot: string) {
  const { id } = s;
  const key = claimKey(id, slot);
  claiming.set(key, { lost: false });
  try {
    const peers = scheduleDevices(undefined, !!s.workflowId);
    // A missed run may have been made by any device that could have, while this one wasn't looking.
    const late = Date.now() - slotTime(slot) > ON_TIME_MS;
    if (late && peers.some((d) => !isOnline(d.id) && peerCanRun(d, s, false))) {
      markTaken(key, 'unconfirmed', RETRY_MS);
      return;
    }
    const answers = await Promise.all(
      peers
        .filter((d) => isOnline(d.id))
        .map((d) =>
          new RemoteDevice(d).app<ClaimAnswer>('schedule.claim', { id, slot }).then(
            (a) => ({ d, ok: a?.ok !== false, asked: true }),
            () => ({ d, ok: false, asked: false })
          )
        )
    );
    const refused = answers.find((a) => a.asked && !a.ok);
    if (refused || claiming.get(key)?.lost) {
      markTaken(key, refused?.d.id ?? 'another device');
      return;
    }
    // One that couldn't be asked may be running it: try again in a while.
    if (answers.some((a) => !a.asked)) {
      markTaken(key, 'unconfirmed', RETRY_MS);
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
    // Its workflow runs itself, with nobody there to review it; the others send the prompt to the agent.
    const run: { chatId: string; runId?: string; done: Promise<string | undefined> } = s.workflowId
      ? launchWorkflow(launchOptions(s))
      : startScheduledRun(s);
    record({ chatId: run.chatId, ...(run.runId ? { runId: run.runId } : {}) });
    const error = await run.done;
    record({
      chatId: run.chatId,
      ...(run.runId ? { runId: run.runId } : {}),
      status: error ? 'error' : 'done',
      ...(error ? { error } : {}),
    });
  } catch (e) {
    record({ status: 'error', error: e instanceof Error ? e.message : String(e) });
  } finally {
    runningHere.delete(key);
  }
}

/** Runs a schedule now on this device, whatever device it's set to. */
function runHere(id: string) {
  const s = useSchedules.getState().schedules[id];
  if (!s) throw new Error('That schedule isn’t on this device yet. Try again once it has synced.');
  const why = cantRunHere(s);
  if (why) throw new Error(why);
  void runSchedule(id, `manual:${Date.now()}`);
}

/**
 * Runs a schedule now: here, or on the device it's set to, which is asked to (the desktop app runs
 * it for its web version).
 */
export const runScheduleNow = engineAsync('runScheduleNow', async (id: string) => {
  const s = useSchedules.getState().schedules[id];
  if (!s) throw new Error('That schedule is gone.');
  const why = cantRunNow(s);
  if (why) throw new Error(why);
  const where = runsOn(s);
  if (where === ANY_DEVICE || where === selfDeviceId()) return runHere(id);
  const d = useDevices.getState().devices.find((x) => x.id === where)!;
  await new RemoteDevice(d).app('schedule.run', { id });
});

let timer: ReturnType<typeof setInterval> | undefined;

/** Starts checking for schedules that are due, once the app has; not in the desktop app's web version. */
export function startSchedules() {
  if (timer || isWebClient()) return;
  setRunHere(runHere);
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
  AppState.addEventListener('change', (state) => {
    // A phone put away stops ticking: back, it counts as just woken.
    if (!awake()) awakeSince = 0;
    if (state === 'active') check();
  });
}
