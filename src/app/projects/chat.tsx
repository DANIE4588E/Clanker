import { router, useLocalSearchParams } from 'expo-router';
import { isDesktop } from '@/platform/desktop';
import { Opening } from '@/components/Opening';
import { ChatScreen } from '@/components/ChatScreen';
import { useChatLayer } from '@/lib/useChatLayer';

/** A chat in a project (`chat` unset: a new one), over the project page; back returns to it. */
export default function ProjectChatScreen() {
  const { project, chat } = useLocalSearchParams<{ project: string; chat?: string }>();
  useChatLayer({ currentId: chat || null, newChatProjectId: chat ? null : project });
  return (
    <Opening label="Opening chat…" immediate={!chat && isDesktop()}>
      <ChatScreen onBack={() => router.back()} />
    </Opening>
  );
}
