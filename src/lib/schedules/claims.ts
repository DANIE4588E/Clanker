import { Platform } from 'react-native';
import { isDesktop } from '@/platform/desktop';
import { selfDeviceId, type PairedDevice } from '@/store/devices';
import { ANY_DEVICE, slotTime, useSchedules } from '@/store/schedules';

/**
 * Who runs a schedule set to Automatic (experimental) when it comes due. Every device that could run
 * it asks the others first ("schedule.claim"), computers before phones; one already running it, or
 * that claimed it first and ranks higher, says no. What's settled here lives only while the app
 * runs: once a run starts, the schedule's `lastRun` says so everywhere through syncing.
 *
 * Schedules set to one device run only there (see ./where), and a claim from any other device for
 * one of them is refused, so a device on an older version that still claims every schedule can't
 * run it as well. Nor is one for a workflow given to a device whose Clanker can't run workflows: it
 * would only send the note kept in the schedule's prompt.
 */

export const claimKey = (id: string, slot: string) => `${id}@${slot}`;

/** What a device has to announce in `features` to run schedules at all, and to run one of a workflow. */
export const SCHEDULE_FEATURE = 'schedules';
export const WORKFLOW_FEATURE = 'workflows';

/** Whether a paired device says it can do `feature`. */
export const canDo = (d: Pick<PairedDevice, 'features'>, feature: string) => !!d.features?.includes(feature);

/** How long a slot another device claimed stays its own, unless its run shows up sooner. */
export const CLAIM_MS = 10 * 60_000;

/** Slots this device is claiming, with whether a device that ranks higher took them meanwhile. */
export const claiming = new Map<string, { lost: boolean }>();
/** Slots running on this device now. */
export const runningHere = new Set<string>();
/** Slots another device claimed, by its id, when, and for how long it holds. */
const taken = new Map<string, { device: string; at: number; ms: number }>();

type Ranked = { id: string; platform?: string };

/** Computers first, then phones; device ids break ties, so every device puts them in the same order. */
export function compareRank(a: Ranked, b: Ranked) {
  const kind = (d: Ranked) => (d.platform === 'desktop' ? 0 : 1);
  return kind(a) - kind(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export const selfRanked = (): Ranked => ({ id: selfDeviceId(), platform: isDesktop() ? 'desktop' : Platform.OS });

/** Whether another device has the slot (or this one is waiting before it tries again). */
export function takenElsewhere(key: string) {
  const t = taken.get(key);
  if (!t) return false;
  if (Date.now() - t.at < t.ms) return true;
  taken.delete(key);
  return false;
}

/** Notes that another device has (or said it has) the slot, for `ms`. */
export const markTaken = (key: string, device: string, ms = CLAIM_MS) => void taken.set(key, { device, at: Date.now(), ms });

/** Whether the schedule has run for `slot`, or for a later one, as far as this device knows. */
export function ranFor(id: string, slot: string) {
  const last = useSchedules.getState().schedules[id]?.lastRun;
  if (!last) return false;
  return last.slot === slot || (!slot.startsWith('manual:') && slotTime(last.slot) >= slotTime(slot));
}

export type ClaimAnswer = { ok: boolean; reason?: string };

/** Runs a schedule here now, for another device's Run now (set by ./runner, which this can't import). */
let runHere: ((id: string) => void) | null = null;
export const setRunHere = (fn: (id: string) => void) => void (runHere = fn);

export const scheduleHandlers = {
  'schedule.claim': (body: { id?: unknown; slot?: unknown }, from: PairedDevice): ClaimAnswer => {
    const id = String(body?.id ?? '');
    const slot = String(body?.slot ?? '');
    if (!id || !slot) return { ok: false, reason: 'Nothing to claim.' };
    const key = claimKey(id, slot);
    if (ranFor(id, slot) || runningHere.has(key)) return { ok: false, reason: 'It already ran for that time here.' };
    const s = useSchedules.getState().schedules[id];
    const runOn = s?.runOn;
    if (runOn && runOn !== ANY_DEVICE && runOn !== from.id) return { ok: false, reason: 'It runs on another device.' };
    // A device that can only send prompts mustn't take a run of a workflow: it would send the note kept in its prompt.
    if (s?.workflowId && !canDo(from, WORKFLOW_FEATURE)) return { ok: false, reason: 'It runs a workflow, which that device can’t run.' };
    const mine = claiming.get(key);
    if (mine && !mine.lost) {
      if (compareRank(selfRanked(), from) < 0) return { ok: false, reason: 'This device is running it.' };
      mine.lost = true;
    }
    const t = taken.get(key);
    if (t && t.device !== from.id && Date.now() - t.at < t.ms) return { ok: false, reason: 'Another device is running it.' };
    markTaken(key, from.id);
    return { ok: true };
  },
  /** Run now, asked for on another device, for a schedule that runs on this one. */
  'schedule.run': (body: { id?: unknown }) => {
    const id = String(body?.id ?? '');
    if (!id) throw new Error('Which schedule?');
    if (!runHere) throw new Error('Schedules haven’t started on this device yet. Try again in a moment.');
    runHere(id);
    return { ok: true };
  },
};
