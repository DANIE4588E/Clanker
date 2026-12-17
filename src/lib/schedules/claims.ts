import { Platform } from 'react-native';
import { isDesktop } from '@/platform/desktop';
import { selfDeviceId, type PairedDevice } from '@/store/devices';
import { slotTime, useSchedules } from '@/store/schedules';

/**
 * Which device runs a schedule when it comes due. Every device that could run it asks the others
 * online first ("schedule.claim"), computers before phones; one already running it, or that claimed
 * it first and ranks higher, says no. What's settled here lives only while the app runs: once a run
 * starts, the schedule's `lastRun` says so everywhere through syncing.
 */

export const claimKey = (id: string, slot: string) => `${id}@${slot}`;

/** How long a slot another device claimed stays its own, unless its run shows up sooner. */
export const CLAIM_MS = 10 * 60_000;

/** Slots this device is claiming, with whether a device that ranks higher took them meanwhile. */
export const claiming = new Map<string, { lost: boolean }>();
/** Slots running on this device now. */
export const runningHere = new Set<string>();
/** Slots another device claimed, by its id, and when. */
const taken = new Map<string, { device: string; at: number }>();

type Ranked = { id: string; platform?: string };

/** Computers first, then phones; device ids break ties, so every device puts them in the same order. */
export function compareRank(a: Ranked, b: Ranked) {
  const kind = (d: Ranked) => (d.platform === 'desktop' ? 0 : 1);
  return kind(a) - kind(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export const selfRanked = (): Ranked => ({ id: selfDeviceId(), platform: isDesktop() ? 'desktop' : Platform.OS });

/** Whether another device has the slot. */
export function takenElsewhere(key: string) {
  const t = taken.get(key);
  if (!t) return false;
  if (Date.now() - t.at < CLAIM_MS) return true;
  taken.delete(key);
  return false;
}

/** Notes that another device has (or said it has) the slot. */
export const markTaken = (key: string, device: string) => void taken.set(key, { device, at: Date.now() });

/** Whether the schedule has run for `slot`, or for a later one, as far as this device knows. */
export function ranFor(id: string, slot: string) {
  const last = useSchedules.getState().schedules[id]?.lastRun;
  if (!last) return false;
  return last.slot === slot || (!slot.startsWith('manual:') && slotTime(last.slot) >= slotTime(slot));
}

export type ClaimAnswer = { ok: boolean; reason?: string };

export const scheduleHandlers = {
  'schedule.claim': (body: { id?: unknown; slot?: unknown }, from: PairedDevice): ClaimAnswer => {
    const id = String(body?.id ?? '');
    const slot = String(body?.slot ?? '');
    if (!id || !slot) return { ok: false, reason: 'Nothing to claim.' };
    const key = claimKey(id, slot);
    if (ranFor(id, slot) || runningHere.has(key)) return { ok: false, reason: 'It already ran for that time here.' };
    const mine = claiming.get(key);
    if (mine && !mine.lost) {
      if (compareRank(selfRanked(), from) < 0) return { ok: false, reason: 'This device is running it.' };
      mine.lost = true;
    }
    const t = taken.get(key);
    if (t && t.device !== from.id && Date.now() - t.at < CLAIM_MS) return { ok: false, reason: 'Another device is running it.' };
    markTaken(key, from.id);
    return { ok: true };
  },
};
