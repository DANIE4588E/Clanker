import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { fonts, useTheme, type Colors } from '@/lib/theme';
import type { FlowRun } from '@/lib/workflows/types';
import { formatDuration } from './model';

/**
 * The visual vocabulary of the Workflows panel: buttons, cards, badges, fields and section heads,
 * kept here so the library, launch, edit and run pages all read as one surface.
 */

type IconName = keyof typeof Feather.glyphMap;
type Hover = { pressed: boolean; hovered?: boolean };

/** A theme colour at a given opacity, for soft tinted fills behind icons and badges. */
export function tint(hex: string, alpha = 0.14): string {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex;
  return `${hex}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0')}`;
}

// ── Buttons ─────────────────────────────────────────────────────────────────

export type BtnTone = 'primary' | 'secondary' | 'danger' | 'ghost';

export function Btn({
  label,
  icon,
  onPress,
  tone = 'secondary',
  small,
  block,
  disabled,
}: {
  label: string;
  icon?: IconName;
  onPress: () => void;
  tone?: BtnTone;
  small?: boolean;
  /** Stretch to fill its row. */
  block?: boolean;
  disabled?: boolean;
}) {
  const { colors: c } = useTheme();
  const fg = tone === 'primary' ? c.accentFg : tone === 'danger' ? c.danger : c.text;
  const bg = tone === 'primary' ? c.accent : tone === 'danger' ? tint(c.danger, 0.12) : tone === 'secondary' ? c.surface : 'transparent';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: Hover) => [
        styles.btn,
        small && styles.btnSmall,
        block && styles.btnBlock,
        { backgroundColor: bg },
        tone === 'ghost' && (pressed || hovered) && { backgroundColor: c.surfaceHover },
        tone !== 'ghost' && hovered && { opacity: 0.88 },
        pressed && { opacity: 0.7, transform: [{ scale: 0.98 }] },
        disabled && { opacity: 0.4 },
      ]}
    >
      {!!icon && <Feather name={icon} size={small ? 14 : 16} color={fg} />}
      <Text numberOfLines={1} style={[styles.btnLabel, small && styles.btnLabelSmall, { color: fg }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A round icon-only button. */
export function RoundBtn({ icon, label, onPress, danger }: { icon: IconName; label: string; onPress: () => void; danger?: boolean }) {
  const { colors: c } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed, hovered }: Hover) => [styles.round, (pressed || hovered) && { backgroundColor: c.surfaceHover }]}
    >
      <Feather name={icon} size={17} color={danger ? c.danger : c.textSecondary} />
    </Pressable>
  );
}

// ── Surfaces ────────────────────────────────────────────────────────────────

export function Card({ children, style, padded = true }: { children: ReactNode; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  const { colors: c } = useTheme();
  return <View style={[styles.card, padded && styles.cardPad, { backgroundColor: c.surface }, style]}>{children}</View>;
}

/** A hairline between rows of a card. */
export function Divider({ inset = 0 }: { inset?: number }) {
  const { colors: c } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginLeft: inset }} />;
}

/** A small uppercase heading over a group, with an optional count and control at its end. */
export function SectionHead({ title, count, right }: { title: string; count?: number; right?: ReactNode }) {
  const { colors: c } = useTheme();
  return (
    <View style={styles.sectionHead}>
      <Text style={[styles.sectionTitle, { color: c.textTertiary }]}>{title}</Text>
      {count !== undefined && (
        <View style={[styles.count, { backgroundColor: c.surface }]}>
          <Text style={[styles.countText, { color: c.textSecondary }]}>{count}</Text>
        </View>
      )}
      <View style={{ flex: 1 }} />
      {right}
    </View>
  );
}

/** A coloured square holding an icon, the lead mark of a row or a page header. */
export function IconTile({ icon, color, size = 40 }: { icon: IconName; color: string; size?: number }) {
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size * 0.3, backgroundColor: tint(color, 0.14) }]}>
      <Feather name={icon} size={Math.round(size * 0.45)} color={color} />
    </View>
  );
}

/** A small rounded label; `mono` for slugs and ids. */
export function Pill({ text, icon, color, mono }: { text: string; icon?: IconName; color?: string; mono?: boolean }) {
  const { colors: c } = useTheme();
  const fg = color ?? c.textSecondary;
  return (
    <View style={[styles.pill, { backgroundColor: color ? tint(color, 0.13) : c.surface }]}>
      {!!icon && <Feather name={icon} size={11.5} color={fg} />}
      <Text numberOfLines={1} style={[styles.pillText, { color: fg }, mono && { fontFamily: fonts.mono, fontSize: 11.5 }]}>
        {text}
      </Text>
    </View>
  );
}

