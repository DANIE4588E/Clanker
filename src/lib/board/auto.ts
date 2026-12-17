import { attachmentExists } from '@/lib/attachments';
import { isWebClient } from '@/platform/desktop';
import { startTask } from '@/lib/chat';
import { columnTasks, DEFAULT_MAX_RUNNING, useBoards, type Task } from '@/store/boards';
import { useChats } from '@/store/chats';
import { selfDeviceId } from '@/store/devices';
import { watchBoardChats } from './index';

/**
 * Auto-start: a board with it on has the device that turned it on start its Ready tasks, top first,
 * each in a chat of its own, while fewer than its limit are in progress. One device per board, so two
 * never start the same task.
 */

/** How long a task waits for images still on their way from the device it was made on, and how often it's looked at. */
const IMAGES_WAIT_MS = 2 * 60_000;
const IMAGES_CHECK_MS = 5_000;
/** When each task was first seen without all its images here. */
const waiting = new Map<string, number>();

/** Whether the task should wait for its images: a board syncs before the images on it. */
function imagesComing(task: Task) {
  if ((task.images ?? []).every((i) => attachmentExists(i.file))) {
    waiting.delete(task.id);
    return false;
  }
  const since = waiting.get(task.id) ?? Date.now();
  waiting.set(task.id, since);
  return Date.now() - since < IMAGES_WAIT_MS;
}

let soon: ReturnType<typeof setTimeout> | undefined;
let started = false;

function tick() {
  soon = undefined;
  let again = false;
  const self = selfDeviceId();
  const chats = useChats.getState().conversations;
  for (const [key, board] of Object.entries(useBoards.getState().boards)) {
    if (board.autoStart !== self) continue;
    const max = board.maxRunning ?? DEFAULT_MAX_RUNNING;
    let running = columnTasks(board, 'progress').filter((t) => t.chatId && chats[t.chatId]).length;
    for (const task of columnTasks(board, 'ready')) {
      if (running >= max) break;
      if (imagesComing(task)) {
        again = true;
        continue;
      }
      try {
        startTask(key, task.id);
        running++;
        if (board.autoError) useBoards.getState().setAutoError(key, undefined);
      } catch (e) {
        useBoards.getState().setAutoError(key, e instanceof Error ? e.message : String(e));
        break;
      }
    }
  }
  if (again) soon ??= setTimeout(tick, IMAGES_CHECK_MS);
}

/** Starts looking for Ready tasks to start, once the app has; not in the desktop app's web version. */
export function startBoards() {
  if (started || isWebClient()) return;
  started = true;
  watchBoardChats();
  const check = () => {
    if (soon) clearTimeout(soon);
    soon = setTimeout(tick, 1_000);
  };
  if (useBoards.persist.hasHydrated()) check();
  else useBoards.persist.onFinishHydration(check);
  useBoards.subscribe((s, prev) => s.boards !== prev.boards && check());
}
