import { useEffect, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { GlassFill, liquidGlass } from '@/components/Glass';
import { LineIcon, type LineIconName } from '@/components/LineIcon';
import { OverlayPortal } from '@/components/OverlayHost';
import type { Colors } from '@/lib/theme';
import { entering, leaving } from '@/lib/motion';
import { popupRadius, useTheme } from '@/lib/theme';
import { useWideLayout } from '@/lib/layout';

export type AttachAction = 'camera' | 'photos' | 'files' | 'plugins';

const ITEMS: { key: AttachAction; icon: LineIconName; label: string }[] = [
  { key: 'camera', icon: 'camera', label: 'Camera' },
  { key: 'photos', icon: 'image', label: 'Photos' },
  { key: 'files', icon: 'paperclip', label: 'Files' },
];

// Connected plugins, skills and commands, for browsing without typing "@" or "/" (see MentionMenu).
const SLASH_ITEMS: { key: AttachAction; icon: LineIconName; label: string }[] = [{ key: 'plugins', icon: 'plug', label: 'Plugins' }];

// Enter: strong ease-out so the card feels instant; exit: shorter, dismissal should be snappy.
const ENTER = entering(220);
const EXIT = leaving(140);
// Fraction of the master progress each row trails the one before it, for a light cascade.
const ROW_STAGGER = 0.18;

type Props = {
  visible: boolean;
  /** Screen x of the plus button, which the card's left edge aligns with. */
  x: number;
  /** Screen distance from the top of the plus button down to the bottom of the screen. */
  bottom: number;
  onPick: (action: AttachAction) => void;
  onClose: () => void;
  /** Also lists plugins. */
  slash?: boolean;
};

/**
 * Popover anchored to the composer's plus button: the card fades/scales up from the button's
 * corner and its rows cascade in. Rendered in the root in-window overlay host (not a Modal, which
 * grabs focus and closes the keyboard, and not OverKeyboardView, whose separate Android
 * WindowManager panel breaks touch hit-testing on Samsung One UI / foldables). Because the card
 * floats above the composer (which already clears the keyboard), an in-window overlay paints
 * unclipped over the whole screen while leaving the keyboard exactly where it is.
 */
export function AttachmentMenu({ visible, x, bottom, onPick, onClose, slash = false }: Props) {
  const { colors } = useTheme();
  const wide = useWideLayout();
  const reduceMotion = useReducedMotion();
  // Stay mounted through the exit animation; unmount only when it has played out.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  // The layer hosts no activity of its own, so back must be routed here while the menu is up.
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [visible, onClose]);

  const open = useSharedValue(0);
  useEffect(() => {
    if (visible) {
      open.set(withTiming(1, ENTER));
      return;
    }
    if (mounted) {
      open.set(
        withTiming(0, EXIT, (finished) => {
          'worklet';
          if (finished) scheduleOnRN(setMounted, false);
        })
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // One master value drives everything, so reversing mid-open retargets smoothly.
  const cardStyle = useAnimatedStyle(() => ({
    // Glass can't fade: it melts away by itself, and only what's on it fades.
    opacity: liquidGlass ? 1 : open.value,
    transform: [
      { translateY: interpolate(open.value, [0, 1], reduceMotion ? [8, 0] : [0, 0]) },
      { scale: interpolate(open.value, [0, 1], reduceMotion ? [1, 1] : [0.92, 1]) },
    ],
  }));

  const contentStyle = useAnimatedStyle(() => ({ opacity: liquidGlass ? open.value : 1 }));

  if (!mounted) return null;
  const rows = slash ? [...ITEMS, ...SLASH_ITEMS] : ITEMS;
  // A longer menu cascades faster, so its last row still starts in time to finish with the card.
  const stagger = Math.min(ROW_STAGGER, 0.45 / Math.max(1, rows.length - 1));
  return (
    <OverlayPortal>
      {/* Transparent: it only catches taps outside the card. No dimming, like the reference. */}
      <Pressable
        style={StyleSheet.absoluteFill}
        pointerEvents={visible ? 'auto' : 'none'}
        onPress={visible ? onClose : undefined}
        accessibilityLabel="Close attach menu"
      />
      <Animated.View
        pointerEvents={visible ? 'box-none' : 'none'}
        style={[styles.anchor, { bottom, left: x }, cardStyle]}
      >
        <View
          style={[
            styles.card,
            wide && styles.cardWide,
            { backgroundColor: wide ? colors.popover : colors.surface, borderColor: wide ? colors.popoverBorder : colors.border },
            liquidGlass && styles.cardGlass,
          ]}
        >
          <GlassFill radius={26} visible={visible} />
          <Animated.View style={contentStyle}>
          {rows.map((item, i) => (
            <Row
              key={item.key}
              label={item.label}
              icon={item.icon}
              start={i * stagger}
              open={open}
              reduceMotion={!!reduceMotion}
              onPress={() => {
                // Tear down at once before launching the native camera/gallery/file activity so
                // the overlay doesn't linger while the Activity pauses and resumes.
                open.set(0);
                setMounted(false);
                onPick(item.key);
              }}
              colors={colors}
              wide={wide}
            />
          ))}
          </Animated.View>
        </View>
      </Animated.View>
    </OverlayPortal>
  );
}

function Row({
  label,
  icon,
  start,
  open,
  reduceMotion,
  onPress,
  colors,
  wide,
}: {
  label: string;
  icon: LineIconName;
  /** Where on the master progress this row starts coming in. */
  start: number;
  open: SharedValue<number>;
  reduceMotion: boolean;
  onPress: () => void;
  colors: Colors;
  /** A desktop's compact menu row, with a hover state. */
  wide: boolean;
}) {
  // Each row rides the master progress a little later: a light cascade, no extra timers,
  // and closing mid-cascade still retargets.
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(open.value, [start, Math.min(start + 0.55, 1)], [0, 1], Extrapolation.CLAMP),
    transform: [
      {
        translateY: interpolate(
          open.value,
          [start, Math.min(start + 0.55, 1)],
          reduceMotion ? [0, 0] : [10, 0],
          Extrapolation.CLAMP
        ),
      },
    ],
  }));
  return (
    <Animated.View style={style}>
      <Pressable
        onPress={onPress}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) =>
          wide
            ? [styles.row, styles.rowWide, (pressed || hovered) && { backgroundColor: colors.popoverHover }]
            : [styles.row, pressed && styles.rowPressed]
        }
        accessibilityRole="button"
        accessibilityLabel={label}
      >
        {wide ? (
          <LineIcon name={icon} size={16} color={colors.textSecondary} />
        ) : (
          <View style={[styles.iconCircle, { backgroundColor: colors.surfaceHover }]}>
            <LineIcon name={icon} size={19} color={colors.text} />
          </View>
        )}
        <Text style={[styles.label, wide && styles.labelWide, { color: colors.text }]}>{label}</Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    // The card grows out of the plus button: transforms run from its bottom-left corner.
    transformOrigin: '0% 100%',
  },
  card: {
    borderRadius: 26,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 16,
  },
  cardGlass: { backgroundColor: 'transparent', borderWidth: 0, shadowOpacity: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  cardWide: {
    minWidth: 200,
    borderRadius: popupRadius.menu,
    borderWidth: 1,
    paddingVertical: popupRadius.menuPad,
    paddingHorizontal: popupRadius.menuPad,
    shadowOpacity: 0.28,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
  },
  rowWide: { height: 32, gap: 10, paddingVertical: 0, paddingHorizontal: 10, borderRadius: popupRadius.row },
  labelWide: { fontSize: 14, fontWeight: '400' },
  rowPressed: { opacity: 0.6, transform: [{ scale: 0.97 }] },  iconCircle: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 17, fontWeight: '500' },
});
