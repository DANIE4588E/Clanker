import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AttachmentPart } from '@/lib/providers';
import { jsonFileStorage } from '@/lib/storage';
import { isWorking, useChats, type Conversation } from '@/store/chats';
import { devicesReady, useDevices, type PairedDevice } from '@/store/devices';
import { RemoteDevice } from './client';
import { applyChat, markInStep, pullFiles, pushFiles, syncWith } from './sync';

/**
 * Running a chat's turns on a paired computer: "Run on <computer>" in the chat's menu. A message
 * sent in such a chat syncs the chat there, and Clanker on that computer writes the reply, with
 * its own model, keys and tools (its files and shell included), while this device shows the reply
 * as it comes in. Stop stops it there.
 */

interface HandoffState {
  /** The computer each chat runs its turns on, by device id. */
  runOn: Record<string, string>;
  set: (conversationId: string, deviceId: string | undefined) => void;
}

export const useHandoff = create<HandoffState>()(
  persist(
    (set) => ({
      runOn: {},
      set: (conversationId, deviceId) =>
        set((s) => {
          const { [conversationId]: _, ...rest } = s.runOn;
          return { runOn: deviceId ? { ...rest, [conversationId]: deviceId } : rest };
        }),
    }),
    { name: 'handoff', storage: jsonFileStorage, partialize: (s) => ({ runOn: s.runOn }) }
  )
);

/** The paired computer a chat runs its turns on, if any. */
export function handoffTarget(conversationId: string | null): PairedDevice | null {
  if (!conversationId) return null;
  const id = useHandoff.getState().runOn[conversationId];
  return (id && useDevices.getState().devices.find((d) => d.id === id)) || null;
}

/** Chats whose reply is being written on another computer, and how to stop following it. */
const following = new Map<string, { device: PairedDevice; cancel: () => void }>();

export const followingTurn = (conversationId: string) => following.has(conversationId);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type TurnState = { working: boolean; chat?: Conversation; rev?: number };

/** Shows the reply being written there as it comes, until it's done. */
async function follow(conversationId: string, device: PairedDevice) {
  if (following.has(conversationId)) return;
  const client = new RemoteDevice(device);
  let cancelled = false;
  following.set(conversationId, { device, cancel: () => (cancelled = true) });
  let failures = 0;
  try {
    while (!cancelled) {
      await sleep(700);
      let r: TurnState;
      try {
        r = await client.app<TurnState>('turn.state', { conversationId });
        failures = 0;
      } catch {
        // A phone that drops off Wi-Fi for a moment keeps following; after a minute it stops.
        if (++failures < 80) continue;
        loseTouch(conversationId, device);
        return;
      }
      if (r.chat) applyChat(r.chat, true);
      if (!r.working) {
        if (r.chat) await pullFiles(client, [r.chat]).catch(() => {});
        if (r.rev !== undefined) markInStep(device.id, `c:${conversationId}`, r.rev);
        return;
      }
    }
  } finally {
    following.delete(conversationId);
  }
}

/** The reply stays on the computer; here, the message shown as being written stops waiting for it. */
function loseTouch(conversationId: string, device: PairedDevice) {
  const c = useChats.getState().conversations[conversationId];
  const last = c?.messages[c.messages.length - 1];
  if (last?.status === 'streaming') {
    useChats.getState().updateMessage(conversationId, last.id, {
      status: 'error',
      error: `Lost touch with ${device.name}. The reply may still be going there; it syncs back once both are online.`,
    });
  }
}

/**
 * Sends a message in a chat that runs on another computer: brings the chat there up to date (with
 * the new attachments), has Clanker there take the message, then follows the reply.
 */
export async function sendOnDevice(conversationId: string, device: PairedDevice, text: string, attachments: AttachmentPart[]) {
  await devicesReady();
  const client = new RemoteDevice(device);
  const c = useChats.getState().conversations[conversationId];
  const keys = [`c:${conversationId}`, ...(c?.projectId ? [`p:${c.projectId}`] : [])];
  await syncWith(device, keys);
  const files = attachments.flatMap((a) => (a.file ? [a.file] : []));
  if (files.length) await pushFiles(client, files);
  await client.app('turn.send', { conversationId, text, attachments });
  void follow(conversationId, device);
}

/** Stops the reply being written on the other computer. */
export async function stopOnDevice(conversationId: string) {
  const f = following.get(conversationId);
  const device = f?.device ?? handoffTarget(conversationId);
  if (!device) return;
  await new RemoteDevice(device).app('turn.stop', { conversationId }).catch(() => {});
}

/** At launch: picks up following replies that were being written elsewhere when the app closed. */
export async function resumeFollowing() {
  await devicesReady();
  const { runOn } = useHandoff.getState();
  for (const [conversationId, deviceId] of Object.entries(runOn)) {
    const c = useChats.getState().conversations[conversationId];
    const device = useDevices.getState().devices.find((d) => d.id === deviceId);
    if (c && device && isWorking(c)) void follow(conversationId, device);
  }
}
