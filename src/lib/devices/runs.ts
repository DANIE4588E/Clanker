import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mirror } from '@/lib/mirror';
import type { Endpoint } from '@/lib/providers';
import type { SubscriptionUsage } from '@/lib/subscriptions/usage';
import { pendingApprovals } from '@/lib/chatIndex';
import { jsonFileStorage } from '@/lib/storage';
import { useBackends } from '@/store/backends';
import { isWorking, useChats, type Conversation } from '@/store/chats';
import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { useSettings, type ModelRef } from '@/store/settings';
import { useUI } from '@/store/ui';
import { chatHost, projectHost } from './owner';
import { useReach } from './reach';

/**
 * Where a chat's replies are written: on this device, on the paired one it's set to
 * (`Conversation.runsOn`), or on the computer whose folder its project is in. What's done in a chat
 * that runs elsewhere is passed on to that device (./hosted does the passing).
 */
export type Run = {
  id: string;
  name: string;
  /** Missing when the chat is set to run on a device that isn't paired with this one. */
  device?: PairedDevice;
};

const runOn = (id: string | null | undefined): Run | undefined => {
  if (!id || id === selfDeviceId()) return undefined;
  const device = useDevices.getState().devices.find((d) => d.id === id);
  return { id, name: device?.name ?? 'another device', device };
};

/** The other device a chat runs on; undefined for one that runs here. */
export function runOf(c: Pick<Conversation, 'projectId' | 'runsOn' | 'backendId'> | undefined): Run | undefined {
  if (!c) return undefined;
  const host = chatHost(c);
  if (host) return { id: host.id, name: host.name, device: host };
  return (c.backendId ?? 'local') === 'local' ? runOn(c.runsOn) : undefined;
}

/** The devices chats can be set to run on: those with Clanker itself, that let this one use it. */
export const canRunOn = (d: PairedDevice) => d.permission === 'full' && d.platform !== 'server';

/** Has a chat's replies written on another device from now on (null: on the one it's used on), with a model that's there. */
export function setChatRun(id: string, deviceId: string | null) {
  const c = useChats.getState().conversations[id];
  if (!c) return;
  useChats.getState().setRunsOn(id, deviceId ?? undefined);
  const { endpoints, active } = useSettings.getState();
  const ref = { endpointId: c.endpointId, model: c.model };
  const there = deviceId ? useHostModels.getState().offers[deviceId]?.endpoints : endpoints;
  if (!there || offered(there, ref)) return;
  const next = deviceId ? newChatModel(deviceId) : active;
  if (next) useChats.getState().setModel(id, next.endpointId, next.model);
}

/** The other device a new chat would run on: its project's, or else the one picked. */
export function newChatRun(projectId: string | null | undefined, picked: string | null): Run | undefined {
  const host = projectId ? projectHost(useProjects.getState().projects[projectId]) : undefined;
  const run = runOn(host ?? picked);
  return run?.device ? run : undefined;
}

// ---- The models there ------------------------------------------------------------------------

interface HostModels {
  /** What each device offers, as last heard, without anything secret. */
  offers: Record<string, { endpoints: Endpoint[]; active: ModelRef | null }>;
  /** The model picked on this device for new chats there. */
  picked: Record<string, ModelRef>;
  /** What's left of each device's subscriptions, by endpoint, as last heard since the app started. */
  usage: Record<string, Record<string, SubscriptionUsage>>;
  usageLoading: Record<string, boolean>;
  pick: (deviceId: string, ref: ModelRef) => void;
}

export const useHostModels = create<HostModels>()(
  persist(
    (set) => ({
      offers: {},
      picked: {},
      usage: {},
      usageLoading: {},
      pick: (deviceId, ref) => set((s) => ({ picked: { ...s.picked, [deviceId]: ref } })),
    }),
    { name: 'host-models', storage: jsonFileStorage, partialize: ({ offers, picked }) => ({ offers, picked }) }
  )
);
mirror('host-models', useHostModels);

const offered = (endpoints: Endpoint[], ref: ModelRef | null | undefined): ref is ModelRef =>
  !!ref && endpoints.some((e) => e.id === ref.endpointId && e.models.includes(ref.model));

function modelOn({ offers, picked }: HostModels, deviceId: string): ModelRef | null {
  const offer = offers[deviceId];
  if (!offer) return null;
  if (offered(offer.endpoints, picked[deviceId])) return picked[deviceId];
  if (offered(offer.endpoints, offer.active)) return offer.active;
  const first = offer.endpoints.find((e) => e.models.length);
  return first ? { endpointId: first.id, model: first.models[0] } : null;
}

/** The model a new chat on a device starts with. */
export const newChatModel = (deviceId: string) => modelOn(useHostModels.getState(), deviceId);

export type RunView = {
  run?: Run;
  /** Whether the device it runs on can be reached; true for this one. */
  online: boolean;
  /** It belongs to that device (a folder project's), rather than being set to run there. */
  hosted: boolean;
  endpoints: Endpoint[];
  active: ModelRef | null;
  setActive: (ref: ModelRef) => void;
};

