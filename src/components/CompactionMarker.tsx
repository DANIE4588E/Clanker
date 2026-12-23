import Feather from '@expo/vector-icons/Feather';
import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { COMPACT_HEADER, compactionAt, compressionsDuring, compressionTimes, formatTokens, tokensOf } from '@/lib/context';
import * as Haptics from '@/lib/haptics';
import { useTheme } from '@/lib/theme';
import { useChats } from '@/store/chats';
import { Markdown } from './Markdown';

/** A quiet line across the chat that opens to show `children`. */
function Marker({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.container}>
      <Pressable
        onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          setOpen(!open);
        }}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${open ? 'Hide' : 'Show'} ${hint}`}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.5 }]}
      >
        <View style={[styles.rule, { backgroundColor: colors.border }]} />
        <Feather name="minimize-2" size={13} color={colors.textTertiary} />
        <Text numberOfLines={1} style={[styles.label, { color: colors.textTertiary }]}>
          {label}
        </Text>
        <Feather
          name="chevron-down"
          size={13}
          color={colors.textTertiary}
          style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
        />
        <View style={[styles.rule, { backgroundColor: colors.border }]} />
      </Pressable>
      {open && <View style={[styles.summary, { backgroundColor: colors.surface, borderColor: colors.border }]}>{children}</View>}
    </View>
  );
}

/**
 * A quiet line under the message where /compact summarised the chat: everything up to it reaches
 * the model only as the summary, which opens below the line.
 */
export function CompactionMarker({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const { colors } = useTheme();
  const block = useChats((s) => compactionAt(s.conversations[conversationId]?.compressions, messageId));
  if (!block) return null;

  const summary = block.summary.startsWith(COMPACT_HEADER) ? block.summary.slice(COMPACT_HEADER.length).trim() : block.summary;
  const sizes = `${formatTokens(block.compacted ?? 0)} → ${formatTokens(tokensOf(block.summary))} tokens`;
  return (
    <Marker label={`Compacted · ${sizes}`} hint="the summary">
      <Text style={[styles.note, { color: colors.textTertiary }]}>
        From here on, the model sees the conversation above as this summary.
      </Text>
      <Markdown value={summary} />
    </Marker>
  );
}

/**
 * The same line under a reply during which earlier history was compressed, by the app as the context
 * filled up or by the model itself. It shows while the reply is still being written.
 */
export function CompressionMarker({ conversationId, messageId }: { conversationId: string; messageId: string }) {
  const { colors } = useTheme();
  const blocks = useChats(useShallow((s) => compressionsDuring(s.conversations[conversationId]?.compressions, messageId)));
  if (!blocks.length) return null;

  const times = compressionTimes(blocks);
  const what =
    times > 1 ? `Compressed ${times} times` : blocks[0].auto ? 'Compressed automatically' : 'Compressed by the model';
  const saved = blocks.reduce((n, b) => n + (b.saved ?? 0), 0);
  return (
    <Marker label={saved ? `${what} · ~${formatTokens(saved)} tokens freed` : what} hint={blocks.length > 1 ? 'the summaries' : 'the summary'}>
      <Text style={[styles.note, { color: colors.textTertiary }]}>
        The model sees part of the earlier conversation in short form. Your messages here are unchanged.
      </Text>
      {blocks.map((b) => (
        <Markdown key={b.id} value={b.summary} />
      ))}
    </Marker>
  );
}

const styles = StyleSheet.create({
  container: { paddingHorizontal: 16, marginVertical: 8, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth },
  label: { flexShrink: 1, fontSize: 13, fontVariant: ['tabular-nums'] },
  summary: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, gap: 6 },
  note: { fontSize: 13 },
});
