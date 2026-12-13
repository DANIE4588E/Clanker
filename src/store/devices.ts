import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { SecretMirror, secretKey } from '@/lib/secrets';
import { jsonFileStorage, uid } from '@/lib/storage';
import { desktopConfig } from '@/platform/desktop';

/**
 * Other computers this app may use: paired through a pairing code from Clanker on that computer
 * (Settings → Devices). The agent reaches their shared folders as `handle:path` and can run commands
 * there; chats sync with them and turns can run on them (lib/devices).
 */
export type DeviceFolder = { path: string; label: string };
export type DevicePermission = 'read' | 'ask' | 'full';

export type PairedDevice = {
  /** The host's own device id (the "bridge" in the pairing code), which signs and is signed for. */
  id: string;
  /** This app's peer id on that host: which token it signs with. */
  peerId: string;
  name: string;
  /** What the agent writes before a path on this device: "pc" in "pc:C:/notes.txt". */
  handle: string;
  urls: string[];
  os?: string;
  shell?: string;
  folders: DeviceFolder[];
  /** What the host's user allowed this app. */
  permission: DevicePermission;
  /** With full access: ask here before the agent changes files or runs commands there. ("ask" always asks.) */
  askFirst: boolean;
  /** Whether this app syncs chats with the device. */
  sync: boolean;
  pairedAt: number;
  lastSeen?: number;
  /** In memory only: the signing token, kept in the keychain. */
  token?: string;
};

interface DevicesState {
  /** This install's id, sent to hosts it pairs with. The desktop app uses its host's. */
  selfId: string;
  devices: PairedDevice[];
  save: (device: PairedDevice) => void;
  update: (id: string, patch: Partial<PairedDevice>) => void;
  remove: (id: string) => void;
}

const deviceSecrets = new SecretMirror<DevicesState>({
  slots: (s) => s.devices.map((d) => secretKey('device', d.id)),
  values: (s) => Object.fromEntries(s.devices.filter((d) => d.token).map((d) => [secretKey('device', d.id), d.token!])),
  restore: (s, loaded) => {
    let changed = false;
    const devices = s.devices.map((d) => {
      const token = loaded.get(secretKey('device', d.id));
      if (d.token || !token) return d;
      changed = true;
      return { ...d, token };
    });
    return changed ? { devices } : null;
  },
});
export const useDevices = create<DevicesState>()(
  persist(
    (set) => ({
      selfId: uid(),
      devices: [],
      save: (device) =>
        set((s) => ({
          devices: s.devices.some((d) => d.id === device.id) ? s.devices.map((d) => (d.id === device.id ? device : d)) : [...s.devices, device],
        })),
      update: (id, patch) => set((s) => ({ devices: s.devices.map((d) => (d.id === id ? { ...d, ...patch } : d)) })),
      remove: (id) => set((s) => ({ devices: s.devices.filter((d) => d.id !== id) })),
    }),
    {
      name: 'devices',
      storage: jsonFileStorage,
      version: 1,
      // Tokens go to the keychain once it has them (see SecretMirror).
      partialize: (s) => ({
        selfId: s.selfId,
        devices: s.devices.map(({ token, ...d }) =>
          token && deviceSecrets.isSaved(secretKey('device', d.id), token) ? d : { ...d, ...(token ? { token } : {}) }
        ),
      }),
    }
  )
);

deviceSecrets.attach(useDevices);

/** Waits until device tokens are back from the keychain (or gave up), before using a device. */
export const devicesReady = () => deviceSecrets.ready();

/** This install's id: the desktop host's, or one made up on first launch. */
export const selfDeviceId = () => desktopConfig()?.deviceId ?? useDevices.getState().selfId;

/** A handle for a new device: its name in lowercase letters and digits, unique, at least 2 long. */
export function handleFor(name: string, taken: string[]) {
  let base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 16);
  // One letter would read as a Windows drive ("c:").
  if (base.length < 2) base = `pc${base}`;
  let handle = base;
  for (let i = 2; taken.includes(handle); i++) handle = `${base}${i}`;
  return handle;
}

export const deviceByHandle = (handle: string) => useDevices.getState().devices.find((d) => d.handle === handle.toLowerCase());
