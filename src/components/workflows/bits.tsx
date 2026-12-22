import Feather from '@expo/vector-icons/Feather';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import type { Colors } from '@/lib/theme';
import { useTheme } from '@/lib/theme';
import type { StepKind } from '@/lib/workflows/types';
import type { RunTone } from './model';
import type { MenuIcon } from '@/components/ContextMenu';

/** Small shared pieces for the workflow editor's surfaces. */

type IconName = keyof typeof Feather.glyphMap;

export const KIND_META: Record<StepKind, { icon: IconName; color: (c: Colors) => string; blurb: string }> = {
  agent: { icon: 'cpu', color: (c) => c.accentText, blurb: 'Runs a prompt with tools' },
  shell: { icon: 'terminal', color: (c) => c.link, blurb: 'A PowerShell or POSIX shell script' },
  python: { icon: 'code', color: (c) => c.link, blurb: 'A Python script' },
  javascript: { icon: 'code', color: (c) => c.link, blurb: 'A JavaScript script' },
  condition: { icon: 'git-branch', color: (c) => c.success, blurb: 'Branches on true or false' },
  join: { icon: 'git-merge', color: (c) => c.textTertiary, blurb: 'Waits for the branches to meet' },
  loop: { icon: 'repeat', color: (c) => c.accentText, blurb: 'Repeats its own inner graph' },
  workflow: { icon: 'activity', color: (c) => c.accentText, blurb: 'Runs another saved workflow' },
};

export function StepKindIcon({ kind, size = 16 }: { kind: StepKind; size?: number }) {
  const { colors } = useTheme();
  return <Feather name={KIND_META[kind].icon} size={size} color={KIND_META[kind].color(colors)} />;
}

export function runToneColor(tone: RunTone, c: Colors): string {
  switch (tone) {
    case 'running':
      return c.accentText;
    case 'done':
      return c.success;
    case 'skipped':
      return c.textTertiary;
    case 'error':
      return c.danger;
    case 'stopped':
      return c.findCurrent;
    default:
      return c.textTertiary;
  }
}

const RUN_TONE_ICON: Record<RunTone, IconName> = {
  running: 'play',
  done: 'check-circle',
  skipped: 'slash',
  error: 'alert-circle',
  stopped: 'square',
  idle: 'circle',
};

export function RunToneIcon({ tone, size = 14 }: { tone: RunTone; size?: number }) {
  const { colors } = useTheme();
  return <Feather name={RUN_TONE_ICON[tone]} size={size} color={runToneColor(tone, colors)} />;
}

/** A bare round icon button for toolbars and row ends. */
export const IconBtn = memo(function IconBtn({
  icon,
  label,
  onPress,
  disabled,
  danger,
  size = 32,
  glyph,
}: {
  icon: MenuIcon;
  label: string;
  onPress?: () => void;
  disabled?: boolean;
  danger?: boolean;
  size?: number;
  glyph?: number;
}) {
  const { colors } = useTheme();
  const tint = danger ? colors.danger : colors.textSecondary;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress || disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress || !!disabled }}
      style={({ pressed }) => [styles.iconBtn, { width: size, height: size, borderRadius: size / 2 }, pressed && { backgroundColor: colors.surfaceHover }, !onPress && { opacity: 0.35 }]}
    >
      {'feather' in icon ? <Feather name={icon.feather} size={glyph ?? size * 0.47} color={tint} /> : null}
    </Pressable>
  );
});

/** A pill button in the graph toolbar: icon plus label, highlighted while it is the active mode. */
export const ToolBtn = memo(function ToolBtn({
  icon,
  label,
  onPress,
  selected,
  disabled,
}: {
  icon?: MenuIcon;
  label: string;
  onPress?: () => void;
  selected?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress || disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled: !onPress || !!disabled }}
      style={({ pressed }) => [
        styles.tool,
        { borderColor: selected ? colors.text : colors.border, backgroundColor: selected ? colors.surface : pressed ? colors.surfaceHover : 'transparent' },
        !onPress && { opacity: 0.4 },
      ]}
    >
      {icon && 'feather' in icon ? <Feather name={icon.feather} size={14} color={colors.textSecondary} /> : null}
      <Text style={[styles.toolLabel, { color: colors.text }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
});

/** An amber caution strip, used for the parallel-writes warning. */
export function Caution({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.caution, { backgroundColor: colors.surface }]}>
      <Feather name="alert-triangle" size={16} color={colors.findCurrent} style={styles.cautionIcon} />
      <Text style={[styles.cautionText, { color: colors.textSecondary }]}>{text}</Text>
    </View>
  );
}

/** A caption under a control group. */
export function Hint({ text, style }: { text: string; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  return (
    <Text style={[styles.hint, { color: colors.textTertiary }, style]}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  iconBtn: { alignItems: 'center', justifyContent: 'center' },
  tool: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 30,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 11,
  },
  toolLabel: { fontSize: 13, fontWeight: '500' },
  caution: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 12, padding: 12 },
  cautionIcon: { marginTop: 1 },
  cautionText: { flex: 1, fontSize: 13, lineHeight: 18 },
  hint: { fontSize: 12.5, lineHeight: 17, marginTop: 6 },
});
