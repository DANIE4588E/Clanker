import * as Device from 'expo-device';
import { AppRegistry, AppState, Platform } from 'react-native';
import { desktopConfig, isDesktop, isWebClient, localFetch, localJson } from '@/platform/desktop';
import { selfDeviceId, useDevices, type DeviceFolder, type DevicePermission } from '@/store/devices';
import { ClankerHost } from '../../../modules/clanker-host';

/**
 * What lets paired devices reach this one: on a computer the desktop app's host (desktop/host), on
 * a phone a listener in the app (modules/clanker-host). Both check that a request comes from a
 * paired device and pass it on here, for the app to answer (see ./rpc). The pairs themselves are
 * kept in store/devices and handed down from there.
 */

/** A request from another device. `peerId` is null for one asking to pair. */
export type AppRequest = { id: string; method: string; peerId: string | null; body: unknown };
export type AppAnswer = { status: number; body: unknown };

/** How a device introduces itself to another. */
export type Contact = { id: string; name: string; platform: string; os: string; urls: string[] };

/** What the desktop host has saved, as Settings → Devices shows it. */
export type HostView = {
  name: string;
  lanEnabled: boolean;
  lanPort: number;
  lan: { listening: boolean; port: number; error?: string | null };
  addresses: string[];
  folders: DeviceFolder[];
};

const PORT = 8791;
const KEEP_ALIVE_TASK = 'ClankerHostKeepAlive';

/** Whether other devices can reach this one at all: not on an iPhone, which has no listener. */
export const canHost = () => isDesktop() || !!ClankerHost;

export function selfName() {
  const c = desktopConfig();
  if (c) return c.name ?? 'Computer';
  return Device.deviceName ?? Device.modelName ?? 'Phone';
}

/** The host's settings, changed or just read. Desktop only. */
export const hostSettings = (patch?: Partial<Pick<HostView, 'name' | 'lanEnabled' | 'lanPort' | 'folders'>>) =>
  patch ? localJson<HostView>('/local/host/settings', patch) : localJson<HostView>('/local/host', undefined, 'GET');

export async function contact(): Promise<Contact> {
  const c = desktopConfig();
  const host = c ? await hostSettings() : null;
  return {
    id: selfDeviceId(),
    name: host?.name ?? selfName(),
    platform: c ? 'desktop' : Platform.OS,
    os: c?.os ?? Platform.OS,
    urls: host?.addresses ?? ClankerHost?.urls() ?? [],
  };
}

/** Where a paired device was seen on the local network, for when its saved addresses don't answer. */
export async function foundUrls(id: string): Promise<string[]> {
  try {
    const all = isDesktop() ? await localJson<Record<string, string[]>>('/local/host/found', undefined, 'GET') : ClankerHost?.found();
    return all?.[id] ?? [];
  } catch {
    return [];
  }
}

// ---- Letting devices in ----------------------------------------------------------------------

/** What the host checks callers against. A computer's host also keeps these, to answer without the app. */
export type HostPeer = { id: string; token: string; name: string; permission: DevicePermission; deviceId?: string | null; platform?: string | null };

const peers = () =>
  useDevices
    .getState()
    .devices.filter((d) => d.token)
    .map((d) => ({
      id: d.theirId,
      token: d.token!,
      name: d.name,
      permission: d.access === 'full' ? ('full' as const) : ('read' as const),
      deviceId: d.id,
      platform: d.platform ?? '',
    }));

/** The devices a computer's host let in before this app kept the pairs. */
export const savedPeers = async () => (isDesktop() ? (await localJson<{ peers: HostPeer[] }>('/local/host/peers', undefined, 'GET')).peers : []);

let sent = '';
/** Tells the host who may call, and waits until it knows. */
export async function letIn() {
  const list = peers();
  const now = JSON.stringify(list);
  if (now === sent) return;
  if (isDesktop()) await localJson('/local/host/peers', { peers: list });
  else ClankerHost?.setPeers(list.map(({ platform: _, ...p }) => p));
  sent = now;
}

// ---- Listening -------------------------------------------------------------------------------

let answer: ((request: AppRequest) => Promise<AppAnswer>) | null = null;

async function reply(request: AppRequest) {
  const { status, body } = await answer!(request);
  if (isDesktop()) await localJson('/local/rpc/reply', { id: request.id, status, body }).catch(() => {});
  else ClankerHost?.reply(request.id, status, JSON.stringify(body));
}

/** Sets who answers, and on a computer starts taking requests from the host. */
export function onRequests(fn: (request: AppRequest) => Promise<AppAnswer>) {
  if (answer || isWebClient() || !canHost()) return;
  answer = fn;
  if (!isDesktop()) {
    ClankerHost!.addListener('onRequest', ({ body, ...request }) => {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(body || '{}');
      } catch {}
      void reply({ ...request, body: parsed });
    });
    return;
  }
  void (async () => {
    for (;;) {
      try {
        const res = await localFetch('/local/rpc/next');
        if (res.status === 204) continue;
        void reply((await res.json()) as AppRequest);
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  })();
}

/** Starts listening on the network, if it isn't yet. */
export async function listen() {
  await letIn();
  if (isDesktop()) {
    const view = await hostSettings();
    const { lan } = view.lanEnabled ? view : await hostSettings({ lanEnabled: true });
    if (lan.error) throw new Error(lan.error);
  } else if (ClankerHost) {
    await ClankerHost.start({ deviceId: selfDeviceId(), name: selfName(), os: Platform.OS, port: PORT });
    await keepReachable();
  }
}

export async function stopListening() {
  if (isDesktop()) {
    await hostSettings({ lanEnabled: false });
  } else {
    await keepReachable();
    await ClankerHost?.stop();
  }
}

// ---- A phone in the background ----------------------------------------------------------------

// React Native pauses timers while the app isn't on screen; a headless task keeps them running for
// as long as "Stay reachable in background" does. Native ends it.
if (Platform.OS === 'android') AppRegistry.registerHeadlessTask(KEEP_ALIVE_TASK, () => () => new Promise<void>(() => {}));

let shown = '';

/** Matches the background notification to the setting. It can only be put up while the app is on screen. */
export async function keepReachable() {
  if (Platform.OS !== 'android' || !ClankerHost) return;
  const { stayReachable, devices } = useDevices.getState();
  const names = stayReachable ? devices.map((d) => d.name).join(', ') : '';
  if (names === shown || (names && AppState.currentState !== 'active')) return;
  const before = shown;
  shown = names;
  await ClankerHost.setForeground(!!names, 'Reachable for your devices', names).catch(() => {
    shown = before;
  });
}