const NONE: Endpoint[] = [];

/** Where a chat (null: the one about to be started) runs, with the models to choose from there. */
export function useRun(conversationId: string | null): RunView {
  // Read for their changes; runOf looks them up itself.
  useDevices((s) => s.devices);
  useProjects((s) => s.projects);
  const projectId = useChats((s) => (conversationId ? s.conversations[conversationId]?.projectId : undefined));
  const runsOn = useChats((s) => (conversationId ? s.conversations[conversationId]?.runsOn : undefined));
  const backendId = useChats((s) => (conversationId ? s.conversations[conversationId]?.backendId : undefined));
  const endpointId = useChats((s) => (conversationId ? s.conversations[conversationId]?.endpointId : undefined));
  const model = useChats((s) => (conversationId ? s.conversations[conversationId]?.model : undefined));
  const picked = useBackends((s) => s.device);
  const newIn = useUI((s) => s.newChatProjectId);
  const own = useSettings((s) => s.endpoints);
  const active = useSettings((s) => s.active);
  const setActive = useSettings((s) => s.setActive);
  const run = conversationId ? runOf({ projectId, runsOn, backendId }) : newChatRun(newIn, picked);
  const online = useReach((s) => !run || !!s[run.id]?.online);
  const hosts = useHostModels();
  if (!run) return { online: true, hosted: false, endpoints: own, active, setActive };
  return {
    run,
    online,
    hosted: !!projectHost(useProjects.getState().projects[(conversationId ? projectId : newIn) ?? '']),
    endpoints: hosts.offers[run.id]?.endpoints ?? NONE,
    active: conversationId ? (endpointId && model ? { endpointId, model } : null) : modelOn(hosts, run.id),
    setActive: (ref) =>
      conversationId ? useChats.getState().setModel(conversationId, ref.endpointId, ref.model) : hosts.pick(run.id, ref),
  };
}

// ---- Passing things on ------------------------------------------------------------------------

/** What to do when the device can't be reached: fail, say so, or leave it. */
type Offline = 'throw' | 'tell' | 'ignore';
type Action = (...args: never[]) => unknown;
type Pass = (run: Run, conversationId: string, name: string, args: unknown[], offline: Offline) => void;

let pass: Pass = () => {};
let runsHere: (conversationId: string) => boolean = () => false;

/** Set by ./hosted, which talks to the devices, and by lib/chat, which knows what's running here. */
export const setPassing = (fn: Pass) => void (pass = fn);
export const setRunsHere = (fn: typeof runsHere) => void (runsHere = fn);

/** What another device may have done in a chat that runs here, by name. */
export const chatActions = new Map<string, Action>();

/**
 * `fn`, done on the device the chat runs on when that's another. `fn` takes the chat's id first.
 * What it returns there doesn't come back; `shown` stands in for it, and may change what shows here
 * until that device's version arrives. `shown` returning false keeps it here.
 */
export function whereItRuns<F extends (id: string, ...args: never[]) => unknown>(
  name: string,
  fn: F,
  offline: Offline = 'throw',
  shown?: (...args: Parameters<F>) => { result: ReturnType<F> } | false
): F {
  chatActions.set(name, fn as unknown as Action);
  const here = fn as unknown as (...args: Parameters<F>) => ReturnType<F>;
  return ((...args: Parameters<F>) => {
    const id = args[0] as string;
    const run = runOf(useChats.getState().conversations[id]);
    if (!run || runsHere(id)) return here(...args);
    const stand = shown?.(...args);
    if (stand === false) return here(...args);
    pass(run, id, name, args.slice(1), offline);
    return stand?.result;
  }) as F;
}

/** Likewise, for answering a tool call: the chat is the one whose reply waits on it. */
export function whereCallRuns<F extends (callId: string, ...args: never[]) => unknown>(name: string, fn: F): F {
  const here = fn as unknown as (...args: Parameters<F>) => unknown;
  chatActions.set(name, ((_id: string, ...args: Parameters<F>) => here(...args)) as unknown as Action);
  return ((...args: Parameters<F>) => {
    const chat = chatOfCall(args[0] as string);
    const run = chat && runOf(chat);
    if (!run || runsHere(chat.id)) return here(...args);
    pass(run, chat.id, name, args, 'tell');
    return undefined;
  }) as F;
}

/** The chat whose last reply has the call. Only ones being written are looked through. */
function chatOfCall(callId: string): Conversation | undefined {
  return Object.values(useChats.getState().conversations).find((c) => {
    // isWorking first: it knows without reading a chat that isn't loaded.
    if ((!c.runsOn && !c.projectId) || !isWorking(c)) return false;
    const last = c.messages[c.messages.length - 1];
    if (last?.status !== 'streaming') return false;
    return last.content.some((p) => p.type === 'tool' && p.id === callId) || pendingApprovals(c.messages).some((a) => a.part.approval?.id === callId);
  });
}
