import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useTheme } from '@/lib/theme';
import { useWorkbench } from '@/store/workbench';

/**
 * A workflow run a reply mentions (see lib/workflows): a button that opens that run in the
 * workbench's Workflows tab, or on the Workflows page when its chat's workbench isn't the one on
 * screen.
 */
export function WorkflowLink({ runId, chatId, label }: { runId: string; chatId: string; label: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open the workflow run ${label}`}
      onPress={() => openWorkflowRun(runId, chatId)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.button,
        { borderColor: colors.border },
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <Feather name="activity" size={13} color={colors.textSecondary} />
      <Text numberOfLines={1} style={[styles.text, { color: colors.text }]}>
        {label}
      </Text>
      <Feather name="chevron-right" size={13} color={colors.textTertiary} />
    </Pressable>
  );
}

/**
 * Show one workflow run: in the Workflows tab when `chatId`'s workbench is the one on screen (which
 * opens the sidebar to show it), and on the Workflows page otherwise, as a reply's subagent row
 * does with its chat's agents (see components/Subagents).
 */
export function openWorkflowRun(runId: string, chatId: string) {
  const wb = useWorkbench.getState();
  if (wb.key === `chat:${chatId}`) {
    wb.openTab({ kind: 'workflows', runId });
    return;
  }
  router.push({ pathname: '/workflows', params: { runId, chatId } });
}

/** Shows a run from anywhere, such as a notification: a page on top when others cover the chat. */
export function showWorkflowRun(runId: string, chatId?: string) {
  if (chatId && !router.canDismiss()) return openWorkflowRun(runId, chatId);
  router.push({ pathname: '/workflows', params: { runId, ...(chatId ? { chatId } : {}) } });
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minHeight: 36,
  },
  text: { fontSize: 13.5, fontWeight: '500', flexShrink: 1 },
});
