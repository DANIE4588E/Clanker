import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Fragment, useEffect, useState } from 'react';
import { Image, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useWideLayout } from '@/lib/layout';
import { entering, leaving } from '@/lib/motion';
import { popupRadius, useTheme } from '@/lib/theme';
import { GlassFill, liquidGlass } from './Glass';

/** A glyph, or a picture (an app's icon, by URL or data URL). */
export type MenuIcon = { feather: keyof typeof Feather.glyphMap } | { mci: keyof typeof MaterialCommunityIcons.glyphMap } | { image: string };

export type MenuItem = {
  label: string;
  icon: MenuIcon;
  onPress: () => void;
  destructive?: boolean;
  /** Marks a row that leads on to another choice (a list of projects, say) with a chevron. */
  more?: boolean;
  /** Sets the row apart from the ones above it with a line. */
  separated?: boolean;
  /** Marks the current choice with a check. */
  selected?: boolean;
};

/** Where the menu opens: the screen point that was pressed. */
export type MenuAnchor = { x: number; y: number };

const WIDTH = 270;
const DESKTOP_WIDTH = 248;
const ROW = 56;
const DESKTOP_ROW = 32;
const PAD = 8;
const DESKTOP_PAD = popupRadius.menuPad;
const MARGIN = 16;
const SEPARATOR = 17;
const DESKTOP_SEPARATOR = 11;

const ENTER = entering(200);
const EXIT = leaving(120);

export function MenuGlyph({ icon, size, color }: { icon: MenuIcon; size: number; color: string }) {
  return 'image' in icon ? (
    <Image source={{ uri: icon.image }} style={{ width: size + 2, height: size + 2 }} resizeMode="contain" />
  ) : 'feather' in icon ? (
    <Feather name={icon.feather} size={size} color={color} />
  ) : (
    <MaterialCommunityIcons name={icon.mci} size={size} color={color} />
  );
}

/**
 * A popup menu that grows out of the point that was long-pressed, as in ChatGPT's project list.
 * It opens below the point when there is room and above it otherwise, kept inside the screen.
 */
export function ContextMenu({
  anchor,
  items,
  onClose,
}: {
  /** Null hides the menu. */
  anchor: MenuAnchor | null;
  items: MenuItem[];
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  // A desktop window has a pointer, so its rows are slimmer, as in other desktop menus.
  const wide = useWideLayout();
  const rowHeight = wide ? DESKTOP_ROW : ROW;
  const pad = wide ? DESKTOP_PAD : PAD;
  const separator = wide ? DESKTOP_SEPARATOR : SEPARATOR;
  const width = wide ? DESKTOP_WIDTH : WIDTH;
  // Kept through the exit animation, so the card doesn't vanish mid-fade.
  const [shown, setShown] = useState<{ anchor: MenuAnchor; items: MenuItem[] } | null>(null);
  if (anchor && shown?.anchor !== anchor) setShown({ anchor, items });

  const open = useSharedValue(0);
  useEffect(() => {
    if (anchor) {
      open.set(withTiming(1, ENTER));
      return;
    }
    open.set(
      withTiming(0, EXIT, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(setShown, null);
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);

  const full = (shown?.items ?? []).reduce((h, item) => h + rowHeight + (item.separated ? separator : 0), pad * 2);
  // A menu taller than the window scrolls, its rows inside the card's padding so the scrollbar
  // stays clear of the rounded corners.
  const room = screen.height - insets.top - insets.bottom - MARGIN * 2;
  const height = Math.min(full, room);
  const scrolls = full > room;
  const point = shown?.anchor ?? { x: 0, y: 0 };
  const below = point.y + height + MARGIN <= screen.height - insets.bottom;
  const top = below ? point.y + 4 : Math.max(insets.top + MARGIN, point.y - height - 4);
  const left = Math.min(Math.max(MARGIN, point.x - (wide ? 4 : 40)), screen.width - width - MARGIN);

  // Glass can't fade, so it melts away by itself and only the rows on it fade.
  const cardStyle = useAnimatedStyle(() => ({
    opacity: liquidGlass ? 1 : open.value,
    transform: [{ scale: reduceMotion ? 1 : 0.92 + 0.08 * open.value }],
  }));

  const rowsStyle = useAnimatedStyle(() => ({ opacity: liquidGlass ? open.value : 1 }));

  if (!shown) return null;
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close menu" />
      <Animated.View
        pointerEvents={anchor ? 'auto' : 'none'}
        style={[
          styles.card,
          wide && styles.cardDesktop,
          { top, left, width, backgroundColor: wide ? colors.popover : colors.surface, borderColor: wide ? colors.popoverBorder : colors.border },
          liquidGlass && styles.cardGlass,
          scrolls && { height },
          // Grows from the pressed point.
          { transformOrigin: [point.x - left, below ? 0 : height, 0] },
          cardStyle,
        ]}
      >
        <GlassFill radius={24} visible={!!anchor} />
        <Animated.ScrollView scrollEnabled={scrolls} showsVerticalScrollIndicator={scrolls} bounces={false} style={[styles.rows, rowsStyle]}>
        {shown.items.map((item) => {
          const color = item.destructive ? colors.danger : colors.text;
          const row = (
            <Pressable
              key={item.label}
              onPress={() => {
                // Gone at once rather than fading: the action may open a dialog of its own, and on
                // iOS a modal still going away would take a newly presented one with it.
                open.set(0);
                setShown(null);
                onClose();
                item.onPress();
              }}
              accessibilityRole="menuitem"
              accessibilityState={item.selected ? { selected: true } : undefined}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.row,
                wide && styles.rowDesktop,
                (pressed || hovered) && {
                  backgroundColor: item.destructive && wide ? colors.dangerBg : wide ? colors.popoverHover : colors.surfaceHover,
                },
              ]}
            >
              <MenuGlyph icon={item.icon} size={wide ? 16 : 21} color={item.destructive ? color : wide ? colors.textSecondary : color} />
              <Text numberOfLines={1} style={[styles.label, wide && styles.labelDesktop, { color }]}>
                {item.label}
              </Text>
              {item.selected && <Feather name="check" size={wide ? 15 : 18} color={colors.text} />}
              {item.more && <Feather name="chevron-right" size={wide ? 15 : 18} color={colors.textTertiary} />}
            </Pressable>
          );
          if (!item.separated) return row;
          return (
            <Fragment key={item.label}>
              <View style={[styles.separator, wide && styles.separatorDesktop, { backgroundColor: colors.border }]} />
              {row}
            </Fragment>
          );
        })}
        </Animated.ScrollView>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    width: WIDTH,
    paddingVertical: PAD,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 16,
  },
  cardDesktop: {
    paddingVertical: DESKTOP_PAD,
    borderRadius: popupRadius.menu,
    borderWidth: 1,
    shadowOpacity: 0.28,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
  },
  cardGlass: { backgroundColor: 'transparent', borderWidth: 0, shadowOpacity: 0 },
  rows: { flexGrow: 0, flexShrink: 1 },
  row: { height: ROW, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20 },
  rowDesktop: { height: DESKTOP_ROW, gap: 10, paddingHorizontal: 10, marginHorizontal: DESKTOP_PAD, borderRadius: popupRadius.row },
  label: { fontSize: 17, flex: 1 },
  labelDesktop: { fontSize: 14 },
  separator: { height: StyleSheet.hairlineWidth, marginHorizontal: 20, marginVertical: (SEPARATOR - StyleSheet.hairlineWidth) / 2 },
  separatorDesktop: { marginHorizontal: 10, marginVertical: (DESKTOP_SEPARATOR - StyleSheet.hairlineWidth) / 2 },
});
