import { boardKeyOf, boardText, columnTitle, findTask, modelKey, resolveModelName, shortId, startBoardTask } from '@/lib/board';
import { columnTasks, COLUMNS, isColumn, useBoards, type Column } from '@/store/boards';
import { useChats } from '@/store/chats';
import type { Tool } from './index';

/**
 * The task board tools (see store/boards): the chat's agent reads the board it shares with its
 * project's chats (or its own outside a project), adds, edits, moves and deletes tasks, and starts
 * Ready ones in chats of their own.
 */

export const BOARD_TOOL_NAMES = ['board_view', 'board_add', 'board_update', 'board_delete', 'board_start'];

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const COLUMN_IDS = COLUMNS.map((c) => c.id);
const COLUMN_HELP = 'backlog, ready (waiting to be picked up), progress (being worked on), review (done, for the user to check) or done';

const MAX_TITLE = 200;
const MAX_NOTES = 4000;
const MAX_ADD = 30;

function columnOf(v: unknown, fallback?: Column): Column | undefined {
  const s = text(v).toLowerCase().replace(/[\s_-]+/g, '');
  if (!s) return fallback;
  const aliases: Record<string, Column> = { todo: 'backlog', inprogress: 'progress', doing: 'progress', started: 'progress', complete: 'done', completed: 'done' };
  const c = aliases[s] ?? s;
  if (!isColumn(c)) throw new Error(`Unknown column "${String(v)}". Use one of: ${COLUMN_IDS.join(', ')}.`);
  return c;
}

const MODEL_HELP = 'A model set up in the app, by its id (e.g. from a card’s "model:" line in board_view).';

/** The model named in a tool's input, or undefined when none was. */
const modelOf = (v: unknown) => (text(v) ? resolveModelName(text(v)) : undefined);

function taskOrThrow(key: string, ref: unknown) {
  const id = text(ref);
  if (!id) throw new Error('Pass the task\u2019s id as "id" (from board_view).');
  const task = findTask(key, id);
  if (!task) throw new Error(`No task "${id}" on the board. Look the ids up with board_view.`);
  return task;
}

export const boardView: Tool = {
  name: 'board_view',
  description:
    'Show the task board this chat shares with the other chats in its project (outside a project, the chat\u2019s own board): every task by column (Backlog, Ready, In progress, Review, Done) with its id, notes and the chat working on it.',
  parameters: {
    type: 'object',
    properties: {
      full: { type: 'boolean', description: 'Show notes and results in full rather than shortened. Default false.' },
    },
  },
  async run(input, { conversationId }) {
    return { output: boardText(boardKeyOf(conversationId), { full: input.full === true, self: conversationId }) };
  },
};

export const boardAdd: Tool = {
  name: 'board_add',
  description:
    'Add tasks to the task board, at the bottom of their column. Put a task in "ready" when it is clear and can be picked up by another agent as it stands (the user or auto-start starts it in a new chat); keep it in "backlog" while it still needs deciding. ' +
    'Write each task so an agent that never saw this chat can do it: a short imperative title and notes with the context, files, constraints and how to tell it is done.',
  parameters: {
    type: 'object',
    properties: {
      tasks: {
        type: 'array',
        description: 'The tasks to add, in order.',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Short imperative, e.g. "Add the settings toggle".' },
            notes: { type: 'string', description: 'Context and acceptance criteria for whoever picks it up.' },
            column: { type: 'string', enum: COLUMN_IDS, description: `Where it goes: ${COLUMN_HELP}. Default backlog.` },
            model: { type: 'string', description: `The model the chat started on it uses. Only when the user asks for one. ${MODEL_HELP} Default: the model picked when it starts.` },
          },
          required: ['title'],
        },
      },
    },
    required: ['tasks'],
  },
  async run(input, { conversationId, agent }) {
    const list: unknown[] = Array.isArray(input.tasks) ? input.tasks : input.title ? [input] : [];
    if (!list.length) throw new Error('Pass the tasks as "tasks": [{ "title": "...", "notes": "...", "column": "ready" }].');
    if (list.length > MAX_ADD) throw new Error(`Add at most ${MAX_ADD} tasks at a time.`);
    const key = boardKeyOf(conversationId);
    const boards = useBoards.getState();
    const added: string[] = [];
    for (const item of list) {
      const t = (item && typeof item === 'object' ? item : { title: item }) as Record<string, unknown>;
      const title = text(t.title).slice(0, MAX_TITLE);
      if (!title) continue;
      const column = columnOf(t.column, 'backlog')!;
      const model = modelOf(t.model);
      const id = boards.addTask(key, { title, notes: text(t.notes).slice(0, MAX_NOTES), model, column, by: 'agent', from: agent ? undefined : conversationId });
      added.push(`[${shortId(id)}] ${title} → ${columnTitle(column)}${model ? ` (model: ${modelKey(model)})` : ''}`);
    }
    if (!added.length) throw new Error('Every task needs a title.');
    return { output: `Added ${added.length} task${added.length > 1 ? 's' : ''}:\n${added.join('\n')}` };
  },
};

