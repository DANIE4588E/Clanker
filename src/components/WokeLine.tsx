import Feather from '@expo/vector-icons/Feather';
import { memo, useMemo, useState, type ComponentProps } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AgentEventKind } from '@/lib/agent/core';
import { wokeHeading } from '@/lib/agent/woke';
import { useTheme } from '@/lib/theme';
import { useSelectable } from './SelectionArea';

const ICONS: Record<AgentEventKind, ComponentProps<typeof Feather>['name']> = {
  check: 'eye',
  manual: 'eye',
  brief: 'sun',
  followup: 'clock',
  clanker: 'activity',
  message: 'message-circle',
  answer: 'corner-down-right',
};

/** Heads each thing the always-on agent did or said by itself: what woke it and when, the rest on a tap. */
export const WokeLine = memo(function WokeLine({ text, time }: { text: string; time: string }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const selectable = useSelectable();
  const { kind, label, about, detail } = useMemo(() => wokeHeading(text), [text]);
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => setOpen(!open)}
        disabled={!detail}
        accessibilityRole={detail ? 'button' : 'text'}
        accessibilityLabel={[label, about, time].filter(Boolean).join(', ')}
        accessibilityState={detail ? { expanded: open } : undefined}
        style={({ pressed }) => [styles.line, pressed && { opacity: 0.6 }]}
      >
        <Feather name={ICONS[kind]} size={14} color={colors.textSecondary} />
        <Text numberOfLines={1} style={[styles.label, { color: colors.textSecondary }]}>
          {label}
        </Text>
        {!!about && (
          <Text numberOfLines={1} style={[styles.about, { color: colors.textTertiary }]}>
            {about}
          </Text>
        )}
        {!!detail && <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textTertiary} />}
        <View style={[styles.rule, { backgroundColor: colors.border }]} />
        <Text style={[styles.time, { color: colors.textTertiary }]}>{time}</Text>
      </Pressable>
      {open && !!detail && (
        <Text selectable={selectable} style={[styles.detail, { color: colors.textSecondary, backgroundColor: colors.surface }]}>
          {detail}
        </Text>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, marginTop: 10, marginBottom: 2, gap: 6 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 32 },
  label: { fontSize: 13, fontWeight: '600', flexShrink: 0 },
  about: { fontSize: 13, flexShrink: 1 },
  rule: { flex: 1, minWidth: 12, height: StyleSheet.hairlineWidth, marginHorizontal: 5 },
  time: { fontSize: 12, fontVariant: ['tabular-nums'] },
  detail: { fontSize: 13, lineHeight: 19, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, overflow: 'hidden' },
});
