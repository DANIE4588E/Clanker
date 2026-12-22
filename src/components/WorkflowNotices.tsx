import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { runViewed, useFlowNotices, useViewedRuns } from '@/lib/workflows/asks';
import { seenRun } from '@/lib/workflows/launch';
import { useFlowHistory } from '@/store/workflows';
import { showWorkflowRun } from './WorkflowLink';

/**
 * A card over the app when a workflow's agent asks something or a run fails while its run isn't
 * the one open. With the app in the background, lib/notifications tells the user instead.
 */
export function WorkflowNotices() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWideLayout();
  const viewed = useViewedRuns((s) => s.ids);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const list = useFlowNotices().filter((n) => !dismissed.has(n.id) && !runViewed(n.runId, viewed));
  const top = list[0];
  if (!top) return null;
  const asking = top.kind === 'question';
  const color = asking ? colors.accentText : colors.danger;
  const dismiss = () => (asking ? setDismissed(new Set([...dismissed, top.id])) : seenRun(top.runId));
  return (
    <View pointerEvents="box-none" style={[styles.wrap, wide ? styles.wide : styles.narrow, { top: insets.top + (wide ? 16 : 60) }]}>
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[
          styles.card,
          { backgroundColor: colors.surface, borderColor: colors.border },
          Platform.OS === 'web' ? ({ boxShadow: '0 10px 30px rgba(0,0,0,0.18)' } as object) : { elevation: 8 },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${top.title}. ${asking ? 'Answer' : 'View run'}`}
          onPress={() => showWorkflowRun(top.runId, useFlowHistory.getState().runs[top.runId]?.chatId)}
          style={({ pressed }) => [styles.main, pressed && { opacity: 0.6 }]}
        >
          <Feather name={asking ? 'help-circle' : 'alert-circle'} size={18} color={color} style={styles.icon} />
          <View style={styles.text}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
              {top.title}
            </Text>
            {!!top.body && (
              <Text numberOfLines={2} style={[styles.body, { color: colors.textSecondary }]}>
                {top.body}
              </Text>
            )}
            <Text style={[styles.action, { color }]}>
              {asking ? 'Answer' : 'View run'}
              {list.length > 1 ? `  ·  ${list.length - 1} more` : ''}
            </Text>
          </View>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={8} onPress={dismiss} style={styles.close}>
          <Feather name="x" size={16} color={colors.textTertiary} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', zIndex: 50 },
  // Under the header, so its back button stays in reach.
  narrow: { left: 10, right: 10 },
  wide: { right: 16, width: 360 },
  card: { flexDirection: 'row', alignItems: 'flex-start', borderWidth: 1, borderRadius: 14 },
  main: { flex: 1, minWidth: 0, flexDirection: 'row', gap: 10, padding: 13, paddingRight: 4 },
  icon: { marginTop: 1 },
  text: { flex: 1, minWidth: 0, gap: 3 },
  title: { fontSize: 14.5, fontWeight: '600' },
  body: { fontSize: 13, lineHeight: 18 },
  action: { fontSize: 13, fontWeight: '600', marginTop: 2 },
  close: { width: 36, height: 40, alignItems: 'center', justifyContent: 'center' },
});
