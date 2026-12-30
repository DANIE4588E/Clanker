import { AppState } from 'react-native';
import { setCompaction, useCompaction, type Compaction } from '@/lib/compact';
import { notifyReplyFinished } from '@/lib/notifications';
import { diff, patched, type Step } from '@/lib/patch';
import { deleteProject } from '@/lib/projects';
import type { AttachmentPart, Endpoint } from '@/lib/providers';
import { isSubscriptionType } from '@/lib/providers/types';
import { stillUploading, trackQueue, uploaded, uploadFailed, uploadOf } from '@/lib/uploads';
import { sha256Hex } from '@/lib/remote/signing';
import { loadStub, uid } from '@/lib/storage';
import { primaryDisplayAccount } from '@/lib/subscriptions/router';
import type { SubscriptionUsage } from '@/lib/subscriptions/usage';
import { currentView, underView } from '@/lib/view';
import { isDesktop } from '@/platform/desktop';
import { engineAsync, engineSync } from '@/platform/link';
import { askEverywhere } from '@/store/asks';
import { useBoards } from '@/store/boards';
import { isWorking, messageCount, messageText, useChats, type Conversation, type QueuedMessage } from '@/store/chats';
import { selfDeviceId, useDevices, type PairedDevice } from '@/store/devices';
import { useProjects, type Project } from '@/store/projects';
import { resolveEffort, useSettings, type ModelRef } from '@/store/settings';
import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import { DeviceError, RemoteDevice } from './client';
import type { Call } from './files';
import { noteWriter } from './location';
import { canonical, mergeChats } from './merge';
import { chatHost, projectHost, staysHere } from './owner';
import { CHAT_ACTIONS, PROJECT_ACTIONS, setTelling } from './passing';
import { isOnline, onReached } from './reach';
import { replyFileHandlers } from './replyFiles';
import { chatActions, runOf, setPassing, useHostModels, type Run } from './runs';
import { doneSending, outgoingOf, setSending, startsTurn } from './sending';
import { exportChat, putChat, resolveEndpoint } from './sources';
import { missingFiles, pullAttachments, pushAttachments, syncWith } from './sync';
import { listWorkflowRuns } from './workflowHistory';
import { workflowHandlers } from './workflowRuns';
import { workspaceHandlers } from './workspaceFiles';
import { noHold } from './timers';

/**
 * Chats that run on another paired device. Two kinds:
 * - A chat set to run there, which syncs like any other. Before something is done in it, it's
 *   brought up to date there; then Clanker on that device writes the reply, with its own keys, files
 *   and tools, and this one shows it as it comes.
 * - A chat in a project whose folder is on that computer. It lives there only: this device lists it
 *   while the computer can be reached, and keeps the state it last saw to read when it can't.
 *
 * The first half of this file is the device asking, the second the one answering.
 */

const chatOf = (id: string): Conversation | undefined => useChats.getState().conversations[id];
const deviceOf = (id: string) => useDevices.getState().devices.find((d) => d.id === id);
const callTo = (device: PairedDevice): Call => {
  const client = new RemoteDevice(device);
  return (method, body) => client.app(method, body);
};
/** Waits `ms`. `stop` ends the wait early: a timer that lost a race would else go on holding the process open for all of `ms`. */
function sleep(ms: number): Promise<void> & { stop: () => void } {
  let timer: ReturnType<typeof setTimeout>;
  return Object.assign(new Promise<void>((r) => void (timer = setTimeout(r, ms))), { stop: () => clearTimeout(timer) });
}
const printOf = (value: unknown) => sha256Hex(canonical(value));
/** JSON has no undefined, which clears a setting; it comes over as null. */
const given = (args: unknown[]) => args.map((a) => a ?? undefined);
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Changes that come from the other device aren't told back to it. */
let applying = false;
function quietly(fn: () => void) {
  const before = applying;
  applying = true;
  try {
    fn();
  } finally {
    applying = before;
  }
}

// ---- Following a chat there --------------------------------------------------------------------

/** What the device answering shows of a chat: everything but what only it can use. */
type Shown = { chat: Omit<Conversation, 'observed'>; working: boolean; compaction?: Compaction };
type Update = { n: number; full?: Shown; steps?: Step[]; gone?: true };