/** A tinted strip for notes, warnings and errors. */
export function Notice({
  tone = 'info',
  icon,
  title,
  children,
  onDismiss,
}: {
  tone?: 'info' | 'warn' | 'danger';
  icon?: IconName;
  title?: string;
  children?: ReactNode;
  onDismiss?: () => void;
}) {
  const { colors: c } = useTheme();
  const color = tone === 'danger' ? c.danger : tone === 'warn' ? c.findCurrent : c.accentText;
  return (
    <View style={[styles.notice, { backgroundColor: tint(color, 0.1), borderColor: tint(color, 0.28) }]}>
      <Feather
        name={icon ?? (tone === 'danger' ? 'alert-circle' : tone === 'warn' ? 'alert-triangle' : 'info')}
        size={16}
        color={color}
        style={{ marginTop: 1 }}
      />
      <View style={{ flex: 1, gap: 3 }}>
        {!!title && <Text style={[styles.noticeTitle, { color: c.text }]}>{title}</Text>}
        {typeof children === 'string' ? (
          <Text selectable style={[styles.noticeText, { color: c.textSecondary }]}>
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
      {!!onDismiss && <RoundBtn icon="x" label="Dismiss" onPress={onDismiss} />}
    </View>
  );
}

// ── Fields ──────────────────────────────────────────────────────────────────

export function Field({
  label,
  required,
  optional,
  prefix,
  mono,
  ...input
}: TextInputProps & { label: string; required?: boolean; optional?: boolean; prefix?: string; mono?: boolean }) {
  const { colors: c } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <View style={styles.fieldHead}>
        <Text style={[styles.fieldLabel, { color: c.textSecondary }]}>{label}</Text>
        {required && <Text style={[styles.fieldTag, { color: c.danger }]}>Required</Text>}
        {optional && <Text style={[styles.fieldTag, { color: c.textTertiary }]}>Optional</Text>}
      </View>
      <View
        style={[
          styles.inputWrap,
          { backgroundColor: c.background, borderColor: focused ? c.accent : c.border },
          input.multiline && { alignItems: 'flex-start' },
        ]}
      >
        {!!prefix && <Text style={[styles.prefix, { color: c.textTertiary, fontFamily: fonts.mono }]}>{prefix}</Text>}
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={c.textTertiary}
          autoCapitalize="none"
          autoCorrect={false}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[
            styles.input,
            { color: c.text },
            (mono || !!prefix) && { fontFamily: fonts.mono, fontSize: 14 },
            input.multiline && styles.inputMulti,
            // Web draws its own focus ring inside the box; the border already shows focus.
            { outlineStyle: 'none' } as object,
            input.style,
          ]}
        />
      </View>
    </View>
  );
}

/** Two or more options side by side, one chosen. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; icon?: IconName }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { colors: c } = useTheme();
  return (
    <View style={[styles.segTrack, { backgroundColor: c.segmentTrack }]}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            onPress={() => onChange(o.value)}
            style={[styles.seg, on && [styles.segOn, { backgroundColor: c.segmentThumb }]]}
          >
            {!!o.icon && <Feather name={o.icon} size={13} color={on ? c.text : c.textSecondary} />}
            <Text numberOfLines={1} style={[styles.segLabel, { color: on ? c.text : c.textSecondary, fontWeight: on ? '600' : '500' }]}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** A selectable rounded chip in a horizontal filter row. */
