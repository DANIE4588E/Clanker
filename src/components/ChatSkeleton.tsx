import { ActivityIndicator, StyleSheet, Text, View, type DimensionValue } from 'react-native';
import Animated, { useReducedMotion } from 'react-native-reanimated';
import { useTheme } from '@/lib/theme';

// CSS animations: they run off the JS thread, so they keep going while the chat is read and laid out.
const APPEAR = { from: { opacity: 0 }, to: { opacity: 1 } };
const PULSE = { from: { opacity: 0.75 }, to: { opacity: 0.35 } };

/** A question's bubble width, then the widths of its reply's lines. Fixed, so a redraw never reshuffles them. */
const TURNS: { ask: DimensionValue; lines: DimensionValue[] }[] = [
  { ask: '46%', lines: ['94%', '88%', '97%', '62%'] },
  { ask: '64%', lines: ['91%', '96%', '45%'] },
  { ask: '38%', lines: ['97%', '90%', '93%', '86%', '54%'] },
  { ask: '56%', lines: ['89%', '95%', '70%'] },
];

type Props = {
  /** How many messages the chat has: a short one starts at the top, a longer one shows its end. */
  count: number;
  /** Says what it's waiting for, when that may take a while. */
  label?: string;
};

/** Placeholder messages for a chat that's being opened. */
export function ChatSkeleton({ count, label }: Props) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const short = count <= 2;
  const bar = { backgroundColor: colors.surfaceHover };
  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label ?? 'Opening chat'}
      pointerEvents="none"
      style={[styles.fill, { animationName: APPEAR, animationDuration: reduceMotion ? 0 : 140, animationTimingFunction: 'ease-out' }]}
    >
      {!!label && (
        <View style={styles.label}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Text style={[styles.labelText, { color: colors.textSecondary }]}>{label}</Text>
        </View>
      )}
      <Animated.View
        style={[
          styles.fill,
          styles.turns,
          styles.dim,
          !short && styles.atEnd,
          !reduceMotion && {
            animationName: PULSE,
            animationDuration: 900,
            animationIterationCount: 'infinite',
            animationDirection: 'alternate',
            animationTimingFunction: 'ease-in-out',
          },
        ]}
      >
        {(short ? TURNS.slice(0, 1) : label ? TURNS.slice(1) : TURNS).map(({ ask, lines }) => (
          <View key={String(ask)} style={styles.turn}>
            <View style={[styles.ask, bar, { width: ask }]} />
            {lines.map((width, i) => (
              <View key={i} style={[styles.line, bar, { width }]} />
            ))}
          </View>
        ))}
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // What doesn't fit is cut off at the top, as the start of a long chat is.
  turns: { overflow: 'hidden', paddingHorizontal: 16, paddingVertical: 12 },
  // Where it stays with reduced motion.
  dim: { opacity: 0.6 },
  atEnd: { justifyContent: 'flex-end' },
  turn: { flexShrink: 0, gap: 12, paddingBottom: 26 },
  ask: { height: 43, borderRadius: 22, alignSelf: 'flex-end', marginBottom: 10 },
  line: { height: 13, borderRadius: 7 },
  label: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 24, paddingTop: 16 },
  labelText: { fontSize: 15, lineHeight: 21, flexShrink: 1 },
});
