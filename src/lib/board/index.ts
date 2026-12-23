import { goalActive } from '@/lib/planning';
import { columnTasks, COLUMNS, useBoards, type Board, type Column, type Task } from '@/store/boards';
import { messageText, useChats, type Conversation } from '@/store/chats';
import { friendlyModelName } from '@/lib/modelNames';
import { resolveTaskModel, useSettings, type ModelRef } from '@/store/settings';

/**
 * Task boards (store/boards): which board a chat works on, how the board reads to a model, and how a
 * chat started from a card moves its card along. Starting chats lives in ./start, which needs
 * lib/chat; this file doesn't, so lib/chat can call it.
 */

type BoardRef = Pick<Conversation, 'id' | 'projectId' | 'task' | 'agent'>;

/**
 * The board a chat works on: its card's when it was started from one, else its project's, else its own.
 * The always-on agent's background runs use that of its chat.
 */
export function boardKeyFor(c: BoardRef): string {
  if (c.task) return c.task.board;
  return c.projectId ? `project:${c.projectId}` : `chat:${c.agent?.thread ?? c.id}`;
}

/** The board key of a chat by id; for a chat not (yet) in the store, its own. */
export function boardKeyOf(conversationId: string): string {
  const c = useChats.getState().conversations[conversationId];
  return c ? boardKeyFor(c) : `chat:${conversationId}`;
}

export const boardOf = (key: string): Board | undefined => useBoards.getState().boards[key];

/** The project a board belongs to, if it is a project's. */
export const boardProject = (key: string) => (key.startsWith('project:') ? key.slice('project:'.length) : undefined);

export const columnTitle = (c: Column) => COLUMNS.find((x) => x.id === c)?.title ?? c;

/** Ids as models see them: the first 8 characters are enough to tell the tasks of a board apart. */
export const shortId = (id: string) => id.slice(0, 8);

/** Finds a task by its id or the start of it. */
export function findTask(key: string, ref: string): Task | undefined {
  const tasks = Object.values(boardOf(key)?.tasks ?? {});
  const want = ref.trim();
  if (!want) return undefined;
  return tasks.find((t) => t.id === want) ?? (want.length >= 4 ? tasks.find((t) => t.id.startsWith(want)) : undefined);
}

// ---- Models for tasks -------------------------------------------------------------------------

/** Every model set up here, each by the name agents pick it by: its id, or "provider/id" when two providers offer it. */
export function modelChoices(): { key: string; ref: ModelRef }[] {
  const all = useSettings.getState().endpoints.flatMap((e) => e.models.map((m) => ({ ref: { endpointId: e.id, model: m }, provider: e.name })));
  const count = new Map<string, number>();
  for (const c of all) count.set(c.ref.model, (count.get(c.ref.model) ?? 0) + 1);
  return all.map((c) => ({ ref: c.ref, key: (count.get(c.ref.model) ?? 0) > 1 ? `${c.provider}/${c.ref.model}` : c.ref.model }));
}

/** A task's model as agents see it. */
export function modelKey(ref: ModelRef): string {
  return modelChoices().find((c) => c.ref.endpointId === ref.endpointId && c.ref.model === ref.model)?.key ?? ref.model;
}

/**
 * The model an agent named: by its id, "provider/id", or its friendly name, ignoring case. Throws,
 * listing the choices, when none or several match.
 */
export function resolveModelName(name: string): ModelRef {
  const want = name.trim().toLowerCase();
  const choices = modelChoices();
  const by = (fn: (c: (typeof choices)[number]) => boolean) => choices.filter(fn);
  let hits = by((c) => c.key.toLowerCase() === want);
  if (!hits.length) hits = by((c) => c.ref.model.toLowerCase() === want);
  if (!hits.length) hits = by((c) => friendlyModelName(c.ref.model).toLowerCase() === want);
  if (!hits.length) hits = by((c) => c.ref.model.toLowerCase().endsWith(`/${want}`));
  if (hits.length === 1) return hits[0].ref;
  const list = choices.slice(0, 60).map((c) => c.key).join(', ');
  if (!choices.length) throw new Error('No models are set up on this device.');
  throw new Error(`${hits.length ? `"${name}" matches more than one model` : `No model "${name}"`}. Use one of: ${list}${choices.length > 60 ? ', …' : ''}.`);
}