export function FilterChip({ label, icon, selected, onPress }: { label: string; icon?: IconName; selected: boolean; onPress: () => void }) {
  const { colors: c } = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed, hovered }: Hover) => [
        styles.chip,
        { backgroundColor: selected ? c.text : c.surface },
        !selected && (pressed || hovered) && { backgroundColor: c.surfaceHover },
      ]}
    >
      {!!icon && <Feather name={icon} size={13} color={selected ? c.background : c.textSecondary} />}
      <Text numberOfLines={1} style={[styles.chipLabel, { color: selected ? c.background : c.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

// ── Runs ────────────────────────────────────────────────────────────────────

type Status = FlowRun['status'];

export const RUN_STATUS: Record<Status, { label: string; icon: IconName; color: (c: Colors) => string }> = {
  review: { label: 'Needs review', icon: 'shield', color: (c) => c.findCurrent },
  running: { label: 'Running', icon: 'loader', color: (c) => c.accentText },
  done: { label: 'Succeeded', icon: 'check', color: (c) => c.success },
  error: { label: 'Failed', icon: 'x', color: (c) => c.danger },
  stopped: { label: 'Stopped', icon: 'square', color: (c) => c.textSecondary },
  interrupted: { label: 'Interrupted', icon: 'pause', color: (c) => c.textSecondary },
};

export function StatusBadge({ run }: { run: FlowRun }) {
  const { colors: c } = useTheme();
  const meta = run.trustOnly ? { label: 'Trusted', icon: 'shield' as IconName, color: (k: Colors) => k.success } : RUN_STATUS[run.status];
  const color = meta.color(c);
  return (
    <View style={[styles.badge, { backgroundColor: tint(color, 0.13) }]}>
      {run.status === 'running' && !run.trustOnly ? (
        <ActivityIndicator size={10} color={color} />
      ) : (
        <Feather name={meta.icon} size={12} color={color} />
      )}
      <Text style={[styles.badgeText, { color }]}>{meta.label}</Text>
    </View>
  );
}

/** A round status mark for a run row. */
export function StatusDot({ run, size = 34 }: { run: FlowRun; size?: number }) {
  const { colors: c } = useTheme();
  const meta = run.trustOnly ? RUN_STATUS.done : RUN_STATUS[run.status];
  const color = meta.color(c);
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: size / 2, backgroundColor: tint(color, 0.14) }]}>
      {run.status === 'running' && !run.trustOnly ? (
        <ActivityIndicator size="small" color={color} />
      ) : (
        <Feather name={run.trustOnly ? 'shield' : meta.icon} size={Math.round(size * 0.44)} color={color} />
      )}
    </View>
  );
}

/** How long a run took, or has been going: ticks every second while it runs. */
export function useElapsed(run: FlowRun | undefined): string {
  const [now, setNow] = useState(Date.now);
  const live = run?.status === 'running';
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!run) return '';
  return formatDuration(Math.max(0, (run.endedAt ?? (live ? now : run.startedAt)) - run.startedAt));
}

export function ago(at: number, now = Date.now()): string {
  const s = Math.round((now - at) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(at).toLocaleDateString();
}

const styles = StyleSheet.create({
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    minHeight: 42,
    paddingHorizontal: 16,
    borderRadius: 12,
    maxWidth: '100%',
  },
  btnSmall: { minHeight: 34, paddingHorizontal: 12, borderRadius: 10, gap: 6 },
  btnBlock: { flexGrow: 1, flexBasis: 0 },
  btnLabel: { fontSize: 14.5, fontWeight: '600' },
  btnLabelSmall: { fontSize: 13.5 },
  round: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },

  card: { borderRadius: 16, overflow: 'hidden' },
  cardPad: { padding: 16, gap: 14 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28, paddingHorizontal: 4 },
  sectionTitle: { fontSize: 12, fontWeight: '700', letterSpacing: 0.7, textTransform: 'uppercase' },
  count: { borderRadius: 999, paddingHorizontal: 7, minWidth: 20, height: 18, alignItems: 'center', justifyContent: 'center' },
  countText: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  tile: { alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, maxWidth: '100%' },
  pillText: { fontSize: 12, fontWeight: '500' },

  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 14, borderWidth: 1, padding: 12 },
  noticeTitle: { fontSize: 14, fontWeight: '600' },
  noticeText: { fontSize: 13, lineHeight: 19 },

  field: { gap: 6 },
  fieldHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  fieldLabel: { fontSize: 13, fontWeight: '600' },
  fieldTag: { fontSize: 11, fontWeight: '600', letterSpacing: 0.3, textTransform: 'uppercase' },
  inputWrap: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12 },
  prefix: { fontSize: 14, marginRight: 2 },
  input: { flex: 1, minHeight: 44, fontSize: 15, paddingVertical: 10 },
  inputMulti: { minHeight: 96, textAlignVertical: 'top' },

  segTrack: { flexDirection: 'row', borderRadius: 11, padding: 3, gap: 2, alignSelf: 'flex-start', maxWidth: '100%' },
  seg: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, minHeight: 32, borderRadius: 8, flexShrink: 1 },
  segOn: { shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  segLabel: { fontSize: 13.5 },

  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, height: 34, borderRadius: 999 },
  chipLabel: { fontSize: 13.5, fontWeight: '500' },

  badge: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, alignSelf: 'flex-start' },
  badgeText: { fontSize: 12, fontWeight: '600' },
});
