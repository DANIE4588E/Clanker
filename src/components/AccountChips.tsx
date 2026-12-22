import Feather from '@expo/vector-icons/Feather';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Endpoint } from '@/lib/providers';
import { accountsOf, accountUsageKey } from '@/lib/subscriptions/router';
import { sessionWindow } from '@/lib/subscriptions/usage';
import { useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';
import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import { usageToneColor } from './SubscriptionUsageCard';

/**
 * Which of a subscription's accounts answers: Auto, or one of them with what it has left. Nothing
 * for a subscription with one account. They scroll sideways in a row, or `wrap` onto more lines.
 */
export function AccountChips({ endpoint, wrap }: { endpoint: Endpoint; wrap?: boolean }) {
  const { colors } = useTheme();
  const byAccount = useSubscriptionUsage((s) => s.byAccount);
  const accounts = accountsOf(endpoint);
  if (accounts.length < 2) return null;
  const manual = endpoint.accountMode === 'manual';
  const activeId = endpoint.activeAccountId ?? accounts[0].id;
  const update = (patch: Partial<Endpoint>) => useSettings.getState().upsertEndpoint({ ...endpoint, ...patch });
  const chip = (on: boolean) => ({
    backgroundColor: on ? colors.segmentThumb : colors.surface,
    borderColor: on ? colors.text : 'transparent',
  });

  const chips = (
    <>
      <Pressable
        onPress={() => update({ accountMode: 'auto' })}
        accessibilityRole="radio"
        accessibilityState={{ checked: !manual }}
        accessibilityLabel="Auto: use the account with the most usage left"
        style={({ pressed }) => [styles.chip, chip(!manual), pressed && { opacity: 0.6 }]}
      >
        <Feather name="shuffle" size={11} color={!manual ? colors.text : colors.textSecondary} />
        <Text style={[styles.text, { color: !manual ? colors.text : colors.textSecondary }]}>Auto</Text>
      </Pressable>
      {accounts.map((acc) => {
        const pct = sessionWindow(byAccount[accountUsageKey(endpoint.id, acc.id)])?.remainingPercent;
        const selected = manual && activeId === acc.id;
        const shortName = (acc.email ?? acc.label).split('@')[0];
        return (
          <Pressable
            key={acc.id}
            onPress={() => update({ accountMode: 'manual', activeAccountId: acc.id })}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={`${shortName}${typeof pct === 'number' ? `, ${pct}% left` : ''}`}
            style={({ pressed }) => [styles.chip, chip(selected), pressed && { opacity: 0.6 }]}
          >
            <Text numberOfLines={1} style={[styles.text, { color: selected ? colors.text : colors.textSecondary }]}>
              {shortName}
            </Text>
            {typeof pct === 'number' && (
              <Text style={[styles.pct, { color: pct <= 25 ? usageToneColor(pct, colors) : colors.textTertiary }]}>{pct}%</Text>
            )}
          </Pressable>
        );
      })}
    </>
  );
  if (wrap) return <View style={styles.wrap}>{chips}</View>;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} style={styles.row}>
      {chips}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: { flexGrow: 0, flexShrink: 0, marginTop: 4, marginBottom: 6 },
  chips: { gap: 6, paddingHorizontal: 20 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 5,
    maxWidth: 170,
  },
  text: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  pct: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