type Follow = {
  device: PairedDevice;
  /** Until when somebody's looking, and it goes on though nothing is being written. */
  until: number;
  /** Something was just done there, or a reply is being written. */
  live: boolean;
};
const follows = new Map<string, Follow>();

const LOOK_MS = 40_000;
/** How long to go on trying when the device can't be reached: a phone drops off Wi-Fi for a moment. */
const LOST_MS = 60_000;

/**
 * Chats whose reply was still being written there when this device lost sight of it: its connection
 * went, or Clanker was closed here. They're followed again once the device is reached.
 */
const lostSight = new Set<string>();
export const pickUpThere = (id: string) => void lostSight.add(id);

/** Messages the other device took, until its version of the chat shows them. */
const taken = new Set<string>();

/**
 * Finds waiting messages the other device did get, though its answer never came (Clanker was closed
 * here just after sending, say): its version of the chat has them, sent or queued, since then.
 */
function takeArrived(local: Conversation | undefined, chat: Shown['chat']) {
  const unsent = (local?.queue ?? []).filter((m) => m.unsent && !taken.has(m.id));
  if (!local || !unsent.length) return;
  const known = new Set([...local.messages, ...(local.queue ?? [])].map((m) => m.id));
  const arrived = [
    ...chat.messages.filter((m) => m.role === 'user' && !m.auto && !known.has(m.id)).map((m) => ({ text: messageText(m), at: m.createdAt })),
    ...(chat.queue ?? []).filter((m) => !known.has(m.id)).map((m) => ({ text: m.text, at: Infinity })),
  ];
  const outgoing = outgoingOf(local);
  for (const m of unsent) {
    // Its id says when it was written. The clocks may differ some; the one on its way has only just been sent.
    const since = m === outgoing ? 0 : Number(m.id.split('-')[1]) - CLOCKS_MS;
    const at = arrived.findIndex((x) => x.text === m.text && x.at >= since);
    if (at < 0) continue;
    arrived.splice(at, 1);
    taken.add(m.id);
  }
}
const CLOCKS_MS = 5 * 60_000;

function show(id: string, { chat, compaction }: Shown, hosted: boolean) {
  const local = chatOf(id);
  const { queue, unread: _, ...rest } = chat;
  // Its version can have the message before it's said to have taken it; shown twice otherwise.
  takeArrived(local, chat);
  const waiting = [...(queue ?? []), ...(local?.queue ?? []).filter((m) => m.unsent && !taken.has(m.id))];
  for (const m of local?.queue ?? []) taken.delete(m.id);
  quietly(() =>
    useChats.getState().insert({
      ...(rest as Conversation),
      ...(hosted ? { snapshot: Date.now() } : { endpointId: resolveEndpoint(rest.endpointId) }),
      ...(local?.observed ? { observed: local.observed } : {}),
      ...(local?.unread ? { unread: true as const } : {}),
      ...(waiting.length ? { queue: waiting } : {}),
    })
  );
  if (JSON.stringify(useCompaction.getState()[id]) !== JSON.stringify(compaction)) setCompaction(id, compaction);
}

