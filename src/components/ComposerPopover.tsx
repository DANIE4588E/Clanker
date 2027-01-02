import { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Dimensions, Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, { interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { GlassFill, liquidGlass } from '@/components/Glass';
import { OverlayPortal } from '@/components/OverlayHost';
import { EFFORT_AMBIENT } from '@/lib/effortTheme';
import { useWideLayout } from '@/lib/layout';
import { entering, leaving } from '@/lib/motion';
import { popupRadius, useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';

// Same motion as the attach menu: a quick ease-out in, a shorter exit.
const ENTER = entering(220);
const EXIT = leaving(140);
const CARD_WIDTH = 320;

type Props = {
  visible: boolean;
  /** Screen distance from the composer's right edge to the right of the screen; the card hangs from there. */
  right?: number;
  /** Given instead of `right`: screen distance from the left of the screen to the composer's left edge. */
  left?: number;
  /** Screen distance from the top of the composer down to the bottom of the screen. */
  bottom?: number;
  /** Given instead of `bottom`: the card drops down from this far below the top of the screen. */
  top?: number;
  /** The card's width, when not the default. */
  width?: number;
  /** No padding inside the card, for a list that runs to its edges. */
  flush?: boolean;
  /** The card's colour, when not the usual surface. */
  background?: string;
  /** Clips children to the card's rounded corners, for a backdrop layer inside it. */
  clip?: boolean;
  /** Max-effort card: violet outline and halo, matching the effort theme. */
  lit?: boolean;
  /** A backdrop layer rendered behind the card's content, inside its rounded bounds. */
  ambient?: ReactNode;
  /** Width of the overlay host, used to cap the card width accurately across fold states. */
  maxWidth?: number;
  onClose: () => void;
  /** Read out for the tap-anywhere backdrop that closes it. */
  closeLabel: string;
  children: ReactNode;
};

/**
 * A card popping up from one of the composer's corners, for the toolbar's gauges.
 * Lives in the root in-window overlay host (not a Modal, which grabs focus and closes the
 * keyboard, and not OverKeyboardView, which breaks touch hit-testing on some Android devices).
 */
export function ComposerPopover({ visible, right, left, bottom, top, width: cardWidth, flush, background, clip, lit: litProp, ambient: backdrop, maxWidth, onClose, closeLabel, children }: Props) {
  const { colors, scheme } = useTheme();
  // With special effects off, the max-effort card keeps its usual outline.
  const effects = useSettings((s) => s.specialEffects);
  const lit = !!litProp && effects;
  const ambient = EFFORT_AMBIENT[scheme];
  const wide = useWideLayout();
  const reduceMotion = useReducedMotion();
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  // The layer hosts no activity of its own, so back must be routed here while it is up.
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    // With a keyboard (the desktop app), Escape closes it too.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (Platform.OS === 'web') window.addEventListener('keydown', onKey, true);
    return () => {
      sub.remove();
      if (Platform.OS === 'web') window.removeEventListener('keydown', onKey, true);
    };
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
  const width = Math.min(cardWidth ?? CARD_WIDTH, (maxWidth ?? Dimensions.get('window').width) - 24);
  // Dropping down, it grows from its top corner instead.
  const vertical = top !== undefined ? { top } : { bottom };
  const originY = top !== undefined ? '0%' : '100%';

  return (
    <OverlayPortal>
      <Pressable
        style={StyleSheet.absoluteFill}
        pointerEvents={visible ? 'auto' : 'none'}
        onPress={visible ? onClose : undefined}
        accessibilityLabel={closeLabel}
      />
      <Animated.View
        pointerEvents={visible ? 'box-none' : 'none'}
        style={[
          styles.anchor,
          left !== undefined
            ? { ...vertical, left: Math.max(12, left), width, transformOrigin: `0% ${originY}` }
            : { ...vertical, right: Math.max(12, right ?? 0), width, transformOrigin: `100% ${originY}` },
          cardStyle,
        ]}
      >
        <View
          style={[
            styles.card,
            wide && styles.cardWide,
            flush && styles.flush,
            clip && styles.clip,
            { backgroundColor: background ?? (wide ? colors.popover : colors.surface), borderColor: wide ? colors.popoverBorder : colors.border },
            liquidGlass && styles.cardGlass,
            lit && { borderColor: ambient.border, shadowColor: ambient.glow, boxShadow: `0 0 24px ${ambient.glow}` },
          ]}
        >
          <GlassFill radius={22} visible={visible} />
          {backdrop}
          {liquidGlass ? <Animated.View style={contentStyle}>{children}</Animated.View> : children}
        </View>
      </Animated.View>
    </OverlayPortal>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    // The card grows out of the toolbar, from the corner it hangs from (bottom-right by default).
    transformOrigin: '100% 100%',
  },
  // A desktop's tighter curve and padding, and a ring rather than a hairline so it reads over the page.
  cardWide: { borderRadius: popupRadius.menu + 2, padding: 16, borderWidth: 1, shadowOpacity: 0.28, shadowRadius: 20, shadowOffset: { width: 0, height: 10 } },
  flush: { padding: 0, overflow: 'hidden' },
  clip: { overflow: 'hidden' },
  cardGlass: { backgroundColor: 'transparent', borderWidth: 0, shadowOpacity: 0, overflow: 'visible' },
  card: {
    borderRadius: 22,
    padding: 18,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 16,
  },
});
