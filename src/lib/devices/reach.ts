import { AppState } from 'react-native';
import { create } from 'zustand';
import { mirror } from '@/lib/mirror';
import { isDesktop } from '@/platform/desktop';
import { useDevices, type PairedDevice } from '@/store/devices';
import { DeviceError, MAX_URLS, RemoteDevice } from './client';
import { applyAnywhere, callbackUrl, contact, keepReachable, letIn, listen, type Contact } from './host';
import { noHold } from './timers';

/**
 * Which paired devices can be reached right now. Each is asked every few seconds while this app
 * runs, and right away when it calls here. Everything that depends on the
 * other device being there (syncing, its models, its folder projects) goes by this.
 */
export type Reach = {
  online: boolean;
  /** Why it can't be used although it answered: it unpaired this one, or runs an older version. */
  problem?: string;
};

export const useReach = create<Record<string, Reach>>()(() => ({}));
mirror('reach', useReach);

const EVERY_MS = 15_000;
const RETRY_MS = 60_000;

export const isOnline = (id: string) => !!useReach.getState()[id]?.online;

const listeners = new Set<(device: PairedDevice) => void>();
/** Runs `fn` each time a device can be reached again. */
export const onReached = (fn: (device: PairedDevice) => void) => void listeners.add(fn);

const deviceOf = (id: string) => useDevices.getState().devices.find((d) => d.id === id);

function set(id: string, next: Reach) {
  const before = useReach.getState()[id];
  if (before?.online === next.online && before.problem === next.problem) return;
  useReach.setState({ [id]: next });
  const device = deviceOf(id);
  if (next.online && !before?.online && device) for (const fn of listeners) fn(device);
}

/** Takes in what a device said of itself: it may have a new name or new addresses. */
export function meet(id: string, them: Contact) {
  const device = deviceOf(id);
  if (!device) return;
  // Added to those it had before: one it doesn't have right now (a VPN that's off) may come back.
  const urls = [...new Set([...them.urls, ...device.urls])].slice(0, MAX_URLS);
  const features = Array.isArray(them.features) ? them.features.filter((f) => typeof f === 'string').slice(0, 32) : [];
  const next = { name: String(them.name).slice(0, 60) || device.name, platform: them.platform, os: them.os, urls, port: them.port ?? device.port, node: them.node ?? device.node, features };
  if (
    next.name !== device.name ||
    next.platform !== device.platform ||
    next.os !== device.os ||
    next.port !== device.port ||
    next.node !== device.node ||
    next.urls.join() !== device.urls.join() ||
    features.join() !== (device.features ?? []).join()
  ) {
    useDevices.getState().update(id, next);
    if (next.node !== device.node) void letIn().catch(() => {});
  }
}

/** Tells the devices that can be reached what's new here, as each is otherwise told only when it comes online. */
async function tellAll() {
  const me = await contact();
  for (const d of useDevices.getState().devices) {
    if (isOnline(d.id) && d.platform !== 'server') void new RemoteDevice(d).app<Contact>('hello', me).then((them) => meet(d.id, them), () => {});
  }
}

const anywhere = () => applyAnywhere().catch((e) => console.warn('Can’t be reached from other networks:', e));

/** When each address devices called from was last tried, so one that can't be called back isn't tried at every request. */
const tried = new Map<string, number>();

/**
 * Called when a device's own request arrives here, with the address it came from. That address
 * works at least one way, so it's tried, and kept if the device answers there: the device may not
 * know its own addresses. Being called doesn't make it reachable by itself; it's asked first.
 */
export function heardFrom(id: string, address?: string | null) {
  const device = deviceOf(id);
  if (!device) return;
  const url = callbackUrl(address, device);
  const fresh = !!url && !device.urls.includes(url) && Date.now() - (tried.get(`${id} ${url}`) ?? 0) > RETRY_MS;
  if (url && fresh) tried.set(`${id} ${url}`, Date.now());
  if (isOnline(id) && !fresh) return;
  void (async () => {
    if (fresh) await new RemoteDevice(device).tryAt(url).catch(() => {});
    const now = deviceOf(id);
    if (now && !isOnline(id)) await check(now);
  })();
}

const checking = new Map<string, Promise<boolean>>();

/** Asks one device whether it's there. */
export function check(device: PairedDevice): Promise<boolean> {
  const running = checking.get(device.id);
  if (running) return running;
  const run = (async () => {
    try {
      const client = new RemoteDevice(device);
      const was = isOnline(device.id);
      const info = await client.info();
      // On a computer, the host answers also while the app there is closed.
      if (!info.appOpen && device.platform !== 'server') {
        set(device.id, { online: false, problem: 'Clanker isn’t open there' });
        return false;
      }
      if (!was && info.appOpen) meet(device.id, await client.app<Contact>('hello', await contact()));
      set(device.id, { online: true });
      return true;
    } catch (e) {
      const answered = e instanceof DeviceError && !!e.status;
      set(device.id, { online: false, problem: answered ? (e.status === 401 ? 'No longer paired on that device. Pair again.' : e.message) : undefined });
      return false;
    } finally {
      checking.delete(device.id);
    }
  })();
  checking.set(device.id, run);
  return run;
}

export const checkAll = () => Promise.all(useDevices.getState().devices.map(check));

let timer: ReturnType<typeof setInterval> | undefined;

/** Keeps asking for as long as the app runs, and listening while there are devices to listen to. */
export function watchDevices() {
  if (timer) return;
  const awake = () => isDesktop() || AppState.currentState !== 'background' || useDevices.getState().stayReachable;
  timer = noHold(setInterval(() => awake() && void checkAll(), EVERY_MS));
  AppState.addEventListener('change', (state) => {
    // The desktop's regular checks continue even when the window is hidden.
    if (isDesktop() || state !== 'active') return;
    void keepReachable();
    void checkAll();
  });
  useDevices.subscribe((s, prev) => {
    if (s.anywhere !== prev.anywhere) void anywhere().then(tellAll);
    if (s.stayReachable !== prev.stayReachable || s.devices.length !== prev.devices.length) void keepReachable();
    const gone = prev.devices.filter((d) => !s.devices.some((x) => x.id === d.id));
    if (gone.length) useReach.setState(Object.fromEntries(Object.entries(useReach.getState()).filter(([id]) => !gone.some((d) => d.id === id))), true);
    for (const d of s.devices) if (prev.devices.find((x) => x.id === d.id)?.pairedAt !== d.pairedAt) void check(d);
  });
  void (async () => {
    // First, so what this one says of itself is whole when it says hello.
    if (useDevices.getState().devices.length) await listen().catch((e) => console.warn('Paired devices can’t reach this one:', e));
    await checkAll();
  })();
}
