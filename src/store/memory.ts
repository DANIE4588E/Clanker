import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { PROMPT_CHARS } from '@/lib/memoryRank';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage, uid } from '@/lib/storage';

/** A fact about the user, kept across chats: sent with each one, or found when it bears on a message. */
export interface Memory {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  /** Who saved it: the model with a tool, the after-reply pass, or the user in Settings. */
  source: 'model' | 'auto' | 'user';
  /** The chat it was saved from. */
  conversationId?: string;
  /** Set on the memories of a project with project-only memory; only its chats see them. */
  projectId?: string;
  /** Whether every chat is told it, when set by the user or a model; else its wording decides (see lib/memoryRank). */
  always?: boolean;
  /**
   * Whether it has to stay between the user and their own chats. Only one marked false reaches the
   * always-on agent while it talks to people on WhatsApp: unset, nobody has judged it yet.
   */
  sensitive?: boolean;
}

/** Whether a memory may be used where other people read the answer. */
export const isShared = (m: Pick<Memory, 'sensitive'>) => m.sensitive === false;

export const MAX_MEMORY_CHARS = 500;
// All of a pool's memories together. Only some go into a prompt (see lib/memoryRank), so this bounds
// what is stored and searched rather than what each chat is sent.
export const MAX_TOTAL_CHARS = 100_000;

export class MemoryError extends Error {}
/** There is no room for what was to be saved. */
export class MemoryFullError extends MemoryError {}

/** A memory's text as compared for duplicates and changes. */
export const normalize = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Whether a memory belongs to a pool: the shared one (no project) or a project-only project's.
 * Pools are separate in every way: what chats see, duplicates and the size limit.
 */
export const inPool = (m: Memory, projectId: string | undefined) => m.projectId === projectId;

export function poolOf(memories: Memory[], projectId: string | undefined) {
  return memories.filter((m) => inPool(m, projectId));
}

function checked(text: string) {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t) throw new MemoryError('A memory needs some text.');
  if (t.length > MAX_MEMORY_CHARS) {
    throw new MemoryError(`A memory can be at most ${MAX_MEMORY_CHARS} characters (this one is ${t.length}). Keep it to one fact.`);
  }
  return t;
}

function checkTotal(memories: Memory[], projectId: string | undefined) {
  const total = poolOf(memories, projectId).reduce((n, m) => n + m.text.length, 0);
  if (total > MAX_TOTAL_CHARS) {
    throw new MemoryFullError(
      `Memory is full (${MAX_TOTAL_CHARS} characters in all). Merge related memories with memory_update, or forget ones that no longer matter, first.`
    );
  }
}

/** Memories set by hand for every chat all have to fit in the prompt. */
function checkAlways(memories: Memory[], changed: Memory) {
  if (!changed.always) return;
  const total = poolOf(memories, changed.projectId).reduce((n, m) => n + (m.always ? m.text.length : 0), 0);
  if (total > PROMPT_CHARS) {
    throw new MemoryError(
      `The memories included in every chat are at their limit (${PROMPT_CHARS} characters). Save this one without that, or take another out first.`
    );
  }
}

interface MemoryState {
  memories: Memory[];
  /**
   * Saves a memory to the shared pool, or to a project's when given `projectId`, and returns its
   * id. Throws a MemoryError for duplicates and over-long text. `always`: whether every chat is told
   * it; left out, its wording decides.
   */
  add: (text: string, source: Memory['source'], conversationId?: string, projectId?: string, always?: boolean, sensitive?: boolean) => string;
  /**
   * Changes a memory's text, and with `always` whether every chat is told it. New text without
   * `sensitive` has a shared memory judged again, as it may say more than the old one did.
   */
  update: (id: string, text: string, always?: boolean, sensitive?: boolean) => void;
  /** Marks memories as sensitive or not, by id, leaving them in their place in the list. */
  setSensitive: (marks: Record<string, boolean>) => void;
  remove: (id: string) => void;
  /** Deletes every memory in a pool (the shared one without `projectId`). */
  clear: (projectId?: string) => void;
}

export const useMemory = create<MemoryState>()(
  persist(
    (set, get) => ({
      memories: [],
      add: (text, source, conversationId, projectId, always, sensitive) => {
        const t = checked(text);
        const same = poolOf(get().memories, projectId).find((m) => normalize(m.text) === normalize(t));
        if (same) throw new MemoryError(`That is already saved as memory ${same.id}.`);
        const now = Date.now();
        const memory: Memory = {
          id: uid(),
          text: t,
          createdAt: now,
          updatedAt: now,
          source,
          ...(conversationId ? { conversationId } : {}),
          ...(projectId ? { projectId } : {}),
          ...(typeof always === 'boolean' ? { always } : {}),
          ...(typeof sensitive === 'boolean' ? { sensitive } : {}),
        };
        const memories = [...get().memories, memory];
        checkTotal(memories, projectId);
        checkAlways(memories, memory);
        set({ memories });
        return memory.id;
      },
      update: (id, text, always, sensitive) => {
        const t = checked(text);
        const old = get().memories.find((m) => m.id === id);
        if (!old) throw new MemoryError(`No memory "${id}".`);
        const changed: Memory = { ...old, text: t, updatedAt: Date.now(), ...(typeof always === 'boolean' ? { always } : {}) };
        if (typeof sensitive === 'boolean') changed.sensitive = sensitive;
        else if (isShared(old) && normalize(t) !== normalize(old.text)) delete changed.sensitive;
        const memories = get().memories.map((m) => (m.id === id ? changed : m));
        // Shortening or setting something aside is always allowed, also when a sync took it over the limit.
        if (t.length > old.text.length) checkTotal(memories, old.projectId);
        if (!old.always || t.length > old.text.length) checkAlways(memories, changed);
        set({ memories });
      },
      setSensitive: (marks) =>
        set({
          memories: get().memories.map((m) =>
            typeof marks[m.id] === 'boolean' && marks[m.id] !== m.sensitive
              ? // Just enough newer for other devices to take it over, with its date and place kept.
                { ...m, sensitive: marks[m.id], updatedAt: m.updatedAt + 1 }
              : m
          ),
        }),
      remove: (id) => {
        if (!get().memories.some((m) => m.id === id)) throw new MemoryError(`No memory "${id}".`);
        set({ memories: get().memories.filter((m) => m.id !== id) });
      },
      clear: (projectId) => set({ memories: get().memories.filter((m) => !inPool(m, projectId)) }),
    }),
    { name: 'memory', storage: jsonFileStorage, partialize: (s) => ({ memories: s.memories }) }
  )
);

mirror('memory', useMemory);
