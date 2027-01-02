import { Stack, useLocalSearchParams } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Row, Section } from '@/components/Form';
import { brandOfEndpoint, brandOfModel, friendlyModelName } from '@/lib/modelNames';
import { PROVIDER_LABELS } from '@/lib/providers';
import { useTheme } from '@/lib/theme';
import { resolveTaskModel, useSettings, type ModelRef } from '@/store/settings';

const same = (a: ModelRef, b: ModelRef) => a.endpointId === b.endpointId && a.model === b.model;

/**
 * Settings → Agent → Subagents → Default subagent model (mode=default, pick one) or Models agents may
 * choose (mode=choices, tick any number).
 */
export default function SubagentModelsScreen() {
  const { colors } = useTheme();
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const choosing = mode === 'choices';
  const endpoints = useSettings((s) => s.endpoints);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const chosen = useSettings((s) => s.subagentModel);
  const choices = useSettings((s) => s.subagentModels);
  const valid = resolveTaskModel(endpoints, chosen) ? chosen : null;
  const all = endpoints.flatMap((e) => e.models.map((model) => ({ endpointId: e.id, model })));
  const ticked = choices.filter((r) => all.some((a) => same(a, r)));

  const toggle = (ref: ModelRef) => {
    const s = useSettings.getState();
    const on = s.subagentModels.some((r) => same(r, ref));
    s.setSubagentModels(on ? s.subagentModels.filter((r) => !same(r, ref)) : [...s.subagentModels, ref]);
  };

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: choosing ? 'Models agents may choose' : 'Default subagent model' }} />
      <Text style={[styles.intro, { color: colors.textTertiary }]}>
        {choosing
          ? 'Models can pick any of these for each subagent they start, by its model name. With none ticked, subagents always run on the default subagent model.'
          : 'Subagents run on this model unless the model starting them picks one of the models agents may choose.'}
      </Text>

      {choosing ? (
        <View style={styles.actions}>
          <Pressable onPress={() => useSettings.getState().setSubagentModels(all)} hitSlop={8} accessibilityRole="button">
            <Text style={[styles.action, { color: colors.link }]}>Select all</Text>
          </Pressable>
          <Pressable onPress={() => useSettings.getState().setSubagentModels([])} hitSlop={8} accessibilityRole="button">
            <Text style={[styles.action, { color: colors.link }]}>Select none</Text>
          </Pressable>
          <Text style={[styles.count, { color: colors.textTertiary }]}>{ticked.length} selected</Text>
        </View>
      ) : (
        <Section footer={endpoints.length ? undefined : 'Add a provider to choose a different model.'}>
          <Row
            icon="corner-down-right"
            title="The chat's model"
            detail="Whichever model the chat uses"
            selected={!valid}
            accessibilityRole="radio"
            accessibilityState={{ checked: !valid }}
            onPress={() => useSettings.getState().setSubagentModel(null)}
          />
        </Section>
      )}

      {endpoints
        .filter((e) => e.models.length)
        .map((e) => (
          <Section key={e.id} title={friendly ? e.name : `${e.name} · ${PROVIDER_LABELS[e.type]}`}>
            {e.models.map((m) => {
              const ref = { endpointId: e.id, model: m };
              const selected = choosing ? ticked.some((r) => same(r, ref)) : !!valid && same(valid, ref);
              return (
                <Row
                  key={m}
                  brand={friendly ? brandOfModel(m) ?? brandOfEndpoint(e) : undefined}
                  icon={friendly ? undefined : 'cpu'}
                  title={friendly ? friendlyModelName(m) || m : m}
                  detail={friendly && friendlyModelName(m) && friendlyModelName(m) !== m ? m : undefined}
                  selected={selected}
                  accessibilityRole={choosing ? 'button' : 'radio'}
                  accessibilityState={choosing ? { selected } : { checked: selected }}
                  onPress={() => (choosing ? toggle(ref) : useSettings.getState().setSubagentModel(ref))}
                />
              );
            })}
          </Section>
        ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  intro: { fontSize: 13, lineHeight: 18, marginHorizontal: 16, marginBottom: 20 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 20, marginHorizontal: 16, marginBottom: 20 },
  action: { fontSize: 15, fontWeight: '500' },
  count: { fontSize: 13, marginLeft: 'auto' },
});
