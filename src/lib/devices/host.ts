import * as Device from 'expo-device';
import { AppRegistry, AppState, Platform } from 'react-native';
import { desktopConfig, isDesktop, isWebClient, localFetch, localJson } from '@/platform/desktop';
import { selfDeviceId, useDevices, type DeviceFolder, type DevicePermission } from '@/store/devices';
import { positionSupported } from '@/lib/location/position';
import { ClankerHost } from '../../../modules/clanker-host';

/**
 * What lets paired devices reach this one: on a computer the desktop app's host (desktop/host), on
 * a phone a listener in the app (modules/clanker-host). Both check that a request comes from a
 * paired device and pass it on here, for the app to answer (see ./rpc). The pairs themselves are
 * kept in store/devices and handed down from there.
 */

/** A request from another device. `peerId` is null for one asking to pair. */
export type AppRequest = { id: string; method: string; peerId: string | null; body: unknown; /** Where it came from, where the listener says. */ address?: string | null };
export type AppAnswer = { status: number; body: unknown };

/** How a device introduces itself to another. */
export type Contact = {
  id: string;
  name: string;
  platform: string;
  os: string;
  urls: string[];
  port?: number;
  node?: string;
  /** What this version can do that older ones can't, such as "schedules" (see lib/schedules/runner). */
  features?: string[];
};

/** What this version can do, as `Contact.features` says it. */
export const FEATURES = ['schedules', 'workflows', 'agent'];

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
/** The port a phone's listener got, which is another when PORT was taken. */
let phonePort: number | undefined;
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
    port: host?.lanPort ?? phonePort,
    node: node ?? undefined,
    features: positionSupported() ? [...FEATURES, 'location'] : FEATURES,
  };
}

/**
 * Where a device that just called from `address` may be called back, going by the port it listens on.
 * Null for one that can't be: this device itself, or a kind of address that isn't saved.
 */
export function callbackUrl(address: string | null | undefined, device: { port?: number; urls?: string[]; platform?: string }) {
  const ip = address?.replace(/^::ffff:/, '');
  if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip) || /^(127|0|169\.254)\./.test(ip)) return null;
  const known = (device.urls ?? []).map((u) => /:(\d+)$/.exec(u)?.[1]).find(Boolean);
  // One that doesn't say has the usual port.
  return `http://${ip}:${device.port ?? known ?? (device.platform === 'android' ? PORT : 8790)}`;
}

// ---- From any network ------------------------------------------------------------------------

/** What other devices find this one by from any network, while that's on. */
let node: string | null = null;

type AnywhereView = { id: string | null; routes: Record<string, 'direct' | 'relay'>; error?: string | null };

/** Whether this device can be reached from any network at all: not on iPhones, nor in builds without it. */
export const canAnywhere = () => isDesktop() || !!ClankerHost?.canAnywhere?.();

/** Matches it to the setting. Devices learn what to find this one by the next time they talk (see ./reach). */
export async function applyAnywhere() {
  if (!canAnywhere()) return;
  const { anywhere } = useDevices.getState();
  if (isDesktop()) {
    const view = await localJson<AnywhereView>('/local/host/anywhere', { on: anywhere });
    node = view.id;
    if (view.error) throw new Error(view.error);
  } else node = await ClankerHost!.setAnywhere(anywhere);
}

/** How paired devices are connected that way right now, by device id. */
export async function anywhereRoutes(): Promise<AnywhereView['routes']> {
  if (!canAnywhere() || !useDevices.getState().anywhere) return {};
  return isDesktop() ? (await localJson<AnywhereView>('/local/host/anywhere', undefined, 'GET')).routes : ClankerHost!.routes();
}

/** An address on this device itself, that leads to another one. New each time the app starts. */
export const isTunnel = (url: string) => /^http:\/\/127\.0\.0\.1:/.test(url);

/** Where a paired device may be besides its saved addresses: seen on the local network, or reachable from any. */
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
export type HostPeer = { id: string; token: string; name: string; permission: DevicePermission; deviceId?: string | null; platform?: string | null; node?: string | null };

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
      node: d.node,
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
    phonePort = await ClankerHost.start({ deviceId: selfDeviceId(), name: selfName(), os: Platform.OS, port: PORT });
    await keepReachable();
  }
  // It leads to the listener, so it only starts now, and stops with it.
  await applyAnywhere().catch((e) => console.warn('Can’t be reached from other networks:', e));
}

export async function stopListening() {
  node = null;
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
