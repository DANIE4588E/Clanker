import { useState, type ReactNode } from 'react';
import { Platform, StyleSheet, useWindowDimensions } from 'react-native';
import Animated, { FadeInRight } from 'react-native-reanimated';
import { FOLD } from '@/lib/motion';

/**
 * Pages that replace each other inside a screen. On an iPhone each comes in from the right, or from
 * the left going back up to one of lower `depth`; elsewhere they just change. The first one is simply there.
 */
export function PageStack({ id, depth, children }: { id: string; depth: number; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const [at, setAt] = useState({ id, depth, from: 0 });
  if (at.id !== id) setAt({ id, depth, from: depth < at.depth ? -1 : 1 });
  if (Platform.OS !== 'ios') return children;
  return (
    <Animated.View
      key={at.id}
      style={styles.page}
      entering={
        at.from
          ? FadeInRight.duration(FOLD.duration)
              .easing(FOLD.easing)
              .withInitialValues({ opacity: 0, transform: [{ translateX: at.from * width * 0.35 }] })
          : undefined
      }
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1, minHeight: 0 } });
