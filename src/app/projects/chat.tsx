import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomInset } from '@/components/tabFrameContext';
import { isDesktop } from '@/platform/desktop';
import { Opening } from '@/components/Opening';
import { ChatScreen } from '@/components/ChatScreen';
import { ChatSkeleton } from '@/components/ChatSkeleton';
import { useTheme } from '@/lib/theme';
import { useChatLayer } from '@/lib/useChatLayer';
import { messageCount, useChats } from '@/store/chats';

/** A chat in a project (`chat` unset: a new one), over the project page; back returns to it. */
export default function ProjectChatScreen() {
  const { project, chat } = useLocalSearchParams<{ project: string; chat?: string }>();
  useChatLayer({ currentId: chat || null, newChatProjectId: chat ? null : project });
  return (
    // The chat screen shows its own placeholder until the messages are in (see lib/useChatReady). On a
    // phone, a lighter one comes before it, so the page starts sliding in without waiting for the composer.
    <Opening label="Opening chat…" immediate={isDesktop()} placeholder={<Placeholder chatId={chat} />}>
      <ChatScreen onBack={() => router.back()} startsNew={!chat} />
    </Opening>
  );
}

/** The page before the chat screen is built: nothing for a new chat, which has no messages to come. */
function Placeholder({ chatId }: { chatId?: string }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomInset();
  const count = useChats((s) => (chatId && s.conversations[chatId] ? messageCount(s.conversations[chatId]) : 0));
  return (
    // Clear of where the header and the composer will be.
    <View style={[styles.page, { backgroundColor: colors.background, paddingTop: insets.top + 60, paddingBottom: bottomInset + 72 }]}>
      {count > 0 && <ChatSkeleton count={count} />}
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1 } });
