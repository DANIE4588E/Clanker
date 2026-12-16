import Feather from '@expo/vector-icons/Feather';
import { useEffect } from 'react';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

const TURN = { duration: 1100, easing: Easing.linear };

/** The sync icon, turning: something is being brought in step with a paired device. */
export function SyncIcon({ size, color }: { size: number; color: string }) {
  const reduceMotion = useReducedMotion();
  const turn = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    turn.set(0);
    turn.set(withRepeat(withTiming(1, TURN), -1));
    return () => cancelAnimation(turn);
  }, [reduceMotion, turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  return (
    <Animated.View style={[{ width: size, height: size }, style]} accessibilityRole="progressbar" accessibilityLabel="Syncing">
      <Feather name="refresh-cw" size={size} color={color} />
    </Animated.View>
  );
}
