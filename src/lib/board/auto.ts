import { isWebClient } from '@/platform/desktop';
import { startTask } from '@/lib/chat';
import { columnTasks, DEFAULT_MAX_RUNNING, useBoards } from '@/store/boards';
import { useChats } from '@/store/chats';
import { selfDeviceId } from '@/store/devices';
import { watchBoardChats } from './index';

/**
 * Auto-start: a board with it on has the device that turned it on start its Ready tasks, top first,
 * each in a chat of its own, while fewer than its limit are in progress. One device per board, so two
 * never start the same task.
 */

let soon: ReturnType<typeof setTimeout> | undefined;
let started = false;

function tick() {
  soon = undefined;
  const self = selfDeviceId();
  const chats = useChats.getState().conversations;
  for (const [key, board] of Object.entries(useBoards.getState().boards)) {
    if (board.autoStart !== self) continue;
    const max = board.maxRunning ?? DEFAULT_MAX_RUNNING;
    let running = columnTasks(board, 'progress').filter((t) => t.chatId && chats[t.chatId]).length;
    for (const task of columnTasks(board, 'ready')) {
      if (running >= max) break;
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
