import { useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { FOLD } from '@/lib/motion';

/**
 * Slides what's in it open and shut, moving what's below along with it. What's in it is laid out at
 * its full height throughout and uncovered, rather than squeezed.
 */
export function Reveal({ open, keep = false, children }: { open: boolean; /** Stays mounted while shut. */ keep?: boolean; children: ReactNode }) {
  // Kept until it has slid shut.
  const [mounted, setMounted] = useState(open || keep);
  if (open && !mounted) setMounted(true);
  const height = useSharedValue(0);
  const shown = useSharedValue(open ? 1 : 0);

  useEffect(() => {
    shown.set(
      withTiming(open ? 1 : 0, FOLD, (finished) => {
        'worklet';
        if (finished && !open && !keep) scheduleOnRN(setMounted, false);
      })
    );
  }, [open, keep, shown]);

  const slide = useAnimatedStyle(() => ({ height: height.value * shown.value, opacity: shown.value }));

  if (!mounted) return null;
  return (
    <Animated.View
      pointerEvents={open ? 'auto' : 'none'}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      style={[styles.clip, slide]}
    >
      <View style={styles.content} onLayout={(e) => height.set(e.nativeEvent.layout.height)}>
        {children}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  // Out of the flow: laid out in it, it would be measured against the shut box, at no height at all.
  content: { position: 'absolute', top: 0, left: 0, right: 0 },
});
