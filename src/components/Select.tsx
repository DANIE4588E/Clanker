import Feather from '@expo/vector-icons/Feather';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, type HostInstance, type StyleProp, type ViewStyle } from 'react-native';
import { ContextMenu, type MenuAnchor, type MenuIcon } from '@/components/ContextMenu';
import { useTheme } from '@/lib/theme';

/** A form field that shows the current choice and a chevron; what it opens is the caller's. */
export function SelectField({ value, label, onPress, style }: { value: string; label: string; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.field,
        { backgroundColor: pressed || hovered ? colors.surfaceHover : colors.surface },
        style,
      ]}
    >
      <Text numberOfLines={1} style={[styles.value, { color: colors.text }]}>
        {value}
      </Text>
      <Feather name="chevron-down" size={18} color={colors.textTertiary} />
    </Pressable>
  );
}

/** A dropdown of a few choices, in a menu under the field. */
export function Select<T extends string>({
  options,
  value,
  onChange,
  label,
  style,
}: {
  options: { value: T; label: string; icon: MenuIcon }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  style?: StyleProp<ViewStyle>;
}) {
  const field = useRef<HostInstance>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  return (
    <>
      <Pressable ref={field} style={style} accessible={false} tabIndex={-1}>
        <SelectField
          label={label}
          value={options.find((o) => o.value === value)?.label ?? value}
          onPress={() => field.current?.measureInWindow((x, y, _w, h) => setAnchor({ x: x + 4, y: y + h }))}
        />
      </Pressable>
      <ContextMenu
        anchor={anchor}
        items={options.map((o) => ({ label: o.label, icon: o.icon, selected: o.value === value, onPress: () => onChange(o.value) }))}
        onClose={() => setAnchor(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, borderRadius: 12, paddingHorizontal: 14 },
  value: { flex: 1, fontSize: 16 },
});
