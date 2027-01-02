import { useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { Platform, StyleSheet, View } from 'react-native';
import { WorkflowPanel } from '@/components/WorkflowPanel';
import { useTheme } from '@/lib/theme';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';

/**
 * Workflows on a page of their own (see components/WorkflowPanel): the runs saved so far and what
 * each step did, opened from the sidebar or from a reply's run link. The desktop's workbench shows
 * the same in its Workflows tab beside the chat.
 */
export default function WorkflowsScreen() {
  const { colors } = useTheme();
  // An iPhone's header is see-through (see AppRoot), and the editor's canvas has to start below it.
  const header = useHeaderHeight();
  const { runId, chatId, projectId, workflowId } = useLocalSearchParams<{
    runId?: string;
    chatId?: string;
    projectId?: string;
    workflowId?: string;
  }>();
  // Without a chat or project in the link, the ones on screen: their runs come first.
  const onScreen = useUI((s) => s.currentId);
  const newChatProject = useUI((s) => s.newChatProjectId);
  const chatProject = useChats((s) => (onScreen ? s.conversations[onScreen]?.projectId : undefined));
  // The sidebar page can switch projects; only a chat link should lock it to a chat.
  const chat = chatId || undefined;
  const project = projectId || chatProject || newChatProject || undefined;
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }, Platform.OS === 'ios' && { paddingTop: header }]}>
      {/* Opened again for another run or workflow, it starts over on that one. */}
      <WorkflowPanel
        key={`${chat ?? ''}:${project ?? ''}:${runId ?? ''}:${workflowId ?? ''}`}
        chatId={chat}
        projectId={project}
        runId={runId}
        workflowId={workflowId}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, minWidth: 0, minHeight: 0 },
});