const MAX_NOTES = 300;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);

/** The board as text for a model: each column with its tasks, their ids, notes and who works on them. */
export function boardText(key: string, opts: { full?: boolean; self?: string } = {}): string {
  const board = boardOf(key);
  if (!board || !Object.keys(board.tasks).length) return 'The board is empty.';
  const chats = useChats.getState().conversations;
  const lines: string[] = [];
  for (const { id, title } of COLUMNS) {
    const tasks = columnTasks(board, id);
    lines.push(`## ${title} (${tasks.length})`);
    for (const t of tasks) {
      const who = t.chatId
        ? t.chatId === opts.self
          ? ' [this chat works on it]'
          : ` [chat: ${chats[t.chatId]?.title ?? 'deleted'}]`
        : '';
      lines.push(`- [${shortId(t.id)}] ${t.title}${who}`);
      if (t.model) lines.push(`  model: ${modelKey(t.model)}${resolveTaskModel(useSettings.getState().endpoints, t.model) ? '' : ' (not set up on this device)'}`);
      if (t.images?.length) lines.push(`  images: ${t.images.length} (the chat started on it sees them)`);
      if (t.notes) lines.push(`  notes: ${opts.full ? t.notes : clip(t.notes.replace(/\s+/g, ' '), MAX_NOTES)}`);
      if (t.result && (opts.full || id === 'review')) lines.push(`  result: ${opts.full ? t.result : clip(t.result.replace(/\s+/g, ' '), MAX_NOTES)}`);
    }
  }
  const auto = board.autoStart ? ` Auto-start is on (up to ${board.maxRunning ?? 2} at once).` : '';
  return lines.join('\n') + (auto ? `\n${auto.trim()}` : '');
}

/** A short line on how the board stands: counts per column. */
export function boardSummary(key: string): string {
  const board = boardOf(key);
  if (!board || !Object.keys(board.tasks).length) return '';
  return COLUMNS.map(({ id, title }) => `${title} ${columnTasks(board, id).length}`).join(' · ');
}

const NOTE_TITLES = 8;

/**
 * The board for a chat's context note (empty: nothing on it): the counts, the titles of what's Ready,
 * In progress and in Review, and the chat's own card. Kept short; board_view has the rest.
 */
export function boardNote(conversationId: string): string {
  const key = boardKeyOf(conversationId);
  const summary = boardSummary(key);
  if (!summary) return '';
  const board = boardOf(key)!;
  const out = [`Task board (${boardProject(key) ? 'shared by the project\u2019s chats' : 'this chat\u2019s'}; board_view for details): ${summary}`];
  for (const column of ['ready', 'progress', 'review'] as Column[]) {
    const tasks = columnTasks(board, column);
    if (!tasks.length) continue;
    const shown = tasks.slice(0, NOTE_TITLES).map((t) => `[${shortId(t.id)}] ${clip(t.title, 80)}`);
    out.push(`- ${columnTitle(column)}: ${shown.join('; ')}${tasks.length > NOTE_TITLES ? `; +${tasks.length - NOTE_TITLES} more` : ''}`);
  }
  const card = cardOf(conversationId);
  if (card) out.push(`This chat works on card [${shortId(card.task.id)}] "${clip(card.task.title, 120)}", now in ${columnTitle(card.task.column)}.`);
  return out.join('\n');
}

// ---- Chats working on a card ------------------------------------------------------------------

