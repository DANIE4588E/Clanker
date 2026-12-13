import Feather from '@expo/vector-icons/Feather';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { PAGE_MAX } from '@/lib/layout';
import { useTheme } from '@/lib/theme';

type Search = { value: string; onChange: (text: string) => void; placeholder: string };

/**
 * The top of a desktop page: a large title and a line under it on the left; search and the page's
 * actions on the right.
 */
export function DesktopPageHeader({ title, subtitle, search, actions }: { title: string; subtitle?: string; search?: Search; actions?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.header}>
      <View style={styles.titles}>
        <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
          {title}
        </Text>
        {!!subtitle && (
          <Text numberOfLines={2} style={[styles.subtitle, { color: colors.textSecondary }]}>
            {subtitle}
          </Text>
        )}
      </View>
      <View style={styles.actions}>
        {search && (
          <View style={[styles.search, { borderColor: colors.border }]}>
            <Feather name="search" size={16} color={colors.textTertiary} />
            <TextInput
              value={search.value}
              onChangeText={search.onChange}
              placeholder={search.placeholder}
              placeholderTextColor={colors.textTertiary}
              style={[styles.searchInput, { color: colors.text }]}
            />
            {!!search.value && (
              <Pressable onPress={() => search.onChange('')} hitSlop={8} accessibilityLabel="Clear search">
                <Feather name="x" size={15} color={colors.textTertiary} />
              </Pressable>
            )}
          </View>
        )}
        {actions}
      </View>
    </View>
  );
}

/** A round icon button for a desktop page header. */
export function HeaderIconButton({ icon, label, onPress }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityLabel={label}
      {...({ title: label } as object)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.iconButton,
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <Feather name={icon} size={18} color={colors.textSecondary} />
    </Pressable>
  );
}

/** The light pill a desktop page header leads its actions with ("Add", "Create"). */
export function HeaderPillButton({ label, icon, onPress }: { label: string; icon?: keyof typeof Feather.glyphMap; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.pill, { backgroundColor: colors.text }, pressed && { opacity: 0.8 }]}
    >
      <Text style={[styles.pillText, { color: colors.background }]}>{label}</Text>
      {icon && <Feather name={icon} size={15} color={colors.background} />}
    </Pressable>
  );
}

/** Lays a desktop page's content out in a centred column. */
export const pageColumn = { width: '100%', maxWidth: PAGE_MAX, alignSelf: 'center', paddingHorizontal: 40 } as const;

const styles = StyleSheet.create({
  header: { ...pageColumn, flexDirection: 'row', alignItems: 'flex-start', gap: 24, paddingTop: 36, paddingBottom: 20 },
  titles: { flex: 1, gap: 6 },
  title: { fontSize: 30, fontWeight: '600' },
  subtitle: { fontSize: 15, lineHeight: 21 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 2 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    width: 260,
    height: 40,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  iconButton: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, borderRadius: 19, paddingHorizontal: 18 },
  pillText: { fontSize: 15, fontWeight: '600' },
});
