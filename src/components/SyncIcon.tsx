import Feather from '@expo/vector-icons/Feather';
import Animated, { steps, useReducedMotion } from 'react-native-reanimated';

// A CSS animation, so the turning costs no JavaScript (see ThinkingIndicator).
const TURN = { from: { transform: [{ rotate: '0deg' }] }, to: { transform: [{ rotate: '360deg' }] } };

/** The sync icon, turning: something is being brought in step with a paired device. */
export function SyncIcon({ size, color }: { size: number; color: string }) {
  const reduceMotion = useReducedMotion();
  return (
    <Animated.View
      style={[
        { width: size, height: size },
        !reduceMotion && { animationName: TURN, animationDuration: 1100, animationIterationCount: 'infinite', animationTimingFunction: steps(33) },
      ]}
      accessibilityRole="progressbar"
      accessibilityLabel="Syncing"
    >
      <Feather name="refresh-cw" size={size} color={color} />
    </Animated.View>
  );
}
