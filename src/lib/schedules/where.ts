import { selfName } from '@/lib/devices/host';
import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { ANY_DEVICE, type Schedule } from '@/store/schedules';
import { canDo, compareRank, SCHEDULE_FEATURE, selfRanked, WORKFLOW_FEATURE } from './claims';

/**
 * Which device runs a schedule. Each runs on the one device picked for it (`runOn`, this device by
 * default), and only there, so two devices never both run it. Automatic (experimental) leaves it to
 * whichever device is online when it's due (see ./claims and ./runner).
 */

/**
 * Paired devices that can run schedules: not a computer running only the host, nor an older version.
 * A device that runs one of a workflow also needs a Clanker that can run workflows.
 */
export const scheduleDevices = (devices: PairedDevice[] = useDevices.getState().devices, workflow = false) =>
  devices.filter((d) => d.platform !== 'server' && canDo(d, SCHEDULE_FEATURE) && (!workflow || canDo(d, WORKFLOW_FEATURE)));

/**
 * The id of the device that runs it, or ANY_DEVICE. Schedules from before a device could be picked
 * run where they last ran at their set time; ones that never ran on the device every device puts
 * first (computers first, then by id), so all of them agree without asking each other.
 */
export function runsOn(
  s: Pick<Schedule, 'runOn' | 'lastRun' | 'workflowId'>,
  self = selfDeviceId(),
  devices = useDevices.getState().devices
): string {
  if (s.runOn) return s.runOn;
  const known = (id: string) => id === self || devices.some((d) => d.id === id);
  const ran = s.lastRun && !s.lastRun.slot.startsWith('manual:') ? s.lastRun.deviceId : undefined;
  if (ran && known(ran)) return ran;
  return [{ ...selfRanked(), id: self }, ...scheduleDevices(devices, !!s.workflowId)].sort(compareRank)[0].id;
}

export type DeviceChoice = { id: string; name: string; self: boolean; phone: boolean };

/** The devices a schedule can be set to run on: this one first, then paired ones by name. */
export function deviceChoices(workflow = false): DeviceChoice[] {
  const self = selfDeviceId();
  const me = selfRanked();
  return [
    { id: self, name: selfName(), self: true, phone: me.platform !== 'desktop' },
    ...scheduleDevices(undefined, workflow)
      .filter((d) => d.id !== self)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((d) => ({ id: d.id, name: d.name, self: false, phone: d.platform !== 'desktop' })),
  ];
}

/** A device a schedule runs on, in words: "This device (Dani-PC)", a paired one's name, or Automatic. */
export function deviceLabel(id: string) {
  if (id === ANY_DEVICE) return 'Automatic (experimental)';
  if (id === selfDeviceId()) return `This device (${selfName()})`;
  return useDevices.getState().devices.find((d) => d.id === id)?.name ?? 'A device that’s no longer paired';
}
