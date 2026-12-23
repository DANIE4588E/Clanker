import { useLayoutEffect } from 'react';
import { isDialogPath } from '@/lib/layout';
import { useUI } from '@/store/ui';
import { useChats } from '@/store/chats';
import { useWorkbench } from '@/store/workbench';

/** The screens the workbench shows beside: the chat (new or open) and a project's page and chats. */
export const isWorkbenchPath = (path: string) => path === '/' || /^\/projects\/(?!(edit|instructions)$)[^/]+$/.test(path);

/**
 * Which chat's workbench belongs beside the screen: an open chat's own; a project page's own; and
 * for a chat not yet started, one for new chats (in that project, or outside any).
 */
function boardKey(path: string, currentId: string | null, projectId: string | null) {
  if (currentId) return `chat:${currentId}`;
  if (projectId) return path === '/projects/chat' ? `new:project:${projectId}` : `project:${projectId}`;
  return 'new';
}

/** How soon after it was made a chat counts as the new chat that was on screen, getting its workbench. */
const JUST_STARTED_MS = 30_000;

/**
 * Shows the workbench of the chat on screen, once the screen is a chat's or a project's. With
 * `keepOpen` it stays open from chat to chat while a tab is pinned: for a sidebar beside the chat,
 * not one that covers it.
 */
export function useBoardForScreen(path: string, keepOpen = false) {
  const currentId = useUI((s) => s.currentId);
  const projectId = useUI((s) => s.newChatProjectId);
  const key = boardKey(path, currentId, projectId);
  const onScreen = isWorkbenchPath(path) && !isDialogPath(path);
  // Before paint, so the last chat's tabs never flash beside the next one.
  useLayoutEffect(() => {
    if (!onScreen) return;
    const wb = useWorkbench.getState();
    if (wb.key === key) return;
    // A new chat that just got its id (its first message sent) keeps what was opened for it.
    const born = currentId ? useChats.getState().conversations[currentId]?.createdAt : undefined;
    wb.show(key, wb.key.startsWith('new') && born !== undefined && Date.now() - born < JUST_STARTED_MS, keepOpen);
  }, [key, onScreen, currentId, keepOpen]);
}
