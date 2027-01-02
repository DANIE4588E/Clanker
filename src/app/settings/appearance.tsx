import { ScrollView, StyleSheet, View } from 'react-native';
import { Section, ToggleRow } from '@/components/Form';
import { SegmentedControl } from '@/components/SegmentedControl';
import { useTheme } from '@/lib/theme';
import { useSettings, type ChatDetail, type ThemePreference } from '@/store/settings';

const THEMES: { value: ThemePreference; label: string; icon: 'smartphone' | 'sun' | 'moon' }[] = [
  { value: 'system', label: 'System', icon: 'smartphone' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

const DETAILS: { value: ChatDetail; label: string }[] = [
  { value: 'compact', label: 'Compact' },
  { value: 'normal', label: 'Normal' },
  { value: 'detailed', label: 'Detailed' },
  { value: 'verbose', label: 'Verbose' },
];

const DETAIL_FOOTERS: Record<ChatDetail, string> = {
  compact: 'Work stays collapsed, with the current step shown while the model works. When it finishes, only "Worked for…" remains. Tap to look inside.',
  normal: 'Work opens while the model works, with its summaries collapsed. Everything collapses when it finishes.',
  detailed: 'Work opens with the current summary expanded. When the next summary starts, the previous one collapses. Everything collapses when it finishes.',
  verbose: 'Work and all summaries open while the model works. Summary headers stay visible: tap one to collapse or reopen just that group. When it finishes, only the summaries collapse; work stays open.',
};

/** Settings → Appearance: theme, model names, the new chat screen, chat text selection, special effects and what shows alongside replies. */
export default function AppearanceScreen() {
  const { colors } = useTheme();
  const theme = useSettings((s) => s.theme);
  const setTheme = useSettings((s) => s.setTheme);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const setFriendly = useSettings((s) => s.setFriendlyModelNames);
  const contextUsage = useSettings((s) => s.contextUsage);
  const setContextUsage = useSettings((s) => s.setContextUsage);
  const decodeSpeed = useSettings((s) => s.decodeSpeed);
  const setDecodeSpeed = useSettings((s) => s.setDecodeSpeed);
  const cacheHits = useSettings((s) => s.cacheHits);
  const setCacheHits = useSettings((s) => s.setCacheHits);
  const activityCalendar = useSettings((s) => s.activityCalendar);
  const setActivityCalendar = useSettings((s) => s.setActivityCalendar);
  const textSelection = useSettings((s) => s.textSelection);
  const setTextSelection = useSettings((s) => s.setTextSelection);
  const specialEffects = useSettings((s) => s.specialEffects);
  const setSpecialEffects = useSettings((s) => s.setSpecialEffects);
  const chatDetail = useSettings((s) => s.chatDetail);
  const setChatDetail = useSettings((s) => s.setChatDetail);

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Section title="Theme">
        <View style={styles.segment}>
          <SegmentedControl options={THEMES} value={theme} onChange={setTheme} />
        </View>
      </Section>

      <Section title="Models">
        <ToggleRow
          icon="aperture"
          title="User-friendly model names"
          detail="Show provider logos and tidy names instead of long model and provider ids"
          value={friendly}
          onValueChange={setFriendly}
        />
      </Section>

      <Section title="New chat">
        <ToggleRow
          icon="calendar"
          title="Activity calendar"
          detail="Show your recent token use on the new chat screen"
          value={activityCalendar}
          onValueChange={setActivityCalendar}
        />
      </Section>

      <Section title="Chat">
        <ToggleRow
          icon="type"
          title="Text selection"
          detail="Hold chat text to select it, copy it or ask Clanker about it"
          value={textSelection}
          onValueChange={setTextSelection}
        />
        <ToggleRow
          icon="star"
          title="Special effects"
          detail="Turn the background into a starry night sky while effort is at its highest"
          value={specialEffects}
          onValueChange={setSpecialEffects}
        />
      </Section>

      <Section title="Reply detail" footer={DETAIL_FOOTERS[chatDetail]}>
        <View style={styles.segment}>
          <SegmentedControl options={DETAILS} value={chatDetail} onChange={setChatDetail} />
        </View>
      </Section>

      <Section title="Chat details">
        <ToggleRow
          icon="bar-chart-2"
          title="Context meter"
          detail="Show how much of the model's context a chat uses"
          value={contextUsage}
          onValueChange={setContextUsage}
        />
        <ToggleRow
          icon="zap"
          title="Decode speed"
          detail="Show tokens per second under replies"
          value={decodeSpeed}
          onValueChange={setDecodeSpeed}
        />
        <ToggleRow
          icon="database"
          title="Cache hits"
          detail="Show how much of the prompt the backend had cached"
          value={cacheHits}
          onValueChange={setCacheHits}
        />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  segment: { padding: 12 },
});