/** Shows a chat as it is on the other device, and keeps it so while a reply is written there or somebody looks. */
async function follow(id: string, device: PairedDevice, live: boolean) {
  const now = follows.get(id);
  if (now?.device.id === device.id) {
    now.until = Date.now() + LOOK_MS;
    now.live ||= live;
    return;
  }
  const c = chatOf(id);
  // One shown as being written goes on from there, also after the app started again.
  const f: Follow = { device, until: Date.now() + LOOK_MS, live: live || (!!c && isWorking(c)) };
  follows.set(id, f);
  const call = callTo(device);
  let after: number | undefined;
  let state: Shown | undefined;
  let lostAt = 0;
  try {
    for (;;) {
      let update: Update;
      try {
        update = await call<Update>('turn.watch', { id, after });
        lostAt = 0;
      } catch (e) {
        lostAt ||= Date.now();
        if (Date.now() - lostAt > LOST_MS || (e instanceof DeviceError && !!e.status)) {
          if (f.live) loseTouch(id, device);
          return;
        }
        after = undefined;
        await sleep(1500);
        continue;
      }
      const chat = chatOf(id);
      if (follows.get(id) !== f || !chat) return;
      const hosted = chatHost(chat)?.id === device.id;
      if (update.gone) {
        if (hosted && chat.snapshot !== undefined) quietly(() => useChats.getState().remove(id));
        return;
      }
      state = update.full ?? patched(state!, update.steps ?? []);
      after = update.n;
      // A chat that syncs is only taken over while something goes on in it; the rest is for the sync.
      if (hosted || state.working || f.live) {
        if (update.full || update.steps?.length) show(id, state, hosted);
        if (update.full || !state.working) void pullAttachments(call, chatOf(id)!).catch(() => {});
      }
      if (state.working) f.live = true;
      else {
        if (f.live) finished(id);
        f.live = false;
        if (!hosted || Date.now() > f.until) return;
      }
    }
  } finally {
    if (follows.get(id) === f) follows.delete(id);
  }
}

function finished(id: string) {
  // The always-on agent's background runs end unseen; what it has to say comes in its own chat.
  if (chatOf(id)?.agent?.role === 'run') return;
  const messages = chatOf(id)?.messages ?? [];
  const last = messages[messages.length - 1];
  if (last?.role !== 'assistant') return;
  if (last.status === 'done' && !last.interrupted) quietly(() => useChats.getState().markReplyUnread(id));
  if (last.interrupted !== 'Stopped by user') void notifyReplyFinished(id, last.id);
}

/** The reply goes on over there; here, the message shown as being written stops waiting for it. */
function loseTouch(id: string, device: PairedDevice) {
  const messages = chatOf(id)?.messages ?? [];
  const last = messages[messages.length - 1];
  if (last?.status !== 'streaming') return;
  lostSight.add(id);
  useChats.getState().updateMessage(id, last.id, {
    status: 'error',
    error: `Lost touch with ${device.name}. The reply may still be going there; it shows here once both are connected again.`,
  });
}

/**
 * Called while a chat is on screen, every so often: one that runs elsewhere is kept as it is there,
 * so a reply started from any device shows on all of them.
 */
export const lookAtChat = engineSync('lookAtChat', (id: string) => {
  const device = runOf(chatOf(id))?.device;
  if (device && isOnline(device.id)) void follow(id, device, false);
});
export const LOOK_AGAIN_MS = LOOK_MS / 2;

// ---- Doing something there ---------------------------------------------------------------------

/** Makes sure the other device has the chat as it is here, with its project and files. */
async function bring(id: string, device: PairedDevice, call: Call) {
  const c = chatOf(id);
  if (!c) return;
  const hosted = chatHost(c)?.id === device.id;
  if (hosted && c.snapshot !== undefined) return;
  if (!hosted && !staysHere(c)) {
    const place = c.projectId ? [`p:${c.projectId}`, `w:project:${c.projectId}`] : [`w:chat:${id}`];
    // The files it works on, if they come through soon; the rest of the sync brings them anyway.
    const soon = sleep(15_000);
    await Promise.race([syncWith(device.id, place).catch(() => {}), soon]);
    soon.stop();
  }
  const latest = chatOf(id);
  if (!latest) return;
  const chat = exportChat(latest);
  const { same } = await call<{ same: boolean }>('turn.open', { id, print: printOf(chat) });
  if (same) return;
  const { missing } = await call<{ missing: string[] }>('turn.open', { id, chat });
  await pushAttachments(call, missing);
}

export async function prepareWorkflowChat(id: string, device: PairedDevice) {
  if (runOf(chatOf(id))?.id !== device.id) throw Error('The chat’s device changed. Reopen Workflows.');
  await bring(id, device, callTo(device));
}

export async function showWorkflowChat(id: string, device: PairedDevice) {
  if (!chatOf(id)) await refreshProjects(device);
  if (chatOf(id)) void follow(id, device, false);
}

export const startHostTask = engineAsync('host.task', async (deviceId: string, key: string, taskId: string, updatedAt: number) => {
  const device = deviceOf(deviceId);
  if (!device || device.permission !== 'full') throw Error('Starting tasks requires full device access.');
  const id = await callTo(device)<string>('board.start', { key, taskId, updatedAt });
  void showWorkflowChat(id, device).catch(() => {});
});

