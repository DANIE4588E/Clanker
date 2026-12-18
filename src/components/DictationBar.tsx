import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { SPEECH_MODELS } from '@/lib/speech/models';
import { useTheme } from '@/lib/theme';
import { formatElapsed, useDictation } from '@/store/dictation';

/**
 * The strip above the composer while dictating: microphone level, timer, what the model is
 * doing, and Cancel / Done. Also the short review strip after an automatic polish, with Undo.
 */
export function DictationBar({ owner }: { owner: string }) {
  const { colors } = useTheme();
  const d = useDictation();
  if (d.phase === 'idle' || d.owner !== owner) return null;
  const modelName = d.model ? SPEECH_MODELS[d.model].name : 'On-device';

  const pill = (label: string, icon: keyof typeof Feather.glyphMap, onPress: () => void, primary = false) => (
    <Pressable
      key={label}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      style={({ pressed }) => [
        styles.pill,
        { backgroundColor: primary ? colors.text : colors.surface },
        pressed && { opacity: 0.6 },
      ]}
    >
      <Feather name={icon} size={14} color={primary ? colors.background : colors.textSecondary} />
      <Text style={[styles.pillText, { color: primary ? colors.background : colors.textSecondary }]}>{label}</Text>
    </Pressable>
  );

  let title = '';
  let detail = modelName;
  let icon: React.ReactNode = null;
  let actions: React.ReactNode = null;

  if (d.phase === 'requesting') {
    title = 'Starting microphone…';
    icon = <ActivityIndicator size="small" color={colors.textSecondary} />;
    actions = pill('Cancel', 'x', () => d.cancel());
  } else if (d.phase === 'recording') {
    title = `Listening… ${formatElapsed(d.elapsedMs)}`;
    const amp = Math.min(1, d.level * 18);
    icon = (
      <View style={styles.meter} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {[0.45, 0.8, 1, 0.8, 0.45].map((f, i) => (
          <View key={i} style={[styles.levelBar, { height: 4 + Math.round(14 * amp * f), backgroundColor: colors.accent }]} />
        ))}
      </View>
    );
    detail = `${modelName} · on-device${d.rtf ? ` · ${d.rtf.toFixed(1)}× realtime` : ''}`;
    actions = (
      <>
        {pill('Cancel', 'x', () => d.cancel())}
        {pill('Done', 'check', () => d.stop(), true)}
      </>
    );
  } else if (d.phase === 'finishing') {
    title = d.polishing ? 'Polishing…' : d.busy ? 'Transcribing the last words…' : 'Finishing…';
    detail = `${modelName} · on-device`;
    icon = <ActivityIndicator size="small" color={colors.textSecondary} />;
    actions = pill('Cancel', 'x', () => d.cancel());
  } else if (d.phase === 'review') {
    title = 'Polished for spelling and punctuation';
    detail = 'Your words are in the composer. Undo brings back the raw transcript.';
    icon = <Feather name="check" size={16} color={colors.textSecondary} />;
    actions = (
      <>
        {pill('Undo', 'rotate-ccw', () => d.undoPolish())}
        {pill('Keep', 'check', () => d.dismiss(), true)}
      </>
    );
  } else if (d.phase === 'error') {
    title = "Couldn't dictate";
    detail = d.error ?? 'Something went wrong.';
    icon = <Feather name="alert-circle" size={16} color={colors.textSecondary} />;
    const needsSettings = /Settings → Voice/.test(d.error ?? '');
    actions = (
      <>
        {needsSettings && pill('Open Voice settings', 'settings', () => { d.dismiss(); router.push('/settings/voice' as never); })}
        {!needsSettings && pill('Try again', 'rotate-ccw', () => void d.retry())}
        {pill('Dismiss', 'x', () => d.dismiss())}
      </>
    );
  }

  return (
    <View style={[styles.bar, { backgroundColor: colors.surface, borderColor: colors.border }]} accessibilityLiveRegion="polite">
      <View style={styles.icon}>{icon}</View>
      <View style={styles.text}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[styles.detail, { color: colors.textTertiary }]} numberOfLines={2}>
          {detail}
        </Text>
        {!!d.error && d.phase === 'recording' && (
          <Text style={[styles.detail, { color: colors.textSecondary }]} numberOfLines={2}>
            {d.error}
          </Text>
        )}
      </View>
      <View style={styles.actions}>{actions}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 8,
    marginTop: 8,
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 8,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  icon: { width: 24, alignItems: 'center', justifyContent: 'center' },
  meter: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 20 },
  levelBar: { width: 3, borderRadius: 1.5 },
  text: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 14, fontWeight: '600' },
  detail: { fontSize: 12, lineHeight: 16 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: 15 },
  pillText: { fontSize: 13, fontWeight: '600' },
});
