import { useEffect, useState } from 'react';
import { painted } from '@/lib/paint';
import { messageCount, unloadedSummary, useChats } from '@/store/chats';

/** A chat this short, already in memory, is drawn as fast as a placeholder for it would be. */
const SHORT = 2;

/**
 * Whether the chat has nothing worth waiting for: it's a new one, or one just started by sending a
 * message, which must stay on screen rather than give way to a placeholder. Never reads its file.
 */
function opensAtOnce(id: string | null): boolean {
  const c = id ? useChats.getState().conversations[id] : undefined;
  if (!c) return true;
  const count = messageCount(c);
  return count === 0 || (count <= SHORT && !unloadedSummary(c));
}

/**
 * False from when a chat is opened until the screen without its messages has been painted. Reading
 * a chat's messages can read its file there and then, and drawing them takes longer still, with
 * nothing on screen changing meanwhile. So until this is true, show a placeholder (ChatSkeleton)
 * and go only by what the chat list knows of the chat (messageCount, isWorking and its listed fields).
 */
export function useChatReady(id: string | null): boolean {
  const [readyId, setReadyId] = useState<string | null>(null);
  const ready = readyId === id;
  // Decided once, as the chat opens: one that grows later doesn't go back to a placeholder.
  if (!ready && opensAtOnce(id)) setReadyId(id);
  useEffect(() => {
    if (ready) return;
    let current = true;
    void painted().then(() => {
      // Another chat was picked meanwhile: this one is never read.
      if (current) setReadyId(id);
    });
    return () => {
      current = false;
    };
  }, [id, ready]);
  return ready;
}