// Branch where the source files live. Repeated deliveries must not create extra branches.
const branches = new Map<string, string>();
export const branchChat = engineAsync('branchChat', async (id: string, messageId: string) => {
  const chat = chatOf(id);
  const run = runOf(chat);
  if (!run) return (await import('@/lib/chat')).branchToNewChat(id, messageId);
  if (!run.device || run.device.permission !== 'full') throw Error('Branching needs full device access.');
  const call = callTo(run.device);
  await bring(id, run.device, call);
  const state = await call<Shown>('turn.branch', { id, messageId, requestId: uid() });
  show(state.chat.id, state, !!chatHost(chat));
  void pullAttachments(call, chatOf(state.chat.id)!).catch(() => {});
  return state.chat.id;
});

const filesIn = (args: unknown[]) => args.flatMap((a) => (Array.isArray(a) ? (a as AttachmentPart[]).flatMap((p) => (p?.file ? [p.file] : [])) : []));

async function doThere(run: Run, id: string, name: string, args: unknown[]) {
  const device = run.device!;
  const call = callTo(device);
  const c = chatOf(id);
  if (!c) return;
  const active = { endpointId: c.endpointId, model: c.model };
  const endpoints = useHostModels.getState().offers[device.id]?.endpoints ?? [];
  const effort = resolveEffort({ endpoints, efforts: useSettings.getState().efforts }, active)?.level;
  await bring(id, device, call);
  await pushAttachments(call, filesIn(args));
  await call('turn.do', { id, name, args, active, effort });
  void follow(id, device, true);
}

const unreachable = (run: Run) =>
  run.device
    ? `${run.name} can’t be reached right now. This chat runs there.`
    : 'This chat runs on a device that isn’t paired with this one.';

export function needReachable(run: Run) {
  if (!run.device || !isOnline(run.id)) throw new Error(unreachable(run));
}

setPassing((run, id, name, args, offline) => {
  if (!run.device || !isOnline(run.id)) {
    if (offline === 'throw') throw new Error(unreachable(run));
    if (offline === 'tell') void askEverywhere({ title: `Can’t reach ${run.name}`, message: unreachable(run) });
    return;
  }
  doThere(run, id, name, args).catch((e) => {
    if (offline !== 'ignore') void askEverywhere({ title: `Couldn’t do that on ${run.name}`, message: reason(e) });
  });
});

/**
 * Sends a message in a chat that runs elsewhere. It shows as sent straight away, or as queued while
 * a reply runs (see ./sending). When it doesn't get there it waits as queued, to send again. It goes
 * once its attachments have finished uploading; sent again, it goes without one that couldn't be.
 */
export function sendThere(id: string, run: Run, text: string, attachments: AttachmentPart[], again?: string) {
  needReachable(run);
  const queued: QueuedMessage = { id: again ?? `unsent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, attachments, unsent: true };
  const queueOf = () => chatOf(id)?.queue ?? [];
  const c = chatOf(id);
  const direct = !!c && startsTurn(c, text, attachments);
  if (direct) setSending(id, queued.id);
  if (!again) useChats.getState().setQueue(id, [...queueOf(), queued]);
  const deliver = (parts: AttachmentPart[]) => doThere(run, id, 'submitMessage', [text, parts]);
  const uploading = attachments.length > 0 && stillUploading(attachments);
  if (uploading) trackQueue(id, attachments);
  const delivery = uploading
    ? uploaded(attachments).then(() => {
        // The files took their place in the queued message; one deleted from there isn't sent.
        const parts = queueOf().find((m) => m.id === queued.id)?.attachments;
        if (!parts || parts.some(uploadOf)) throw new Error('An attachment could not be uploaded.');
        return deliver(parts);
      })
    : deliver(attachments.filter((p) => !uploadFailed(p)));
  delivery.then(
    () => {
      // Its place is taken by the message itself when that arrives.
      taken.add(queued.id);
      noHold(
        setTimeout(() => {
          if (taken.delete(queued.id)) useChats.getState().setQueue(id, queueOf().filter((m) => m.id !== queued.id));
          doneSending(id, queued.id);
          // One shown in the chat stays there for as long as its arrival is waited for.
        }, direct ? LOST_MS : 5000)
      );
    },
    (e) => {
      doneSending(id, queued.id);
      // It got there after all, and only the answer was lost.
      if (!queueOf().some((m) => m.id === queued.id)) return;
      void askEverywhere({ title: `Couldn’t send to ${run.name}`, message: `${reason(e)}\n\nThe message waits above the box, to send again.` });
    }
  );
}

// Renaming, pinning and the like in a chat or project that lives on another device.
setTelling((kind, id, action, args) => {
  if (applying) return;
  const device = kind === 'chat' ? (chatHost(chatOf(id)) ?? follows.get(id)?.device) : deviceOf(projectHost(useProjects.getState().projects[id]) ?? '');
  if (!device || !isOnline(device.id)) return;
  void callTo(device)(`${kind}.do`, { id, action, args }).catch((e) => console.warn(`${device.name} didn't take the change:`, e));
});

