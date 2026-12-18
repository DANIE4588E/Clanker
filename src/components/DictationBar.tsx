import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SPEECH_MODELS } from '@/lib/speech/models';
import { useTheme } from '@/lib/theme';
import { useDictation } from '@/store/dictation';

/**
 * The strip above the composer's text around dictation: the review after an automatic polish
 * (with Undo), what went wrong, and a warning that comes up while recording. The recording itself
 * shows in the composer's pill (DictationPill).
 */
export function DictationBar({ owner }: { owner: string }) {
  const { colors } = useTheme();
  const d = useDictation();
  if (d.phase === 'idle' || d.owner !== owner) return null;
  if (d.phase === 'requesting' || d.phase === 'finishing' || (d.phase === 'recording' && !d.error)) return null;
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

  if (d.phase === 'recording') {
    // A part couldn't be transcribed; dictation carries on.
    title = 'Still listening';
    detail = d.error ?? '';
    icon = <Feather name="alert-circle" size={16} color={colors.textSecondary} />;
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
  text: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 14, fontWeight: '600' },
  detail: { fontSize: 12, lineHeight: 16 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 30, paddingHorizontal: 10, borderRadius: 15 },
  pillText: { fontSize: 13, fontWeight: '600' },
});
