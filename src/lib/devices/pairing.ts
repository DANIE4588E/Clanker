import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { pairingLinkParams } from '@/lib/remote/pairing';
import { desktopConfig } from '@/platform/desktop';
import { handleFor, selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { RemoteDevice } from './client';

/** A desktop's pairing code (Settings → Devices → Pair a device there), as its host writes it. */
export type DevicePairing = { hostId: string; peerId: string; token: string; name: string; os?: string; urls: string[] };

type Params = Record<string, string | string[] | undefined>;

function httpUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** From the clanker://pair link's parameters: kind=device, bridge (the host's id), peer, token, name, os, and url per address. */
export function devicePairingFromParams(params: Params): DevicePairing | null {
  const all = (key: string) => [params[key] ?? []].flat();
  if (all('kind')[0] !== 'device') return null;
  const hostId = all('bridge')[0]?.trim();
  const peerId = all('peer')[0]?.trim();
  const token = all('token')[0]?.trim();
  const urls = all('url').map((u) => u.trim().replace(/\/+$/, '')).filter(httpUrl);
  if (!hostId || !peerId || !token || token.length < 32 || !urls.length) return null;
  return {
    hostId,
    peerId,
    token,
    name: (all('name')[0] ?? '').trim().slice(0, 60) || 'Computer',
    os: all('os')[0]?.trim() || undefined,
    urls: [...new Set(urls)],
  };
}

export function parseDeviceLink(text: string): DevicePairing | null {
  const params = pairingLinkParams(text);
  return params && devicePairingFromParams(params);
}

/** What this install calls itself on the hosts it pairs with. */
export function selfName() {
  const c = desktopConfig();
  if (c) return c.name ?? 'Computer';
  return Device.deviceName ?? Device.modelName ?? (Platform.OS === 'ios' ? 'iPhone' : 'Phone');
}

/**
 * Pairs with a host from its code: checks that the host answers with that token (and that it's
 * the computer the code names), introduces this install to it, and saves it. Pairing again with a
 * computer already paired keeps its handle and settings.
 */
export async function pairDevice(pairing: DevicePairing): Promise<PairedDevice> {
  if (pairing.hostId === selfDeviceId()) throw new Error("That's this computer's own code. Pair from another device.");
  const { devices } = useDevices.getState();
  const existing = devices.find((d) => d.id === pairing.hostId);
  const draft: PairedDevice = {
    id: pairing.hostId,
    peerId: pairing.peerId,
    token: pairing.token,
    name: pairing.name,
    handle: existing?.handle ?? handleFor(pairing.name, devices.map((d) => d.handle)),
    urls: pairing.urls,
    os: pairing.os,
    folders: existing?.folders ?? [],
    permission: existing?.permission ?? 'ask',
    askFirst: existing?.askFirst ?? true,
    sync: existing?.sync ?? true,
    pairedAt: existing?.pairedAt ?? Date.now(),
  };
  const client = new RemoteDevice(draft);
  const info = await client.info(undefined, true);
  if (info.deviceId !== pairing.hostId) throw new Error('Another computer answered at that address. Make a new code and try again.');
  await client.hello({ name: selfName(), deviceId: selfDeviceId(), platform: desktopConfig() ? `desktop-${desktopConfig()!.os}` : Platform.OS });
  const device: PairedDevice = {
    ...draft,
    name: info.name,
    os: info.os,
    shell: info.shell,
    folders: info.folders,
    permission: info.permission,
    askFirst: info.permission === 'full' ? (existing?.askFirst ?? false) : info.permission === 'ask',
    lastSeen: Date.now(),
  };
  useDevices.getState().save(device);
  return device;
}
