import Feather from '@expo/vector-icons/Feather';
import { Pressable, StyleSheet, Text } from 'react-native';
import Animated, { steps, useReducedMotion } from 'react-native-reanimated';
import { useTheme } from '@/lib/theme';

function thoughtLabel(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `Thought for ${s}s`;
  return `Thought for ${Math.floor(s / 60)}m ${s % 60}s`;
}

// A CSS animation, not a shared value: on the web those run in JavaScript and restyle the page every
// frame, which took a third of a core for as long as a reply was thinking. Stepped, so that a fast
// display (240 Hz) doesn't draw it 240 times a second: about 20 look the same.
const PULSE = {
  from: { transform: [{ scale: 0.5 }], opacity: 0.65 },
  to: { transform: [{ scale: 1 }], opacity: 1 },
};

type Props = {
  /** True while the model is thinking (no answer tokens yet). */
  thinking: boolean;
  expanded: boolean;
  /** False while there are no streamed thoughts to show; taps are then a no-op. */
  toggleable: boolean;
  thoughtMs?: number;
  /** In place of "Thinking…", for a wait that isn't thinking, such as a model loading. */
  label?: string;
  onToggle: () => void;
};

/** The pulsing "Thinking…" pill. Tapping it shows or hides the model's streamed thoughts. */
export function ThinkingIndicator({ thinking, expanded, toggleable, thoughtMs, label, onToggle }: Props) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  return (
    <Pressable
      onPress={onToggle}
      disabled={!toggleable}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={thinking ? 'Show or hide thinking' : 'Show or hide thoughts'}
      style={({ pressed }) => [styles.pill, pressed && toggleable && { opacity: 0.6 }]}
    >
      <Animated.View
        style={[
          styles.dot,
          { backgroundColor: colors.textSecondary },
          thinking && !reduceMotion && {
            animationName: PULSE,
            animationDuration: 650,
            animationIterationCount: 'infinite',
            animationDirection: 'alternate',
            animationTimingFunction: steps(12),
          },
        ]}
      />
      <Text style={[styles.label, { color: colors.textSecondary }]}>
        {label ?? (thinking ? 'Thinking…' : thoughtMs ? thoughtLabel(thoughtMs) : 'Thoughts')}
      </Text>
      {toggleable && (
        <Feather
          name="chevron-down"
          size={14}
          color={colors.textSecondary}
          style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}
        />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, marginLeft: 2, alignSelf: 'flex-start' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  label: { fontSize: 15, fontWeight: '500' },
});