// ---- What each device has ----------------------------------------------------------------------

/** A chat as it's listed, without its messages. */
type Listed = Pick<Conversation, 'id' | 'memory' | 'title' | 'titled' | 'createdAt' | 'updatedAt' | 'endpointId' | 'model' | 'projectId' | 'pinnedAt' | 'archivedAt' | 'backendId'>;
type List = { print: string; projects?: Project[]; chats?: Listed[] };

const prints = new Map<string, string>();

/** Takes over which folder projects a device has, and their chats. */
async function refreshProjects(device: PairedDevice) {
  const call = callTo(device);
  const list = await call<List>('projects.list', { print: prints.get(device.id) });
  if (!list.projects || !list.chats) return;
  const { projects, chats } = list;
  const adopted: string[] = [];
  quietly(() => {
    const own = useProjects.getState().projects;
    const next = { ...own };
    for (const p of projects) {
      const host = projectHost(own[p.id]);
      // A project two computers each keep in a folder of their own: the first one found stands.
      if (host && host !== device.id) continue;
      if (canonical(own[p.id]) !== canonical(p)) next[p.id] = p;
    }
    if (Object.keys(next).some((id) => next[id] !== own[id])) useProjects.setState({ projects: next });
    const listed = new Map(chats.map((c) => [c.id, c]));
    for (const c of Object.values(useChats.getState().conversations)) {
      if (c.snapshot !== undefined && chatHost(c)?.id === device.id && !listed.has(c.id)) useChats.getState().remove(c.id);
    }
    for (const p of Object.values(useProjects.getState().projects)) {
      if (projectHost(p) !== device.id || projects.some((x) => x.id === p.id)) continue;
      const left = Object.values(useChats.getState().conversations).filter((c) => c.projectId === p.id);
      // What was written here and never got there isn't deleted with it.
      for (const c of left) useChats.getState().moveTo(c.id, undefined);
      deleteProject(p.id);
    }
    for (const c of chats) {
      const local = chatOf(c.id);
      if (chatHost(c)?.id !== device.id || follows.has(c.id)) continue;
      if (!local) useChats.getState().insert({ ...c, messages: [], snapshot: 0 });
      else if (local.snapshot === undefined && !messageCount(local)) {
        // Started from here, and Clanker was closed before it showed what came of it there.
        useChats.getState().insert({ ...local, ...c, snapshot: 0 });
        adopted.push(c.id);
      } else if (local.snapshot !== undefined && (Object.keys(c) as (keyof Listed)[]).some((k) => local[k] !== c[k])) {
        useChats.getState().insert({ ...local, pinnedAt: undefined, archivedAt: undefined, ...c });
      }
    }
  });
  prints.set(device.id, list.print);
  for (const id of adopted) void follow(id, device, true);
  // Chats from here that the computer doesn't have yet: from before the project was its own.
  for (const c of Object.values(useChats.getState().conversations)) {
    if (c.snapshot !== undefined || !messageCount(c) || isWorking(c) || chatHost(c)?.id !== device.id) continue;
    await bring(c.id, device, call);
    void follow(c.id, device, false);
  }
}

