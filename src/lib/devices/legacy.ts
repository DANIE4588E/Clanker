import { jsonFileStorage } from '@/lib/storage';
import { isDesktop } from '@/platform/desktop';
import { useChats } from '@/store/chats';
import { devicesReady, handleFor, selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { letIn, savedPeers, type HostPeer } from './host';

/**
 * Carries over what versions before two-way pairing saved, so nobody has to pair again.
 *
 * Then the device that scanned a code kept a record of the computer, and the computer's host one of
 * the device; now both keep the same one. The token is the same on both sides already.
 */
export async function adoptOldPairs() {
  await devicesReady();
  await adoptRunOn();
  if (!isDesktop()) return;
  for (const peer of await savedPeers()) if (peer.deviceId && peer.deviceId !== selfDeviceId()) adopt(peer, peer.deviceId);
  await letIn();
}

function adopt(peer: HostPeer, id: string) {
  const { devices, save } = useDevices.getState();
  const before = devices.find((d) => d.id === id);
  // Two computers that each scanned the other's code have two tokens. Both settle on the lower one.
  if (before?.token && before.token <= peer.token) return;
  const access = peer.permission === 'read' ? 'sync' : 'full';
  const device: PairedDevice = {
    folders: [],
    urls: [],
    askFirst: false,
    handle: handleFor(peer.name, devices.map((d) => d.handle)),
    name: peer.name,
    pairedAt: Date.now(),
    ...before,
    id,
    peerId: selfDeviceId(),
    theirId: peer.id,
    token: peer.token,
    platform: peer.platform ?? before?.platform,
    access,
    permission: before?.permission ?? (access === 'full' ? 'full' : 'read'),
  };
  save(device);
}

/** Which chats ran on a computer had a file of its own; it's with the chat now. */
async function adoptRunOn() {
  const saved = await jsonFileStorage.getItem('handoff');
  const runOn = (saved?.state as { runOn?: Record<string, string> } | undefined)?.runOn ?? {};
  for (const [chat, device] of Object.entries(runOn)) {
    if (useChats.getState().conversations[chat] && !useChats.getState().conversations[chat].runsOn) useChats.getState().setRunsOn(chat, device);
  }
  if (saved) await jsonFileStorage.removeItem('handoff');
}
