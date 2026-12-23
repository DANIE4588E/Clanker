import { useChats, type Conversation } from '@/store/chats';
import type { Schedule } from '@/store/schedules';

/** Chats a schedule can write into; hosted chats must also run on their owning device. */
export const acceptsSchedule = (c: Conversation) => !c.remote && c.agent?.role !== 'run' && (c.backendId ?? 'local') === 'local';

/**
 * The chat to continue, if any. A chosen existing chat is never silently replaced: it may be deleted,
 * not synced to this device yet, or moved to a different project. Legacy "same" schedules can still
 * create their own chat again when theirs is gone.
 */
export function destinationChat(s: Pick<Schedule, 'target' | 'chatId' | 'projectId'>): Conversation | undefined {
  if (s.target === 'new') return undefined;
  const chat = s.chatId ? useChats.getState().conversations[s.chatId] : undefined;
  if (s.target === 'existing') {
    if (!chat) throw new Error('The destination chat isn’t on this device: it was deleted, or hasn’t synced yet. Choose another existing chat in the schedule.');
    if (chat.projectId !== s.projectId) throw new Error('The destination chat belongs to a different project. Edit the schedule to choose its project and chat again.');
  }
  if (chat && !acceptsSchedule(chat)) throw new Error('Choose a Clanker chat, not a remote-provider chat, for this schedule.');
  return chat;
}
