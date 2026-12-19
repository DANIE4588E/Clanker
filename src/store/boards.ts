import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { deleteAttachment } from '@/lib/attachments';
import { mirror } from '@/lib/mirror';
import type { ImagePart } from '@/lib/providers';
import { jsonFileStorage, uid } from '@/lib/storage';
import type { ModelRef } from './settings';

/**
 * Task boards (Kanban): the work the user and the agents line up, delegate and pick up. Every chat in
 * a project shares the project's board ("project:<id>"); a chat outside one has its own ("chat:<id>").
 * A chat started from a card works on that card's board (see lib/board).
 */

export type Column = 'backlog' | 'ready' | 'progress' | 'review' | 'done';

export const COLUMNS: { id: Column; title: string }[] = [
  { id: 'backlog', title: 'Backlog' },
  { id: 'ready', title: 'Ready' },
  { id: 'progress', title: 'In progress' },
  { id: 'review', title: 'Review' },
  { id: 'done', title: 'Done' },
];

export const isColumn = (v: unknown): v is Column => COLUMNS.some((c) => c.id === v);

export interface Task {
  id: string;
  title: string;
  notes?: string;
  /** Pictures that go with it, in files of its own: the chat started on it gets copies. */
  images?: ImagePart[];
  column: Column;
  /** Its place in its column: lower first. */
  order: number;
  /** The chat started to work on it. */
  chatId?: string;
  /** The model the chat started on it uses; without one, the model picked where it's started (auto-start: this device's). */
  model?: ModelRef;
  /** Who added it, and from which chat when an agent did. */
  by: 'user' | 'agent';
  from?: string;
  /** What the chat working on it reported when it stopped. */
  result?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Board {
  tasks: Record<string, Task>;
  /** Tasks deleted, by id → when, so a sync doesn't bring them back. Trimmed after a while. */
  deleted?: Record<string, number>;
  /** The device that starts Ready tasks on its own, when auto-start is on (see lib/board/auto). */
  autoStart?: string;
  /** How many of its tasks auto-start lets be in progress at once. */
  maxRunning?: number;
  /** Why auto-start couldn't start a task, until it can again. */
  autoError?: string;
  updatedAt: number;
}

export const DEFAULT_MAX_RUNNING = 2;
export const MAX_TASKS = 300;
const TOMBSTONE_MS = 60 * 24 * 60 * 60 * 1000;

export const EMPTY_BOARD: Board = { tasks: {}, updatedAt: 0 };

/** A column's tasks in their order. */
export function columnTasks(board: Board | undefined, column: Column): Task[] {
  return Object.values(board?.tasks ?? {})
    .filter((t) => t.column === column)
    .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

/** Whether `v` is an image a task could have: boards come from other devices too, and its name is a path. */
export const isTaskImage = (v: unknown): v is ImagePart => {
  const i = v as ImagePart | null;
  return !!i && typeof i === 'object' && i.type === 'image' && typeof i.file === 'string' && /^\w[\w.-]*$/.test(i.file) && typeof i.mimeType === 'string';
};

/** The attachment files a board's tasks use. */
export const boardFiles = (board: Board | undefined): string[] =>
  Object.values(board?.tasks ?? {}).flatMap((t) => (t.images ?? []).filter(isTaskImage).map((i) => i.file));

/** Whether `v` is a model a task could name: boards come from other devices too. */
export const isModelRef = (v: unknown): v is ModelRef => {
  const r = v as ModelRef | null;
  return !!r && typeof r === 'object' && typeof r.endpointId === 'string' && !!r.endpointId && typeof r.model === 'string' && !!r.model;
};

export type NewTask = { title: string; notes?: string; images?: ImagePart[]; model?: ModelRef; column?: Column; by: 'user' | 'agent'; from?: string };
/** Changes to a task: a key given as undefined (or an empty string or list) takes that field off. */
export type TaskPatch = Partial<Pick<Task, 'title' | 'notes' | 'images' | 'result' | 'chatId' | 'model'>>;

/** Whether a patch's value takes its field off the task. */
const cleared = (v: unknown) => v === undefined || v === null || ((typeof v === 'string' || Array.isArray(v)) && !v.length);

interface BoardsState {
  boards: Record<string, Board>;
  /** Adds a task at the bottom of its column (Backlog unless said); returns its id. */
  addTask: (key: string, task: NewTask) => string;
  updateTask: (key: string, id: string, patch: TaskPatch) => void;
  /** Moves a task to `column`, at `index` in it (the bottom when left out). */
  moveTask: (key: string, id: string, column: Column, index?: number) => void;
  deleteTask: (key: string, id: string) => void;
  /** Turns auto-start on, run by the device `device`, or off with null. */
  setAutoStart: (key: string, device: string | null) => void;
  setMaxRunning: (key: string, max: number) => void;
  setAutoError: (key: string, error: string | undefined) => void;
  removeBoard: (key: string) => void;
  /** Puts a board in place as it is, as one from another device. */
  put: (key: string, board: Board) => void;
}

function trimTombstones(deleted: Record<string, number> | undefined, now: number) {
  if (!deleted) return undefined;
  const kept = Object.entries(deleted).filter(([, at]) => now - at < TOMBSTONE_MS);
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** Deletes the images a board no longer uses, after it changed. */
function dropUnused(before: Board | undefined, after: Board | undefined) {
  if (!before || before === after) return;
  const kept = new Set(boardFiles(after));
  for (const file of boardFiles(before)) {
    if (kept.has(file)) continue;
    try {
      deleteAttachment(file);
    } catch {
      // The file stays behind; the board is what counts.
    }
  }
}

export const useBoards = create<BoardsState>()(
  persist(
    (set, get) => {
      const change = (key: string, fn: (b: Board, now: number) => Board | null) => {
        const before = get().boards[key];
        set((s) => {
          const now = Date.now();
          const next = fn(s.boards[key] ?? EMPTY_BOARD, now);
          return next ? { boards: { ...s.boards, [key]: { ...next, updatedAt: now } } } : s;
        });
        dropUnused(before, get().boards[key]);
      };

      return {
        boards: {},
        addTask: (key, { title, notes, images, model, column = 'backlog', by, from }) => {
          const id = uid();
          change(key, (b, now) => {
            if (Object.keys(b.tasks).length >= MAX_TASKS) throw new Error(`The board is full (${MAX_TASKS} tasks). Delete some done ones first.`);
            const last = columnTasks(b, column).at(-1);
            const task: Task = {
              id,
              title: title.trim(),
              ...(notes?.trim() ? { notes: notes.trim() } : {}),
              ...(images?.length ? { images } : {}),
              ...(isModelRef(model) ? { model: { endpointId: model.endpointId, model: model.model } } : {}),
              column,
              order: (last?.order ?? -1) + 1,
              by,
              ...(from ? { from } : {}),
              createdAt: now,
              updatedAt: now,
            };
            return { ...b, tasks: { ...b.tasks, [id]: task } };
          });
          return id;
        },
        updateTask: (key, id, patch) =>
          change(key, (b, now) => {
            const t = b.tasks[id];
            if (!t) return null;
            const next: Task = { ...t, ...patch, updatedAt: now };
            for (const k of Object.keys(patch) as (keyof TaskPatch)[]) if (cleared(patch[k])) delete next[k];
            if (!next.title) next.title = t.title;
            return { ...b, tasks: { ...b.tasks, [id]: next } };
          }),
        moveTask: (key, id, column, index) =>
          change(key, (b, now) => {
            const t = b.tasks[id];
            if (!t) return null;
            const others = columnTasks(b, column).filter((x) => x.id !== id);
            const at = index === undefined ? others.length : Math.max(0, Math.min(index, others.length));
            others.splice(at, 0, t);
            const tasks = { ...b.tasks };
            others.forEach((x, i) => {
              if (x.id === id) tasks[id] = { ...t, column, order: i, updatedAt: now };
              else if (x.order !== i) tasks[x.id] = { ...x, order: i, updatedAt: now };
            });
            return { ...b, tasks };
          }),
        deleteTask: (key, id) =>
          change(key, (b, now) => {
            if (!b.tasks[id]) return null;
            const { [id]: _gone, ...tasks } = b.tasks;
            return { ...b, tasks, deleted: { ...trimTombstones(b.deleted, now), [id]: now } };
          }),
        setAutoStart: (key, device) =>
          change(key, (b) => {
            const { autoStart: _a, autoError: _e, ...rest } = b;
            return device ? { ...rest, autoStart: device } : rest;
          }),
        setMaxRunning: (key, max) => change(key, (b) => ({ ...b, maxRunning: Math.max(1, Math.min(10, Math.round(max))) })),
        setAutoError: (key, error) =>
          change(key, (b) => {
            if (b.autoError === error) return null;
            const { autoError: _e, ...rest } = b;
            return error ? { ...rest, autoError: error } : rest;
          }),
        removeBoard: (key) => {
          const before = get().boards[key];
          if (!before) return;
          set((s) => {
            const { [key]: _gone, ...boards } = s.boards;
            return { boards };
          });
          dropUnused(before, undefined);
        },
        put: (key, board) => {
          const before = get().boards[key];
          set((s) => ({ boards: { ...s.boards, [key]: board } }));
          dropUnused(before, board);
        },
      };
    },
    { name: 'boards', storage: jsonFileStorage, partialize: (s) => ({ boards: s.boards }) }
  )
);

mirror('boards', useBoards);

/**
 * Two versions of a board that changed apart (on two devices): each task from the side that changed
 * it last, without the ones either side deleted since; the settings from the newer board.
 */
export function mergeBoards(here: Board, there: Board, newer: 'here' | 'there'): Board {
  const [top, under] = newer === 'here' ? [here, there] : [there, here];
  const deleted: Record<string, number> = { ...under.deleted, ...top.deleted };
  for (const [id, at] of Object.entries(under.deleted ?? {})) deleted[id] = Math.max(at, deleted[id] ?? 0);
  const tasks: Record<string, Task> = {};
  for (const t of [...Object.values(under.tasks), ...Object.values(top.tasks)]) {
    const have = tasks[t.id];
    if (!have || t.updatedAt >= have.updatedAt) tasks[t.id] = t;
  }
  for (const id of Object.keys(tasks)) if ((deleted[id] ?? 0) >= tasks[id].updatedAt) delete tasks[id];
  const { tasks: _t, deleted: _d, ...settings } = top;
  return { ...settings, tasks, ...(Object.keys(deleted).length ? { deleted } : {}), updatedAt: Math.max(here.updatedAt, there.updatedAt) };
}
