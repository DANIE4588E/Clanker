import Feather from '@expo/vector-icons/Feather';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import { chatWaiting, isWorking, type Conversation } from '@/store/chats';

/** The sidebar and project list use the same indicator and screen-reader description. */
export function chatRowStatus(chat: Conversation, away: boolean) {
  if (!away && isWorking(chat)) return chatWaiting(chat) ?? 'working';
  return chat.unread ? 'unread' : undefined;
}

type Status = ReturnType<typeof chatRowStatus>;

const labels = {
  working: 'Working',
  ask: 'Has a question for you',
  plan: 'Plan waiting for approval',
  confirm: 'Command waiting for approval',
  unread: 'Unread reply',
};

export function chatRowLabel(status: Status, title: string, detail?: string) {
  return status ? [title, detail, labels[status]].filter(Boolean).join(', ') : undefined;
}

export function ChatRowStatus({ status }: { status: Status }) {
  const { colors } = useTheme();
  if (!status) return null;
  return (
    <View style={styles.status}>
      {status === 'working' ? (
        <ActivityIndicator size="small" color={colors.textSecondary} accessibilityLabel={labels[status]} />
      ) : status === 'unread' ? (
        <View style={[styles.unreadDot, { backgroundColor: colors.accentText }]} />
      ) : (
        <Feather name={status === 'ask' ? 'help-circle' : 'map'} size={16} color={colors.accentText} accessibilityLabel={labels[status]} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  status: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  unreadDot: { width: 8, height: 8, borderRadius: 4 },
});
