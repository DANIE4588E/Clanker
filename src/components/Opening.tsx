import { useFocusEffect } from 'expo-router';
import { useCallback, useState, type ReactNode } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';

/** Paint the route and install its chat layer before reading history or mounting a composer.
 * A project pushed underneath a chat needn't build its list until the user goes back to it. */
export function Opening({ label, children }: { label: string; children: ReactNode }) {
  const { colors } = useTheme();
  const [ready, setReady] = useState(false);
  useFocusEffect(useCallback(() => {
    if (ready) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setReady(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [ready]));
  if (ready) return children;
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: colors.background }}>
      <ActivityIndicator color={colors.textSecondary} />
      <Text style={{ color: colors.textSecondary }}>{label}</Text>
    </View>
  );
}
