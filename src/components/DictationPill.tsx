import Feather from '@expo/vector-icons/Feather';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useTheme } from '@/lib/theme';
import { desktopConfig } from '@/platform/desktop';
import { useDictation } from '@/store/dictation';

/** One bar of the wave, and the space after it. */
const BAR = 2;
const GAP = 3;
/** How often the wave moves on by a bar. The recorder's level comes in more slowly, so it's smoothed. */
const TICK_MS = 70;
/** The tallest bar, and the dot a quiet moment leaves. */
const WAVE_HEIGHT = 28;
const DOT = 2;

/**
 * The composer while dictating: Cancel on the left, the microphone's level running right to left
 * across the middle, then Stop (keep the words in the draft) and Send (finish, then send them).
 */
export function DictationPill({
  height,
  button,
  pad,
  sending,
  onSend,
  onCancel,
}: {
  height: number;
  button: number;
  pad: number;
  /** Send was tapped and waits for the last words. */
  sending: boolean;
  onSend: () => void;
  onCancel: () => void;
}) {
  const { colors } = useTheme();
  const phase = useDictation((s) => s.phase);
  const recording = phase === 'recording';
  const finishing = phase === 'finishing';
  const circle = { width: button, height: button, borderRadius: button / 2 };

  return (
    <View style={[styles.row, { height, paddingHorizontal: pad, backgroundColor: colors.composer }]}>
      <Pressable
        onPress={onCancel}
        hitSlop={6}
        style={({ pressed }) => [styles.button, circle, { borderColor: colors.border }, pressed && { opacity: 0.5 }]}
        accessibilityRole="button"
        accessibilityLabel="Cancel dictation"
        accessibilityHint="Discards what was said"
      >
        <Feather name="x" size={20} color={colors.text} />
      </Pressable>
      <Wave active={recording} color={colors.textSecondary} quiet={colors.textTertiary} />
      <Pressable
        onPress={() => useDictation.getState().stop()}
        disabled={finishing}
        hitSlop={6}
        style={({ pressed }) => [styles.button, circle, { borderColor: colors.border }, pressed && { opacity: 0.5 }]}
        accessibilityRole="button"
        accessibilityLabel={finishing ? 'Finishing dictation' : 'Stop dictation'}
        accessibilityHint="Keeps the words in the draft"
        accessibilityState={{ busy: finishing }}
        {...({ title: `Stop (${desktopConfig()?.os === 'macos' ? 'Cmd' : 'Ctrl'}+Shift+M)` } as object)}
      >
        {finishing && !sending ? (
          <ActivityIndicator size="small" color={colors.text} />
        ) : (
          <View style={[styles.stop, { backgroundColor: colors.text }]} />
        )}
      </Pressable>
      <Pressable
        onPress={onSend}
        disabled={sending}
        hitSlop={6}
        style={({ pressed }) => [styles.button, circle, styles.send, { backgroundColor: colors.accent }, pressed && { opacity: 0.75 }]}
        accessibilityRole="button"
        accessibilityLabel={sending ? 'Sending' : 'Send'}
        accessibilityHint="Finishes dictating and sends the message"
        accessibilityState={{ busy: sending }}
      >
        {sending ? <ActivityIndicator size="small" color={colors.accentFg} /> : <Feather name="arrow-up" size={20} color={colors.accentFg} />}
      </Pressable>
    </View>
  );
}

/** The level so far, newest on the right; quiet stretches show as a row of dots. */
function Wave({ active, color, quiet }: { active: boolean; color: string; quiet: string }) {
  const [slots, setSlots] = useState(0);
  const [bars, setBars] = useState<number[]>([]);
  const slotsRef = useRef(0);
  const smooth = useRef(0);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      // About what the old five-bar meter showed at full height, eased so quiet speech still moves.
      const amp = Math.min(1, Math.pow(useDictation.getState().level * 18, 0.75));
      smooth.current += (amp - smooth.current) * 0.5;
      const v = smooth.current < 0.05 ? 0 : smooth.current * (0.55 + 0.45 * Math.random());
      setBars((prev) => {
        const keep = Math.max(0, slotsRef.current - 1);
        return [...(prev.length > keep ? prev.slice(prev.length - keep) : prev), v];
      });
    }, TICK_MS);
    return () => clearInterval(id);
  }, [active]);

  const onLayout = (e: LayoutChangeEvent) => {
    const n = Math.max(0, Math.floor((e.nativeEvent.layout.width + GAP) / (BAR + GAP)));
    slotsRef.current = n;
    setSlots(n);
  };

  const shown = bars.slice(Math.max(0, bars.length - slots));
  const heights = [...new Array<number>(Math.max(0, slots - shown.length)).fill(0), ...shown];
  return (
    <View style={styles.wave} onLayout={onLayout} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {heights.map((v, i) => {
        const h = Math.max(DOT, Math.round(v * WAVE_HEIGHT));
        return <View key={i} style={[styles.bar, { height: h, backgroundColor: h > DOT ? color : quiet }]} />;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  button: { alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  send: { borderWidth: 0 },
  stop: { width: 12, height: 12, borderRadius: 2 },
  wave: {
    flex: 1,
    height: WAVE_HEIGHT,
    marginHorizontal: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: GAP,
    overflow: 'hidden',
  },
  bar: { width: BAR, borderRadius: BAR / 2 },
});
