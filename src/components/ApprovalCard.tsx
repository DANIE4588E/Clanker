import Feather from '@expo/vector-icons/Feather';
import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from '@/lib/haptics';
import { approveToolCall, denyToolCall } from '@/lib/permissions';
import type { ToolPart } from '@/lib/providers';
import { fonts, useTheme } from '@/lib/theme';
import { NestedScroll } from './NestedScroll';
import { useTextSelection } from './SelectionArea';

/**
 * A command waiting for the user's permission (Accept edits mode, see lib/permissions). Like a
 * question or a plan, it shows under the reply's work rather than in it, where folded steps would
 * hide it and leave the reply waiting on nothing the user can see. `onAnswer` takes the answer
 * instead, for one no reply waits on (see AgentCards), and resolves to whether it went through.
 */
function ApprovalCardInner({ part, from, onAnswer }: { part: ToolPart; from?: string; onAnswer?: (allow: boolean) => Promise<boolean> }) {
  const { colors } = useTheme();
  const textSelects = useTextSelection();
  const [sent, setSent] = useState(false);
  const approval = part.approval;
  if (!approval) return null;
  // A command to run, or what else is asked about, a click in the browser say.
  const other = !!approval.what;
  const command = approval.what ?? (typeof part.input.command === 'string' ? part.input.command : part.name);
  const id = approval.id ?? part.id;

  const answer = (run: () => void) => {
    if (sent) return;
    setSent(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    run();
  };

  const decide = (allow: boolean) =>
    answer(() => {
      if (onAnswer) void onAnswer(allow).then((ok) => !ok && setSent(false));
      else if (allow) approveToolCall(id, 'once');
      else denyToolCall(id);
    });

  return (
    <View style={[styles.card, { borderColor: colors.border }]} accessibilityLiveRegion="polite">
      <View style={styles.header}>
        <Feather name="shield" size={16} color={colors.textSecondary} />
        <Text style={[styles.title, { color: colors.text }]}>{other ? 'Allow this?' : 'Run this command?'}</Text>
      </View>
      {!!from && <Text style={[styles.reason, { color: colors.textSecondary }]}>Asked by the subagent “{from}”</Text>}
      <NestedScroll style={[styles.command, { backgroundColor: colors.surface }]} contentContainerStyle={styles.commandContent}>
        <Text selectable={textSelects} style={[styles.mono, { color: colors.text }]}>
          {command}
        </Text>
      </NestedScroll>
      <Text style={[styles.reason, { color: colors.textSecondary }]}>{approval.reason}</Text>
      <View style={styles.actions}>
        {!approval.once && (
          <Pressable
            onPress={() => answer(() => approveToolCall(id, 'always'))}
            disabled={sent}
            hitSlop={6}
            accessibilityRole="button"
            style={({ pressed }) => [styles.always, (sent || pressed) && { opacity: 0.5 }]}
          >
            <Text style={[styles.alwaysText, { color: colors.textSecondary }]}>Always allow “{approval.key}” in this chat</Text>
          </Pressable>
        )}
        <View style={styles.buttons}>
          <Pressable
            onPress={() => decide(false)}
            disabled={sent}
            accessibilityRole="button"
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              styles.button,
              { borderColor: colors.border },
              (pressed || hovered) && { backgroundColor: colors.surfaceHover },
              sent && { opacity: 0.5 },
            ]}
          >
            <Text style={[styles.buttonText, { color: colors.text }]}>{other ? 'Don’t allow' : 'Don’t run'}</Text>
          </Pressable>
          <Pressable
            onPress={() => decide(true)}
            disabled={sent}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: colors.sendBg, borderColor: colors.sendBg },
              (sent || pressed) && { opacity: 0.4 },
            ]}
          >
            <Text style={[styles.buttonText, { color: colors.sendFg }]}>{other ? 'Allow once' : 'Run once'}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export const ApprovalCard = memo(ApprovalCardInner);

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 10, marginVertical: 6 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600' },
  command: { maxHeight: 140, borderRadius: 12 },
  // The padding goes on the content: on the scroll view itself Android leaves it out of the scroll range.
  commandContent: { paddingHorizontal: 12, paddingVertical: 10 },
  mono: { fontFamily: fonts.mono, fontSize: 13, lineHeight: 19 },
  reason: { fontSize: 13, lineHeight: 18 },
  // "Always allow" sits left of the two answers, and takes a line of its own when there isn't room.
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  always: { paddingVertical: 8, flexShrink: 1 },
  alwaysText: { fontSize: 14, fontWeight: '500' },
  buttons: { flexDirection: 'row', gap: 10, marginLeft: 'auto' },
  button: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 18, paddingVertical: 9 },
  buttonText: { fontSize: 15, fontWeight: '600' },
});
