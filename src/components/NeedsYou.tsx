import Feather from '@expo/vector-icons/Feather';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { waitingCalls } from '@/lib/chatIndex';
import { fonts, useTheme } from '@/lib/theme';
import { approvePlan } from '@/lib/tools/plan';
import { useChats } from '@/store/chats';
import { ApprovalActions } from './ToolCall';

const ROW = 44;

/**
 * The commands and plans the reply is held up on, answered from the top of the message box itself.
 * One row per waiting call, answers as bare text on the right, hairline between rows: a command gives
 * its three answers, a plan gives Approve. Questions are left to their card in the reply, which always
 * shows and has the same choices.
 */
export function NeedsYouStrip({ conversationId }: { conversationId?: string | null }) {
  const { colors } = useTheme();
  const messages = useChats((s) => (conversationId ? s.conversations[conversationId]?.messages : undefined));
  const needs = useMemo(() => waitingCalls(messages ?? []).filter((w) => w.kind !== 'ask'), [messages]);
  if (!needs.length) return null;
  const divider = { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.chromeBorder };
  return (
    <View style={[styles.strip, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.chromeBorder }]}>
      {needs.map(({ kind, part, from }, i) => {
        const command = typeof part.input.command === 'string' ? part.input.command : '';
        const tint = kind === 'confirm' ? colors.danger : colors.accentText;
        const head =
          kind === 'confirm' ? `${part.approval?.what ? 'Allow this?' : 'Run this command?'}${from ? ` (${from})` : ''}` : 'Approve the plan';
        const detail =
          kind === 'confirm' ? part.approval?.what || command || part.approval?.reason || '' : String(part.input.title ?? '');
        return (
          <View key={part.approval?.id ?? part.id} style={[styles.row, i > 0 ? divider : null]}>
            <View style={styles.main} accessibilityRole="summary" accessibilityLabel={`${head}. ${detail}`}>
              <Feather name={kind === 'confirm' ? 'alert-circle' : 'map'} size={16} color={tint} />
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
