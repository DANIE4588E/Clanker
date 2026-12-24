import { ChatDetailsView } from '@/components/ChatDetails';
import { useSideChatId } from '@/store/sideChats';

/** The workbench's Details tab: the context, cache and time of the chat on screen (see components/ChatDetails). */
export function DetailsTab({ visible }: { visible: boolean }) {
  const chatId = useSideChatId();
  // Built afresh for each chat, so a request picked in one doesn't carry over.
  return <ChatDetailsView key={chatId} conversationId={chatId} visible={visible} />;
}
