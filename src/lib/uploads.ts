import { create } from 'zustand';
import { engineSync } from '@/platform/link';
import { useChats } from '@/store/chats';
import { deleteAttachment, duplicateAttachment } from './attachments';
import { mirror } from './mirror';
import type { AttachmentPart, ContentPart } from './providers';

/**
 * Attachments of messages sent before they had finished uploading. Each is a placeholder in the
 * message (a FilePart with `uploading`) until its files are in; the message shows at once, and what
 * would send it to a model waits for them. The composer's side of this is lib/boxUploads.
 */

/** The uploads sent messages are waiting for. One that isn't here any more never finished. */
export const useUploads = create<Record<string, true | undefined>>(() => ({}));
mirror('uploads', useUploads);

export const uploadOf = (part: ContentPart) => (part.type === 'file' ? part.uploading : undefined);
const liveIn = (parts: ContentPart[]) => parts.flatMap((p) => uploadOf(p) ?? []).filter((id) => useUploads.getState()[id]);

/** Whether any of a sent message's attachments are still on their way. */
export const stillUploading = (parts: ContentPart[]) => liveIn(parts).length > 0;
/** Whether it's the placeholder of an upload that never finished. */
export const uploadFailed = (part: ContentPart) => !!uploadOf(part) && !stillUploading([part]);

type Arrived = { parts: AttachmentPart[]; error?: string };
const waiters = new Map<string, ((arrived: Arrived) => void)[]>();
/** The chats whose queue may hold a message waiting for an upload. */
const queues = new Map<string, Set<string>>();

const swap = (attachments: AttachmentPart[], id: string, { parts, error }: Arrived) =>
  attachments.flatMap((p) => (uploadOf(p) === id && !error ? parts : [p]));

/** Says that a message about to be sent carries these uploads. */
export const expectUploads = engineSync('expectUploads', (ids: string[]) => {
  useUploads.setState(Object.fromEntries(ids.map((id) => [id, true as const])));
});

/** Has the uploads of a message that may go in a chat's queue put in it there as they finish. */
export function trackQueue(chatId: string, attachments: AttachmentPart[]) {
  for (const id of liveIn(attachments)) queues.set(id, (queues.get(id) ?? new Set()).add(chatId));
}

/** Hands an upload's files, or why there are none, to the messages sent with it. */
export const settleUpload = engineSync('settleUpload', (id: string, parts: AttachmentPart[], error?: string) => {
  useUploads.setState({ [id]: undefined });
  // Every message has files of its own, as each is deleted with the message that holds it.
  let used = false;
  const take = (): Arrived => {
    const own = used ? parts.map((p) => (p.file ? { ...p, file: duplicateAttachment(p.file) } : p)) : parts;
    used = true;
    return { parts: own, error };
  };
  for (const chatId of queues.get(id) ?? []) {
    const queue = useChats.getState().conversations[chatId]?.queue;
    if (!queue?.some((m) => m.attachments.some((p) => uploadOf(p) === id))) continue;
    useChats.getState().setQueue(
      chatId,
      queue.map((m) => (m.attachments.some((p) => uploadOf(p) === id) ? { ...m, attachments: swap(m.attachments, id, take()) } : m))
    );
  }
  queues.delete(id);
  for (const arrive of waiters.get(id) ?? []) arrive(take());
  waiters.delete(id);
  if (!used) for (const p of parts) if (p.file) deleteAttachment(p.file);
});

/** The attachments once they're all in. One that failed keeps its placeholder, and `error` says why. */
export async function resolveUploads(attachments: AttachmentPart[]): Promise<{ attachments: AttachmentPart[]; error?: string }> {
  const arrived = await Promise.all(
    liveIn(attachments).map(
      (id) =>
        new Promise<{ id: string; got: Arrived }>((resolve) => {
          waiters.set(id, [...(waiters.get(id) ?? []), (got) => resolve({ id, got })]);
        })
    )
  );
  return {
    attachments: arrived.reduce((all, { id, got }) => swap(all, id, got), attachments),
    error: arrived.find(({ got }) => got.error)?.got.error,
  };
}

/** Resolves once none of these are on their way, and the messages that hold them have their files. */
export function uploaded(parts: ContentPart[]): Promise<void> {
  const ids = liveIn(parts);
  return new Promise((resolve) => {
    const check = () => {
      if (ids.some((id) => useUploads.getState()[id])) return;
      stop();
      setTimeout(resolve, 0);
    };
    const stop = useUploads.subscribe(check);
    check();
  });
}
