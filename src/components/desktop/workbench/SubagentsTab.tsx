import { StyleSheet, Text, View } from 'react-native';
import { SubagentsView } from '@/components/Subagents';
import { useTheme } from '@/lib/theme';
import { useChats } from '@/store/chats';
import { useSideChatId } from '@/store/sideChats';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';
import { TOOLBAR } from './shared';

/**
 * The workbench's Subagents tab: every subagent the chat on screen started, live, and what each
 * did in full (see components/Subagents). The agent shown is kept on the tab, so a reply's
 * "Watch it work" opens it here.
 */
export function SubagentsTab({ tab }: { tab: WorkbenchTab }) {
  const { colors } = useTheme();
  const chatId = useSideChatId();
  const title = useChats((s) => (chatId ? s.conversations[chatId]?.title : undefined));
  return (
    <View style={styles.flex}>
      <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        <Text numberOfLines={1} style={[styles.about, { color: colors.textSecondary }]}>
          {chatId && title ? `Subagents of “${title}”` : 'Subagents'}
        </Text>
      </View>
      <SubagentsView conversationId={chatId} selected={tab.agent} onSelect={(agent) => useWorkbench.getState().updateTab(tab.id, { agent })} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, height: TOOLBAR, paddingLeft: 12, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  about: { flex: 1, fontSize: 12.5 },
});