export const boardUpdate: Tool = {
  name: 'board_update',
  description:
    'Change a task on the task board: rename it, rewrite its notes, set the model it starts with, or move it to another column or position. A chat working on a card moves only its own card unless the user asks otherwise; when it finishes, its card goes to Review by itself.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The task\u2019s id from board_view.' },
      title: { type: 'string', description: 'A new title.' },
      notes: { type: 'string', description: 'New notes, replacing the old ones; an empty string clears them.' },
      column: { type: 'string', enum: COLUMN_IDS, description: `Move it to this column: ${COLUMN_HELP}.` },
      position: { type: 'integer', description: 'Its place in the column, from 0 at the top. Default: the bottom when moving to another column, unchanged otherwise.' },
      model: { type: 'string', description: `The model the chat started on it uses. ${MODEL_HELP} An empty string clears it (the model picked when it starts).` },
    },
    required: ['id'],
  },
  async run(input, { conversationId }) {
    const key = boardKeyOf(conversationId);
    const task = taskOrThrow(key, input.id);
    const boards = useBoards.getState();
    const title = text(input.title).slice(0, MAX_TITLE);
    const changes: string[] = [];
    if (typeof input.model === 'string') {
      const model = modelOf(input.model);
      boards.updateTask(key, task.id, { model });
      changes.push(model ? `model set to ${modelKey(model)}` : 'model cleared');
    }
    if (title || typeof input.notes === 'string') {
      boards.updateTask(key, task.id, {
        ...(title ? { title } : {}),
        ...(typeof input.notes === 'string' ? { notes: text(input.notes).slice(0, MAX_NOTES) } : {}),
      });
      if (title) changes.push(`renamed to "${title}"`);
      if (typeof input.notes === 'string') changes.push(input.notes.trim() ? 'notes updated' : 'notes cleared');
    }
    const column = columnOf(input.column);
    const position = typeof input.position === 'number' && Number.isFinite(input.position) ? Math.max(0, Math.floor(input.position)) : undefined;
    if (column || position !== undefined) {
      const to = column ?? task.column;
      const index = position ?? (to === task.column ? columnTasks(useBoards.getState().boards[key], to).findIndex((t) => t.id === task.id) : undefined);
      boards.moveTask(key, task.id, to, index);
      changes.push(`moved to ${columnTitle(to)}${position !== undefined ? ` at position ${position}` : ''}`);
    }
    if (!changes.length) throw new Error('Nothing to change: pass a title, notes, model, column or position.');
    return { output: `Task [${shortId(task.id)}] ${changes.join(', ')}.` };
  },
};

export const boardDelete: Tool = {
  name: 'board_delete',
  description: 'Delete tasks from the task board for good. Prefer moving finished work to Done; delete tasks that are duplicates, mistaken or that the user no longer wants.',
  parameters: {
    type: 'object',
    properties: {
      ids: { type: 'array', items: { type: 'string' }, description: 'The ids of the tasks to delete, from board_view.' },
    },
    required: ['ids'],
  },
  async run(input, { conversationId }) {
    const key = boardKeyOf(conversationId);
    const refs: unknown[] = Array.isArray(input.ids) ? input.ids : input.id ? [input.id] : [];
    if (!refs.length) throw new Error('Pass the ids to delete as "ids".');
    const tasks = refs.map((r) => taskOrThrow(key, r));
    for (const t of tasks) useBoards.getState().deleteTask(key, t.id);
    return { output: `Deleted ${tasks.map((t) => `[${shortId(t.id)}] ${t.title}`).join(', ')}.` };
  },
};

export const boardStart: Tool = {
  name: 'board_start',
  description:
    'Start a task from the task board in a new chat of its own, where another agent works on it with the task as its goal, as the user\u2019s Start button does. The card moves to In progress, then to Review when that chat is done. ' +
    'Use it to delegate independent work that needs no back-and-forth with you; it runs on its own and is not reported back to this chat (check the board later). The task should be in Backlog or Ready.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The task\u2019s id from board_view.' },
      model: { type: 'string', description: `Run it on this model instead of the card\u2019s own (or, without one, yours). Only when the user asks for one. ${MODEL_HELP}` },
    },
    required: ['id'],
  },
  async run(input, { conversationId }) {
    const key = boardKeyOf(conversationId);
    const task = taskOrThrow(key, input.id);
    const model = modelOf(input.model);
    if (task.column === 'done' || task.column === 'review') throw new Error(`That task is in ${columnTitle(task.column)}; move it back to Ready first if it needs more work.`);
    const c = useChats.getState().conversations[conversationId];
    const chatId = startBoardTask(key, task.id, model, c ? { endpointId: c.endpointId, model: c.model } : undefined);
    const started = useChats.getState().conversations[chatId];
    const title = started?.title ?? task.title;
    const on = started ? ` on ${modelKey({ endpointId: started.endpointId, model: started.model })}` : '';
    return { output: `Started [${shortId(task.id)}] ${task.title} in a new chat ("${title}")${on}. Its card is In progress and moves to Review when that chat is done.` };
  },
};

export const BOARD_TOOLS: Tool[] = [boardView, boardAdd, boardUpdate, boardDelete, boardStart];