/** Asks a device which models it offers. */
export const refreshHostModels = engineAsync('refreshHostModels', async (deviceId: string): Promise<void> => {
  const device = deviceOf(deviceId);
  if (!device || device.permission !== 'full') return;
  const offer = await callTo(device)<{ endpoints: Endpoint[]; active: ModelRef | null }>('models.list', {});
  if (canonical(useHostModels.getState().offers[deviceId]) !== canonical(offer)) {
    useHostModels.setState((s) => ({ offers: { ...s.offers, [deviceId]: offer } }));
  }
});

/** Asks a device what's left of its subscriptions. One that doesn't know how to say (an older version) shows none. */
export const refreshHostUsage = engineAsync('refreshHostUsage', async (deviceId: string, force = false): Promise<void> => {
  const device = deviceOf(deviceId);
  if (!device || device.permission !== 'full' || useHostModels.getState().usageLoading[deviceId]) return;
  const loading = (on: boolean) => useHostModels.setState((s) => ({ usageLoading: { ...s.usageLoading, [deviceId]: on } }));
  loading(true);
  try {
    const { usage } = await callTo(device)<{ usage: Record<string, SubscriptionUsage> }>('usage.list', { force });
    // It may have been unpaired meanwhile.
    if (deviceOf(deviceId)) useHostModels.setState((s) => ({ usage: { ...s.usage, [deviceId]: usage } }));
  } finally {
    loading(false);
  }
});

const EVERY_MS = 15_000;
let started = false;

/** Keeps up with what paired devices have to offer. */
export function startHosted() {
  if (started) return;
  started = true;
  const refresh = (device: PairedDevice) => {
    if (device.permission === 'full' && device.platform !== 'server') void refreshProjects(device).catch(() => {});
  };
  const reached = (device: PairedDevice) => {
    prints.delete(device.id);
    refresh(device);
    void refreshHostModels(device.id).catch(() => {});
    for (const c of Object.values(useChats.getState().conversations)) {
      if ((c.runsOn || c.projectId) && (lostSight.has(c.id) || isWorking(c)) && runOf(c)?.id === device.id) {
        lostSight.delete(c.id);
        void follow(c.id, device, true);
      }
    }
  };
  onReached(reached);
  // One may have called already while the app was starting.
  for (const d of useDevices.getState().devices) if (isOnline(d.id)) reached(d);
  noHold(
    setInterval(() => {
      if (!isDesktop() && AppState.currentState === 'background') return;
      for (const d of useDevices.getState().devices) if (isOnline(d.id)) refresh(d);
    }, EVERY_MS)
  );
  useDevices.subscribe((s, prev) => {
    for (const d of prev.devices) if (!s.devices.some((x) => x.id === d.id)) keepWhatWasSeen(d.id);
  });
}

/** After unpairing: what was opened here of that device's projects stays, as chats of this one's own. */
function keepWhatWasSeen(deviceId: string) {
  prints.delete(deviceId);
  const { projects } = useProjects.getState();
  const theirs = Object.values(projects).filter((p) => p.folders?.[deviceId] && !p.folders[selfDeviceId()]);
  quietly(() => {
    for (const p of theirs) {
      const chats = Object.values(useChats.getState().conversations).filter((c) => c.projectId === p.id);
      for (const c of chats) {
        if (c.snapshot === 0) useChats.getState().remove(c.id);
        else useChats.getState().insert({ ...c, snapshot: undefined });
      }
      if (chats.some((c) => c.snapshot !== 0)) useProjects.getState().setFolder(p.id, deviceId, null);
      else deleteProject(p.id);
    }
  });
  const others = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== deviceId));
  useHostModels.setState((s) => ({ offers: others(s.offers), usage: others(s.usage) }));
}

// ---- Answering ---------------------------------------------------------------------------------

/** What each device was last sent of a chat it follows. */
const watched = new Map<string, { n: number; state: Shown }>();
let updates = 0;
/** How long a request for changes waits for one. */
const WATCH_MS = 20_000;
/** Between updates while a reply streams. */
const PACE_MS = 80;

