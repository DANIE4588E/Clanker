import { BlurView } from 'expo-blur';
import { useDrawerProgress } from 'expo-router/drawer';
import { useId } from 'react';
import { Pressable, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, { useAnimatedProps, useAnimatedStyle } from 'react-native-reanimated';
import { Defs, LinearGradient, Rect, Stop, Svg } from 'react-native-svg';
import { useTheme } from '@/lib/theme';
import type { DrawerBackdropProps } from './DrawerBackdrop';

export const blurredDrawers = true;

const AnimatedBlur = Animated.createAnimatedComponent(BlurView);
const BLUR = 60;
// The blur builds up in a few steps, hidden by the wash fading in over it: every change of its
// strength rebuilds the native effect, which doing on each frame made the drawer stutter.
const BLUR_STEPS = 5;

// The wash over the blur, from the foot of the menu's side to the top of the far one.
const WASH = {
  dark: [
    { at: 0, color: '#3A3A3A', opacity: 0.94 },
    { at: 0.45, color: '#161616', opacity: 0.9 },
    { at: 1, color: '#000000', opacity: 0.6 },
  ],
  light: [
    { at: 0, color: '#ECECEC', opacity: 0.96 },
    { at: 0.45, color: '#F9F9F9', opacity: 0.92 },
    { at: 1, color: '#FFFFFF', opacity: 0.6 },
  ],
};

/** Behind a drawer's menu: the chat, blurred, under a wash of colour. Both come in as the drawer opens. */
export function DrawerBackdrop({ side, panelWidth, closeLabel, onClose }: DrawerBackdropProps) {
  const { scheme } = useTheme();
  const { width } = useWindowDimensions();
  const progress = useDrawerProgress();
  const id = `wash${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const left = side === 'left';

  // The drawer slides in with everything on it, so this is moved back by as much, to fade in place.
  const stay = useAnimatedStyle(() => ({
    opacity: progress.value > 0.001 ? 1 : 0,
    transform: [{ translateX: (left ? 1 : -1) * width * (1 - progress.value) }],
  }));
  const blur = useAnimatedProps(() => ({ intensity: (BLUR * Math.ceil(progress.value * BLUR_STEPS)) / BLUR_STEPS }));
  const fade = useAnimatedStyle(() => ({ opacity: progress.value }));

  return (
    <>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, stay]}>
        <AnimatedBlur tint={scheme} animatedProps={blur} style={StyleSheet.absoluteFill} />
        <Animated.View style={[StyleSheet.absoluteFill, fade]}>
            <Svg key={id} width="100%" height="100%">
              <Defs>
                <LinearGradient id={id} x1={left ? '0' : '1'} y1="1" x2={left ? '1' : '0'} y2="0.35">
                  {WASH[scheme].map((s) => (
                    <Stop key={s.at} offset={s.at} stopColor={s.color} stopOpacity={s.opacity} />
                  ))}
                </LinearGradient>
              </Defs>
              <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
            </Svg>
        </Animated.View>
      </Animated.View>
      <Pressable
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        style={[styles.close, { width: Math.max(0, width - panelWidth) }, left ? { right: 0 } : { left: 0 }]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  close: { position: 'absolute', top: 0, bottom: 0 },
});
