import { useFocusEffect } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';

/** Paint the route and install its chat layer before reading history or mounting a composer.
 * `placeholder` shows meanwhile in place of a spinner with the label.
 * A project pushed underneath a chat needn't build its list until the user goes back to it. */
export function Opening({ label, children, immediate, placeholder }: { label: string; children: ReactNode; immediate?: boolean; placeholder?: ReactNode }) {
  const { colors } = useTheme();
  const [ready, setReady] = useState(false);
  useFocusEffect(useCallback(() => {
    if (ready) return;
    if (immediate) {
      // Wait for the parent's layout effect to install the new chat layer, not two
      // animation frames (which may be throttled in a desktop window).
      let active = true;
      queueMicrotask(() => { if (active) setReady(true); });
      return () => { active = false; };
    }
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, immediate]));
  if (ready) return children;
  if (placeholder) return placeholder;
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: colors.background }}>
      <ActivityIndicator color={colors.textSecondary} />
      <Text style={{ color: colors.textSecondary }}>{label}</Text>
    </View>
  );
}