function shown(id: string, before?: Shown): Shown | null {
  const c = chatOf(id);
  if (!c) return null;
  loadStub(c);
  const { observed: _, ...chat } = c;
  const compaction = useCompaction.getState()[id];
  const working = isWorking(c) || compaction?.status === 'running';
  // The same object for the same chat, so comparing the two versions is quick.
  return before && before.working === working && before.compaction === compaction && !diff(before.chat, chat).length
    ? before
    : { chat, working, ...(compaction ? { compaction } : {}) };
}

/** Waits until a chat changes, or long enough. */
function change(id: string, since: Conversation | undefined) {
  return new Promise<void>((resolve) => {
    const done = () => {
      offChats();
      offCompaction();
      clearTimeout(timer);
      resolve();
    };
    const compaction = useCompaction.getState()[id];
    const offChats = useChats.subscribe((s) => s.conversations[id] !== since && done());
    const offCompaction = useCompaction.subscribe((s) => s[id] !== compaction && done());
    const timer = noHold(setTimeout(done, WATCH_MS));
  });
}

/** An endpoint as another device may see it: what to call it and what it offers, not how to use it. */
const offer = ({ id, name, type, baseUrl, models, efforts, contexts, budgets, modelOptions }: Endpoint) => ({
  id, name, type, baseUrl, models, efforts, contexts, budgets, modelOptions, headers: {},
});

/** How long another device waits for fresh usage before it gets what's known. */
const USAGE_MS = 10_000;

type From = { id: string };
const mine = (p: Project | undefined) => !!p && projectHost(p) === selfDeviceId();

