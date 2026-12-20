import { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useTheme } from '@/lib/theme';

// An iOS-shaped switch drawn the same on both platforms. The knob springs across with a slight
// overshoot while the track fades to the accent, and holding it down stretches the knob toward
// the side it is about to move to. It only draws; the row around it takes the touch.
const PAD = 2;
const SPRING = { damping: 18, stiffness: 280, mass: 0.7 };
const PRESS = { duration: 140 };

/** `md` is the touch size used across Settings; `sm` is the desktop sheet's row height. */
const SIZES = { md: { width: 51, height: 31, stretch: 7 }, sm: { width: 38, height: 22, stretch: 5 } };
export type ToggleSize = keyof typeof SIZES;

export function Toggle({ value, pressed = false, size = 'md' }: { value: boolean; pressed?: boolean; size?: ToggleSize }) {
  const { colors } = useTheme();
  const { width, height, stretch } = SIZES[size];
  const knob = height - PAD * 2;
  const travel = width - PAD * 2 - knob;
  const on = useSharedValue(value ? 1 : 0);
  const held = useSharedValue(0);

  useEffect(() => {
    on.set(withSpring(value ? 1 : 0, SPRING));
  }, [value, on]);

  useEffect(() => {
    held.set(withTiming(pressed ? 1 : 0, PRESS));
  }, [pressed, held]);

  // Only transforms and colour animate, so every frame stays on Reanimated's fast path; a width
  // animation would relayout the screen on each frame. The stretched knob is therefore drawn as
  // two round caps that slide apart with a strip between them that scales to fill the gap.
  const track = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(Math.min(Math.max(on.value, 0), 1), [0, 1], [colors.toggleTrack, colors.accent]),
  }));

  // When on, the knob grows leftward so its right edge stays put.
  const left = useAnimatedStyle(() => ({
    transform: [{ translateX: on.value * (travel - held.value * stretch) }],
  }));
  const right = useAnimatedStyle(() => ({
    transform: [{ translateX: on.value * (travel - held.value * stretch) + held.value * stretch }],
  }));
  const middle = useAnimatedStyle(() => ({
    transform: [{ translateX: on.value * (travel - held.value * stretch) }, { scaleX: held.value }],
  }));

  const cap = { top: PAD, left: PAD, width: knob, height: knob, borderRadius: knob / 2 };

  return (
    <Animated.View style={[styles.track, { width, height, borderRadius: height / 2 }, track]}>
      <Animated.View style={[styles.cap, cap, left]} />
      <Animated.View style={[styles.cap, cap, right]} />
      {/* Drawn last and without a shadow so it hides where the caps' shadows overlap. */}
      <Animated.View style={[styles.middle, { top: PAD, left: PAD + knob / 2, width: stretch, height: knob }, middle]} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  track: {},
  cap: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
    // iOS only; Android elevation would lift the caps above the strip between them.
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 3,
  },
  middle: {
    position: 'absolute',
    backgroundColor: '#FFFFFF',
    transformOrigin: 'left',
  },
});
