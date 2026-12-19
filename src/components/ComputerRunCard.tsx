import Feather from '@expo/vector-icons/Feather';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import { useComputerSession } from '@/store/computer';

/**
 * The chat's strip for a running computer session: what the model is doing, whether it is live
 * or working through tools, and Stop / Resume. The orb on screen shows the same caption.
 */
export function ComputerRunCard({ owner }: { owner?: string | null }) {
  const { colors } = useTheme();
  const session = useComputerSession();
  const active =
    session.phase === 'running' || session.phase === 'awaiting_user' || session.phase === 'paused_takeover' || session.phase === 'starting';
  if (!active) return null;
  // Only the chat that started the session shows it.
  if (owner && session.conversationId && session.conversationId !== owner) return null;

  const live = session.driver !== 'shell';
  const paused = session.phase === 'paused_takeover';
  const waiting = session.phase === 'awaiting_user';
  const title = paused
    ? 'Paused — you have the mouse and keyboard'
    : waiting
      ? 'Waiting for your answer'
      : session.phase === 'starting'
        ? 'Starting…'
        : session.driver === 'live'
          ? 'Live mode: computer use'
          : session.driver === 'voice'
            ? 'Listening: computer use'
            : 'Using the computer';

  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} accessibilityLiveRegion="polite">
      <View style={[styles.icon, { backgroundColor: paused || waiting ? 'rgba(251,191,36,0.18)' : 'rgba(96,165,250,0.18)' }]}>
        {session.phase === 'starting' ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <Feather name={live ? 'radio' : 'mouse-pointer'} size={15} color={paused || waiting ? '#d97706' : '#3b82f6'} />
        )}
      </View>
      <View style={styles.text}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[styles.caption, { color: colors.textTertiary }]} numberOfLines={2}>
          {session.caption || '…'}
        </Text>
      </View>
      {paused && (
        <Pressable
          onPress={() => void session.resume()}
          style={({ pressed }) => [styles.pill, { backgroundColor: colors.surfaceHover ?? colors.surface }, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel="Resume computer use"
        >
          <Feather name="play" size={13} color={colors.textSecondary} />
          <Text style={[styles.pillText, { color: colors.textSecondary }]}>Resume</Text>
        </Pressable>
      )}
      <Pressable
        onPress={() => void session.stop()}
        style={({ pressed }) => [styles.pill, styles.stop, pressed && { opacity: 0.7 }]}
        accessibilityRole="button"
        accessibilityLabel="Stop computer use"
      >
        <Feather name="square" size={11} color={colors.background} />
        <Text style={[styles.pillText, { color: colors.background }]}>Stop</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 8,
    marginTop: 8,
    paddingVertical: 8,
    paddingLeft: 10,
    paddingRight: 8,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  icon: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 14, fontWeight: '600' },
  caption: { fontSize: 12, lineHeight: 16 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: 15 },
  stop: { backgroundColor: '#f59e0b' },
  pillText: { fontSize: 13, fontWeight: '600' },
});