export const hostedHandlers = {
  ...replyFileHandlers,
  ...workspaceHandlers,
  ...workflowHandlers,
  'board.start': async ({ key, taskId, updatedAt }: { key: string; taskId: string; updatedAt: number }) => {
    const { startTask } = await import('@/lib/chat');
    if (!key.startsWith('project:') || !mine(useProjects.getState().projects[key.slice(8)])) throw Error('Project not hosted here.');
    const task = useBoards.getState().boards[key]?.tasks[taskId];
    if (!task || task.updatedAt !== updatedAt || task.column === 'progress') throw Error('Task changed or unavailable. Sync the board before starting.');
    return underView({ ...currentView(), active: useSettings.getState().active, backend: 'local', device: null }, () => startTask(key, taskId));
  },
  'workflow.history': listWorkflowRuns,

  'models.list': () => {
    const { endpoints, active } = useSettings.getState();
    return { endpoints: endpoints.filter((e) => e.models.length).map(offer), active };
  },

  /** What's left of each subscription here, for the account a reply would use: not whose it is, or what went wrong. */
  'usage.list': async ({ force }: { force?: boolean }): Promise<{ usage: Record<string, SubscriptionUsage> }> => {
    const subs = () => useSettings.getState().endpoints.filter((e) => e.models.length && isSubscriptionType(e.type));
    const soon = sleep(USAGE_MS);
    await Promise.race([Promise.all(subs().map((e) => useSubscriptionUsage.getState().refresh(e, { force }))), soon]);
    soon.stop();
    const { byAccount } = useSubscriptionUsage.getState();
    return {
      usage: Object.fromEntries(
        subs().map((e) => {
          const { account, usage } = primaryDisplayAccount(e, byAccount);
          const plan = usage?.plan ?? account.plan ?? e.subscriptionPlan;
          return [
            e.id,
            {
              ...(plan ? { plan } : {}),
              windows: usage?.windows ?? [],
              fetchedAt: usage?.fetchedAt ?? 0,
              ...(!usage || usage.error ? { error: 'Usage unavailable' } : {}),
            },
          ];
        })
      ),
    };
  },

  'projects.list': ({ print }: { print?: string }): List => {
    const self = selfDeviceId();
    const projects = Object.values(useProjects.getState().projects)
      .filter(mine)
      .map((p) => ({ ...p, folders: { [self]: p.folders![self] } }));
    const ids = new Set(projects.map((p) => p.id));
    const chats = Object.values(useChats.getState().conversations)
      .filter((c) => c.projectId && ids.has(c.projectId) && messageCount(c) > 0)
      .map(
        ({ id, memory, title, titled, createdAt, updatedAt, endpointId, model, projectId, pinnedAt, archivedAt, backendId }): Listed =>
          JSON.parse(JSON.stringify({ id, memory, title, titled, createdAt, updatedAt, endpointId, model, projectId, pinnedAt, archivedAt, backendId }))
      );
    const now = printOf({ projects, chats });
    return now === print ? { print: now } : { print: now, projects, chats };
  },

  'turn.branch': async ({ id, messageId, requestId }: { id: string; messageId: string; requestId: string }, from: From) => {
    const { branchToNewChat } = await import('@/lib/chat');
    const source = chatOf(id);
    if (!source || runOf(source) || isWorking(source)) throw Error('Chat not available to branch here.');
    loadStub(source);
    const key = JSON.stringify([from.id, id, messageId, requestId]);
    const branch = branches.get(key) ?? branchToNewChat(id, messageId);
    branches.set(key, branch);
    if (branches.size > 256) branches.delete(branches.keys().next().value!);
    const state = shown(branch);
    if (!state) throw Error('Branch no longer available.');
    return state;
  },

  /** Says whether a chat is the same here, or with `chat`, takes in what the other device has of it. */
  'turn.open': ({ id, print, chat }: { id: string; print?: string; chat?: Conversation }) => {
    const own = chatOf(id);
    // While a reply is written here, the other device's copy is only an older look at it.
    if (own && isWorking(own)) return { same: true, missing: [] };
    if (!chat) return { same: !!own && printOf(exportChat(own)) === print, missing: [] };
    putChat(own ? mergeChats(exportChat(own), chat, own.updatedAt > chat.updatedAt ? 'a' : 'b') : chat);
    return { same: true, missing: missingFiles(chat) };
  },

  'turn.do': ({ id, name, args, active, effort }: { id: string; name: string; args: unknown[]; active: ModelRef; effort?: string }, from: From) => {
    const action = chatActions.get(name) as ((...args: unknown[]) => unknown) | undefined;
    if (!action) throw new Error('Clanker doesn’t know how to do that there. Update it on both devices.');
    if (!chatOf(id)) throw new Error('That chat isn’t on this device anymore.');
    const settings = useSettings.getState();
    if (effort && resolveEffort(settings, active)?.level !== effort) settings.setEffort(active, effort);
    if (name === 'submitMessage') noteWriter(id, from.id);
    const result = underView({ ...currentView(), active, activeOrchestratorId: undefined, backend: 'local', device: null }, () => action(id, ...given(args)));
    // It shows what came of it through the chat.
    if (result instanceof Promise) result.catch(() => {});
    return {};
  },

  'turn.watch': async ({ id, after }: { id: string; after?: number }, from: From): Promise<Update> => {
    const key = `${from.id} ${id}`;
    const last = watched.get(key);
    const known = last && last.n === after ? last : undefined;
    let state = shown(id, known?.state);
    if (known && state === known.state) {
      await change(id, chatOf(id));
      // A few words at a time, rather than each on its own.
      await sleep(PACE_MS);
      state = shown(id, known.state);
    }
    if (!state) {
      watched.delete(key);
      return { n: 0, gone: true };
    }
    const n = ++updates;
    watched.set(key, { n, state });
    return known ? { n, steps: diff(known.state, state) } : { n, full: state };
  },

  'chat.do': ({ id, action, args }: { id: string; action: string; args: unknown[] }) => {
    if (!(CHAT_ACTIONS as readonly string[]).includes(action) || !chatOf(id)) return {};
    if (action === 'remove') (chatActions.get('stopStreaming') as ((id: string) => void) | undefined)?.(id);
    (useChats.getState() as unknown as Record<string, (...a: unknown[]) => void>)[action](id, ...given(args));
    return {};
  },

  'project.do': ({ id, action, args }: { id: string; action: string; args: unknown[] }) => {
    if (!(PROJECT_ACTIONS as readonly string[]).includes(action) || !mine(useProjects.getState().projects[id])) return {};
    if (action === 'remove') deleteProject(id);
    else (useProjects.getState() as unknown as Record<string, (...a: unknown[]) => void>)[action](id, ...given(args));
    return {};
  },
};
