import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import { SecretMirror, secretKey } from '@/lib/secrets';
import { jsonFileStorage, uid } from '@/lib/storage';
import { desktopConfig } from '@/platform/desktop';

/**
 * The user's other devices with Clanker, paired in Settings → Devices (lib/devices/pairing). Both
 * devices of a pair keep the same kind of record and may call each other: chats, files and settings
 * sync, chats can run on the other one, and the agent reaches a computer's shared folders as
 * `handle:path`.
 */
export type DeviceFolder = { path: string; label: string };
/** What a device lets another do: "read" is sync only, and "ask" comes from older versions. */
export type DevicePermission = 'read' | 'ask' | 'full';
/** Full access: run chats, and use the files and shell of shared folders. Sync only: neither. */
export type DeviceAccess = 'full' | 'sync';

export type PairedDevice = {
  /** The device's own id. */
  id: string;
  /** What this device signs as when it calls the other: its own id or, in older pairs, one the other gave it. */
  peerId: string;
  /** What the other signs as when it calls here, likewise. */
  theirId: string;
  name: string;
  /** What the agent writes before a path on this device: "pc" in "pc:C:/notes.txt". */
  handle: string;
  urls: string[];
  /** The port it listens on, to call it back at an address it called from. */
  port?: number;
  /** What it's found by from any network, when that's on there (see `anywhere`). */
  node?: string;
  /** "android", "ios", "desktop", or "server" for a computer running only the host. */
  platform?: string;
  os?: string;
  /** What its version can do that older ones can't, as it said when it last said hello (see lib/devices/host). */
  features?: string[];
  shell?: string;
  folders: DeviceFolder[];
  /** What it may do here, as picked on this device. */
  access: DeviceAccess;
  /** What this device may do there, as picked on that one. */
  permission: DevicePermission;
  /** With full access: ask here before the agent changes files or runs commands there. ("ask" always asks.) */
  askFirst: boolean;
  pairedAt: number;
  lastSeen?: number;
  /** In memory only: the signing token, kept in the keychain. */
  token?: string;
};

interface DevicesState {
  /** This install's id, sent to hosts it pairs with. The desktop app uses its host's. */
  selfId: string;
  devices: PairedDevice[];
  /** Keep everything in sync with paired devices whenever they can be reached. */
  autoSync: boolean;
  /** On a phone: go on answering paired devices while the app is in the background. */
  stayReachable: boolean;
  /** Reach paired devices, and be reached, from any network (experimental). */
  anywhere: boolean;
  setAutoSync: (on: boolean) => void;
  setStayReachable: (on: boolean) => void;
  setAnywhere: (on: boolean) => void;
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
      autoSync: true,
      stayReachable: false,
      anywhere: false,
      setAutoSync: (autoSync) => set({ autoSync }),
      setStayReachable: (stayReachable) => set({ stayReachable }),
      setAnywhere: (anywhere) => set({ anywhere }),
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
      version: 2,
      // Pairs from before both sides could call each other: the other side signs with its own id.
      migrate: (persisted, version) => {
        const s = persisted as DevicesState;
        if (version >= 2 || !s?.devices) return s;
        const old = s.devices as (PairedDevice & { sync?: boolean })[];
        return {
          ...s,
          autoSync: !old.length || old.some((d) => d.sync !== false),
          devices: old.map(({ sync: _, ...d }) => ({
            ...d,
            theirId: d.id,
            platform: 'desktop',
            access: d.permission === 'read' ? ('sync' as const) : ('full' as const),
          })),
        };
      },
      // Tokens go to the keychain once it has them (see SecretMirror).
      partialize: (s) => ({
        selfId: s.selfId,
        autoSync: s.autoSync,
        stayReachable: s.stayReachable,
        anywhere: s.anywhere,
        devices: s.devices.map(({ token, ...d }) =>
          token && deviceSecrets.isSaved(secretKey('device', d.id), token) ? d : { ...d, ...(token ? { token } : {}) }
        ),
      }),
    }
  )
);

deviceSecrets.attach(useDevices);
mirror('devices', useDevices);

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
