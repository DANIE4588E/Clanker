import { useDrafts } from '@/store/drafts';
import { deleteAttachment, duplicateAttachment } from './attachments';
import type { AttachmentPart } from './providers';
import { uid } from './storage';
import { expectUploads, settleUpload, uploadOf } from './uploads';

/** Uploads that went out with a message before they finished. */
const sent = new Set<string>();

type Load = (begin: () => void) => Promise<AttachmentPart[]>;

/**
 * Brings files into a composer's box. A placeholder stands for them there from the moment `load`
 * calls `begin` (once there's something to bring in: not while a picker is open) until they're in,
 * or in the message, if it's sent meanwhile (see lib/uploads). `update` changes the box's attachments.
 */
export async function bringIntoBox(
  update: (fn: (prev: AttachmentPart[]) => AttachmentPart[]) => void,
  load: Load,
  onError: (message: string) => void,
  name = 'Attachment'
) {
  const id = uid();
  let begun = false;
  let parts: AttachmentPart[] = [];
  let error: string | undefined;
  try {
    parts = await load(() => {
      if (begun) return;
      begun = true;
      update((prev) => [...prev, { type: 'file', name, mimeType: 'application/octet-stream', uploading: id }]);
    });
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // Found by its id: the box may have moved into a project, or hold an edit since.
  const inBox = useDrafts.getState().settleUpload(id, parts);
  if (sent.delete(id)) {
    // Sent, and back in a box too (the message is being edited): each gets files of its own.
    settleUpload(id, inBox ? parts.map((p) => (p.file ? { ...p, file: duplicateAttachment(p.file) } : p)) : parts, error);
  } else if (!inBox) {
    // Taken out of the box while it uploaded.
    for (const p of parts) if (p.file) deleteAttachment(p.file);
    if (begun) return;
  }
  if (error) onError(error);
}

/** Notes which of the attachments about to be sent are still uploading. Call it right before sending. */
export function sendingUploads(attachments: AttachmentPart[]) {
  const ids = attachments.flatMap((p) => uploadOf(p) ?? []);
  if (!ids.length) return;
  for (const id of ids) sent.add(id);
  expectUploads(ids);
}
