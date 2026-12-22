import Feather from '@expo/vector-icons/Feather';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { waitingCalls } from '@/lib/chatIndex';
import { fonts, useTheme } from '@/lib/theme';
import { answerQuestions, questionsOf } from '@/lib/tools/ask';
import { approvePlan } from '@/lib/tools/plan';
import { useChats } from '@/store/chats';
import { ApprovalActions } from './ToolCall';

const ROW = 44;

/**
 * What the reply is held up on the user for, answered from the top of the message box itself: the ask
 * is part of the input you are already looking at, so it stays visible when compact reply detail folds
 * the call away. One row per waiting call, answers as bare text on the right, hairline between rows.
 *
 * A command gives its three answers; a plan gives Approve; a single question with choices gives those
 * choices, which go off with the tap. Anything wider (several questions, an open answer) is answered
 * on the card in the reply, which this row does not replace.
 */
export function NeedsYouStrip({ conversationId }: { conversationId?: string | null }) {
  const { colors } = useTheme();
  const messages = useChats((s) => (conversationId ? s.conversations[conversationId]?.messages : undefined));
  const needs = useMemo(() => waitingCalls(messages ?? []), [messages]);
  if (!needs.length) return null;
  const divider = { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.chromeBorder };
  return (
    <View style={[styles.strip, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.chromeBorder }]}>
      {needs.map(({ kind, part, from }, i) => {
        const questions = kind === 'ask' ? questionsOf(part.input) : [];
        // A lone question with choices is answered by tapping one, same as on the card in the reply.
        const instant = questions.length === 1 && !questions[0].multiSelect && questions[0].options.length > 0;
        const command = typeof part.input.command === 'string' ? part.input.command : '';
        const tint = kind === 'confirm' ? colors.danger : colors.accentText;
        const head =
          kind === 'confirm' ? `${part.approval?.what ? 'Allow this?' : 'Run this command?'}${from ? ` (${from})` : ''}` : kind === 'ask' ? (questions.length > 1 ? 'Answer the questions' : 'Answer the question') : 'Approve the plan';
        const detail =
          kind === 'confirm' ? part.approval?.what || command || part.approval?.reason || '' : kind === 'ask' ? questions.map((q) => q.question).join(' · ') : String(part.input.title ?? '');
        return (
          <View key={part.approval?.id ?? part.id} style={[styles.row, i > 0 ? divider : null]}>
            <View style={styles.main} accessibilityRole="summary" accessibilityLabel={`${head}. ${detail}`}>
              <Feather name={kind === 'confirm' ? 'alert-circle' : kind === 'ask' ? 'help-circle' : 'map'} size={16} color={tint} />
              <Text numberOfLines={1} style={[styles.head, styles.fill, { color: colors.text }]}>
                {head}
                {!!detail && (
                  <Text style={[kind === 'confirm' ? styles.mono : styles.plain, { color: colors.textSecondary }]}>
                    {'  '}
                    {detail}
                  </Text>
                )}
              </Text>
            </View>
            {kind === 'confirm' && <ApprovalActions part={part} />}
            {kind === 'plan' && (
              <Pressable onPress={() => approvePlan(part.id)} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.action, pressed && { opacity: 0.5 }]}>
                <Text style={[styles.actionText, { color: colors.accentText }]}>Approve</Text>
              </Pressable>
            )}
            {kind === 'ask' &&
              instant &&
              questions[0].options.map((o) => (
                <Pressable
                  key={o.label}
                  onPress={() => answerQuestions(part.id, [o.label])}
                  accessibilityRole="button"
                  accessibilityHint={o.description}
                  hitSlop={8}
                  style={({ pressed }) => [styles.action, pressed && { opacity: 0.5 }]}
                >
                  <Text style={[styles.actionText, { color: colors.accentText }]}>{o.label}</Text>
                </Pressable>
              ))}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {},
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', minHeight: ROW, paddingVertical: 6, paddingLeft: 16, paddingRight: 10, gap: 4 },
  main: { flex: 1, flexBasis: 220, flexDirection: 'row', alignItems: 'center', gap: 10 },
  fill: { flex: 1 },
  head: { fontSize: 14.5, fontWeight: '500' },
  mono: { fontFamily: fonts.mono, fontSize: 12.5, fontWeight: '400' },
  plain: { fontSize: 13.5, fontWeight: '400' },
  action: { paddingHorizontal: 8, paddingVertical: 6 },
  actionText: { fontSize: 13, fontWeight: '600' },
});
