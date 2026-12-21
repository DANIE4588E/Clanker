import Feather from '@expo/vector-icons/Feather';
import { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import type { FlowStep, StepKind } from '@/lib/workflows/types';
import { KIND_META } from '../bits';
import { KIND_LABELS } from '../model';
import { tint } from '../ui';
import { BLOCK_BLURBS, filterKinds } from './layout';

/**
 * The popup a dropped wire (or a tapped port) opens: a search box that has the keyboard from the
 * start, so typing filters at once, over the blocks to add and the steps to connect to. Arrow keys
 * move the highlight, Enter picks it, Escape closes; a click picks any row directly.
 */

export type Pick = { kind: StepKind } | { stepId: string };
type Row = { key: string; pick: Pick; icon: keyof typeof Feather.glyphMap; color: string; title: string; sub: string; group: 'add' | 'connect' };
type Hover = { pressed: boolean; hovered?: boolean };

export const PICKER_W = 284;
const PICKER_MAX_H = 360;

export function BlockPicker({
  left,
  top,
  targets,
  title,
  onPick,
  onClose,
}: {
  left: number;
  top: number;
  /** Existing steps the wire could connect to instead of adding a block. */
  targets: FlowStep[];
  title: string;
  onPick(p: Pick): void;
  onClose(): void;
}) {
  const { colors } = useTheme();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const rows = useMemo<Row[]>(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const kinds: Row[] = filterKinds(query).map((k) => ({
      key: `kind:${k}`,
      pick: { kind: k },
      icon: KIND_META[k].icon,
      color: KIND_META[k].color(colors),
      title: KIND_LABELS[k],
      sub: BLOCK_BLURBS[k],
      group: 'add',
    }));
    const steps: Row[] = targets
      .filter((s) => words.every((w) => `${s.title} ${KIND_LABELS[s.kind]}`.toLowerCase().includes(w)))
      .map((s) => ({
        key: `step:${s.id}`,
        pick: { stepId: s.id },
        icon: 'corner-down-right',
        color: KIND_META[s.kind].color(colors),
        title: s.title || KIND_LABELS[s.kind],
        sub: `Connect to this ${KIND_LABELS[s.kind].toLowerCase()} step`,
        group: 'connect',
      }));
    return [...kinds, ...steps];
  }, [query, targets, colors]);

  const at = Math.min(active, Math.max(0, rows.length - 1));
  const choose = (r?: Row) => r && onPick(r.pick);

  return (
    <View nativeID="studio-picker" style={[styles.card, { left, top, backgroundColor: colors.popover, borderColor: colors.popoverBorder }, Platform.OS === 'web' && ({ boxShadow: '0 12px 40px rgba(0,0,0,0.22)' } as object)]}>
      <View style={[styles.search, { backgroundColor: colors.background, borderColor: colors.accent }]}>
        <Feather name="search" size={15} color={colors.textTertiary} />
        <TextInput
          autoFocus={Platform.OS === 'web'}
          value={query}
          onChangeText={(q) => {
            setQuery(q);
            setActive(0);
          }}
          placeholder={title}
          placeholderTextColor={colors.textTertiary}
          accessibilityLabel="Search blocks"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="done"
          blurOnSubmit={false}
          onSubmitEditing={() => choose(rows[at])}
          onKeyPress={(e) => {
            const key = e.nativeEvent.key;
            if (key === 'ArrowDown' || key === 'ArrowUp') {
              e.preventDefault();
              const n = rows.length || 1;
              setActive((at + (key === 'ArrowDown' ? 1 : n - 1)) % n);
            } else if (key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          style={[styles.searchInput, { color: colors.text }, Platform.OS === 'web' && ({ outlineStyle: 'none' } as object)]}
        />
        <Pressable onPress={onClose} hitSlop={8} accessibilityRole="button" accessibilityLabel="Close">
          <Feather name="x" size={15} color={colors.textTertiary} />
        </Pressable>
      </View>
      <ScrollView style={{ maxHeight: PICKER_MAX_H - 56 }} keyboardShouldPersistTaps="always" contentContainerStyle={styles.list}>
        {rows.map((r, i) => (
          <View key={r.key}>
            {(i === 0 || rows[i - 1].group !== r.group) && (
              <Text style={[styles.group, { color: colors.textTertiary }]}>{r.group === 'add' ? 'Add a block' : 'Connect to a step'}</Text>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={r.group === 'add' ? `Add ${r.title}` : `Connect to ${r.title}`}
              accessibilityState={{ selected: i === at }}
              onPress={() => choose(r)}
              onHoverIn={() => setActive(i)}
              style={({ pressed }: Hover) => [styles.row, (i === at || pressed) && { backgroundColor: colors.popoverHover }]}
            >
              <View style={[styles.rowIcon, { backgroundColor: tint(r.color, 0.16) }]}>
                <Feather name={r.icon} size={14} color={r.color} />
              </View>
              <View style={styles.rowText}>
                <Text numberOfLines={1} style={[styles.rowTitle, { color: colors.text }]}>
                  {r.title}
                </Text>
                <Text numberOfLines={1} style={[styles.rowSub, { color: colors.textTertiary }]}>
                  {r.sub}
                </Text>
              </View>
              {i === at && Platform.OS === 'web' && <Feather name="corner-down-left" size={13} color={colors.textTertiary} />}
            </Pressable>
          </View>
        ))}
        {!rows.length && <Text style={[styles.empty, { color: colors.textTertiary }]}>Nothing matches “{query}”.</Text>}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { position: 'absolute', width: PICKER_W, maxHeight: PICKER_MAX_H, borderRadius: 14, borderWidth: 1, padding: 6, zIndex: 50, elevation: 12 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 10, height: 40 },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  list: { paddingTop: 4 },
  group: { fontSize: 10.5, fontWeight: '700', letterSpacing: 0.5, textTransform: 'uppercase', paddingHorizontal: 8, paddingTop: 8, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 9, paddingHorizontal: 8, height: 46 },
  rowIcon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 13.5, fontWeight: '600' },
  rowSub: { fontSize: 11.5, marginTop: 1 },
  empty: { fontSize: 13, padding: 12, textAlign: 'center' },
});
