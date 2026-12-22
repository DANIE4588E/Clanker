import { useCallback } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AttachmentPart } from '@/lib/providers';
import { jsonFileStorage } from '@/lib/storage';

/** What a composer holds, until it's sent. */
export type BoxContent = { text: string; quotes: string[]; attachments: AttachmentPart[] };
/** A composer: its draft, and over it the edit of an earlier message while there is one. */
export type Box = BoxContent & { edit?: BoxContent & { messageId: string } };

export const EMPTY_BOX: Box = { text: '', quotes: [], attachments: [] };

/** Past this many, the boxes written longest ago go. */
const MAX_BOXES = 200;

export const chatBox = (chatId: string | null | undefined, projectId?: string | null) =>
  chatId ? `chat:${chatId}` : `new:${projectId ?? ''}`;
export const sideBox = (chatId: string) => `side:${chatId}`;

const isEmpty = (b: Box) => !b.text && !b.quotes.length && !b.attachments.length && !b.edit;

interface Drafts {
  boxes: Record<string, Box>;
  update: (key: string, fn: (box: Box) => Box) => void;
  /** Takes what's in one box along to another, as when a new chat is put in a project. */
  move: (from: string, to: string) => void;
}

/** A record's order is when each box was last written, so the oldest are first. */
function put(boxes: Record<string, Box>, key: string, box: Box) {
  const next = { ...boxes };
  delete next[key];
  if (!isEmpty(box)) next[key] = box;
  for (const old of Object.keys(next).slice(0, -MAX_BOXES)) delete next[old];
  return next;
}

/**
 * The composers' unsent contents, one per chat (and per project's or plain new chat, and side chat).
 * Kept on this device, so leaving a chat or closing the app doesn't empty its box.
 */
export const useDrafts = create<Drafts>()(
  persist(
    (set) => ({
      boxes: {},
      update: (key, fn) => set((s) => ({ boxes: put(s.boxes, key, fn(s.boxes[key] ?? EMPTY_BOX)) })),
      move: (from, to) =>
        set((s) => {
          const source = s.boxes[from];
          if (!source || from === to) return s;
          const target = s.boxes[to] ?? EMPTY_BOX;
          const merged: Box = {
            text: [target.text, source.text].filter(Boolean).join('\n\n'),
            quotes: [...target.quotes, ...source.quotes],
            attachments: [...target.attachments, ...source.attachments],
          };
          const rest = { ...s.boxes };
          delete rest[from];
          return { boxes: put(rest, to, merged) };
        }),
    }),
    { name: 'drafts', storage: jsonFileStorage, partialize: (s) => ({ boxes: s.boxes }) }
  )
);

type Next<T> = T | ((prev: T) => T);
const resolve = <T>(next: Next<T>, prev: T) => (typeof next === 'function' ? (next as (p: T) => T)(prev) : next);

/**
 * One composer's box and its setters, which keep writing to that box however late they're called
 * (files still being picked when the chat is left). While an edit is in the box they write to it.
 */
export function useBox(key: string) {
  const box = useDrafts((s) => s.boxes[key]) ?? EMPTY_BOX;
  const set = useCallback(
    <K extends keyof BoxContent>(field: K, next: Next<BoxContent[K]>) =>
      useDrafts.getState().update(key, (b) =>
        b.edit
          ? { ...b, edit: { ...b.edit, [field]: resolve(next, b.edit[field]) } }
          : { ...b, [field]: resolve(next, b[field]) }
      ),
    [key]
  );
  const setText = useCallback((next: Next<string>) => set('text', next), [set]);
  const setQuotes = useCallback((next: Next<string[]>) => set('quotes', next), [set]);
  const setAttachments = useCallback((next: Next<AttachmentPart[]>) => set('attachments', next), [set]);
  const shown: BoxContent = box.edit ?? box;
  return { text: shown.text, quotes: shown.quotes, attachments: shown.attachments, edit: box.edit, setText, setQuotes, setAttachments };
}