type Starter = (key: string, taskId: string, model?: ModelRef, fallback?: ModelRef) => string;
let starter: Starter | null = null;
/** lib/chat hands over its startTask, which the tools can't import without going round in a circle. */
export const setTaskStarter = (fn: Starter) => void (starter = fn);
/** Starts a task in a chat of its own (lib/chat startTask). */
export function startBoardTask(...args: Parameters<Starter>) {
  if (!starter) throw new Error('Tasks can\u2019t be started yet; try again in a moment.');
  return starter(...args);
}

const MAX_RESULT = 4000;

/** The card a chat was started for, while it's still on its board. */
export function cardOf(conversationId: string): { key: string; task: Task } | undefined {
  const ref = useChats.getState().conversations[conversationId]?.task;
  const task = ref ? boardOf(ref.board)?.tasks[ref.taskId] : undefined;
  return ref && task ? { key: ref.board, task } : undefined;
}

/** The text of the chat's last reply, as the card's result. */
function lastReply(conversationId: string) {
  const messages = useChats.getState().conversations[conversationId]?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'assistant') continue;
    const text = messageText(messages[i]).trim();
    if (text) return clip(text, MAX_RESULT);
  }
  return undefined;
}

/**
 * After a reply in a chat that works on a card: once the chat has stopped for good (no goal keeps it
 * going), its card goes to Review with the reply as its result. Called by lib/chat.
 */
export function taskReplyEnded(conversationId: string) {
  const c = useChats.getState().conversations[conversationId];
  const card = cardOf(conversationId);
  if (!c || !card || card.task.chatId !== conversationId || card.task.column !== 'progress') return;
  if (goalActive(c.goal)) return;
  const boards = useBoards.getState();
  const result = card.task.result ?? lastReply(conversationId);
  if (result) boards.updateTask(card.key, card.task.id, { result });
  boards.moveTask(card.key, card.task.id, 'review', 0);
}

/** When a chat working on a card calls goal_done: Review when achieved, otherwise back to Ready with why. */
export function taskGoalDone(conversationId: string, summary: string, achieved: boolean) {
  const card = cardOf(conversationId);
  if (!card || card.task.chatId !== conversationId || card.task.column !== 'progress') return;
  const boards = useBoards.getState();
  if (achieved) {
    boards.updateTask(card.key, card.task.id, { result: clip(summary, MAX_RESULT) });
    boards.moveTask(card.key, card.task.id, 'review', 0);
  } else {
    const notes = [card.task.notes, `Not done: ${summary}`].filter(Boolean).join('\n\n');
    boards.updateTask(card.key, card.task.id, { notes: clip(notes, MAX_RESULT), chatId: undefined });
    // Not back to Ready, where auto-start would just start it again: it waits in Backlog for the user.
    boards.moveTask(card.key, card.task.id, 'backlog', 0);
  }
}

/** A chat deleted: a card it was working on lets go of it, and one still in progress goes back to Ready. */
export function chatsRemoved(ids: string[]) {
  if (!ids.length) return;
  const gone = new Set(ids);
  const boards = useBoards.getState();
  for (const [key, board] of Object.entries(boards.boards)) {
    for (const t of Object.values(board.tasks)) {
      if (!t.chatId || !gone.has(t.chatId)) continue;
      boards.updateTask(key, t.id, { chatId: undefined });
      if (t.column === 'progress') boards.moveTask(key, t.id, 'ready', 0);
    }
  }
  // A chat's own board goes with it.
  for (const id of ids) boards.removeBoard(`chat:${id}`);
}

/** Started once on the engine: follows deleted chats (see chatsRemoved). */
let watching = false;
export function watchBoardChats() {
  if (watching) return;
  watching = true;
  // Runs on every change to the chats, which a streamed reply makes many times a second: only a
  // shorter list is looked into.
  let count = Object.keys(useChats.getState().conversations).length;
  useChats.subscribe((s, prev) => {
    if (s.conversations === prev.conversations) return;
    const now = s.conversations;
    const was = count;
    count = Object.keys(now).length;
    if (count >= was) return;
    chatsRemoved(Object.keys(prev.conversations).filter((id) => !(id in now)));
  });
}
