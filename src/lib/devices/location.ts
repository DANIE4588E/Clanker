import { currentPosition, positionSupported } from '@/lib/location/position';
import type { Position } from '@/lib/location/types';
import { useDevices, type PairedDevice } from '@/store/devices';
import { useSettings } from '@/store/settings';
import { RemoteDevice } from './client';
import { isOnline } from './reach';

/**
 * Where a paired device is. A chat may run on the computer at home while the user writes in it from
 * their phone, and then "near me" means near the phone.
 */

/** What a device has to announce in `features` to be asked. */
export const LOCATION_FEATURE = 'location';

/** The device the user last wrote from in each chat that runs here, when that wasn't this one. */
const wroteFrom = new Map<string, string>();
export function noteWriter(conversationId: string, deviceId: string | null) {
  if (deviceId) wroteFrom.set(conversationId, deviceId);
  else wroteFrom.delete(conversationId);
}

/** Paired devices that can say where they are. */
export const locatable = () =>
  useDevices.getState().devices.filter((d) => d.permission === 'full' && d.features?.includes(LOCATION_FEATURE));

export const writerOf = (conversationId: string): PairedDevice | undefined =>
  locatable().find((d) => d.id === wroteFrom.get(conversationId));

export async function positionOf(device: PairedDevice, precise: boolean, signal?: AbortSignal): Promise<Position> {
  if (!isOnline(device.id)) throw new Error(`${device.name} can’t be reached right now. Ask the user to open Clanker there.`);
  return new RemoteDevice(device).app<Position>('location.get', { precise }, signal);
}

export const locationHandlers = {
  'location.get': async ({ precise }: { precise?: boolean }, from: PairedDevice): Promise<Position> => {
    if (from.access !== 'full') throw new Error(`${from.name} only syncs with this device, so it can’t ask where it is.`);
    const { tools, disabledTools } = useSettings.getState();
    if (!tools || disabledTools.includes('get_location')) throw new Error('Location is turned off for models on this device, in Clanker’s settings under Tools.');
    if (!positionSupported()) throw new Error('This device can’t say where it is. Update Clanker there.');
    return currentPosition(precise === true);
  },
};
