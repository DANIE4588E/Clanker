import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { friendlyModelName } from '@/lib/modelNames';
import { useTheme } from '@/lib/theme';
import { missingOrchestratorSides, useSettings } from '@/store/settings';

export default function OrchestratorPairsScreen() {
  const { colors: c, scheme } = useTheme();
  const endpoints = useSettings((s) => s.endpoints);
  const pairs = useSettings((s) => s.orchestrators);
  const active = useSettings((s) => s.activeOrchestratorId);
  const select = useSettings((s) => s.setActiveOrchestrator);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const available = endpoints.some((e) => e.models.length);
  const add = () => router.push(available ? '/settings/orchestrator-editor' : '/settings/providers');
  const action = (
    <Pressable
      accessibilityRole="button"
      onPress={add}
      style={({ pressed }) => [s.add, { backgroundColor: c.sendBg, opacity: pressed ? 0.7 : 1 }]}
    >
      <Feather name="plus" size={17} color={c.sendFg} />
      <Text style={[s.button, { color: c.sendFg }]}>{available ? 'New pair' : 'Add provider'}</Text>
    </Pressable>
  );
  const teal = scheme === 'dark' ? '#69D5C0' : '#087965';
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.page}>
      {!pairs.length ? (
        <View style={s.empty}>
          <View style={s.symbol}>
            <View style={[s.mark, { backgroundColor: c.accentText + '1A' }]}>
              <Feather name="compass" size={25} color={c.accentText} />
            </View>
            <Feather name="repeat" size={18} color={c.textSecondary} />
            <View style={[s.mark, { backgroundColor: teal + '1A' }]}>
              <Feather name="zap" size={25} color={teal} />
            </View>
          </View>
          <Text style={[s.title, { color: c.text }]}>Pair two models</Text>
          <Text style={[s.explain, { color: c.textSecondary }]}>
            {available
              ? 'Choose a planner to guide and review the work, and a faster executor to run tools. Pick the pair like any model in chat.'
              : 'Connect a provider with tool-capable models to create your first pair.'}
          </Text>
          {action}
        </View>
      ) : (
        <>
          <View style={s.header}>
            <Text style={[s.title, { color: c.text }]}>Your pairs</Text>
            {action}
          </View>
          <Text style={[s.caption, { color: c.textSecondary }]}>Select a pair for new chats on this device.</Text>
          <View style={[s.list, { backgroundColor: c.sidebar, borderColor: c.border }]}>
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: !active }}
              onPress={() => select(undefined)}
              style={({ pressed }) => [s.single, pressed && { backgroundColor: c.surfaceHover }]}
            >
              <Feather name="box" size={18} color={c.textSecondary} />
              <Text style={[s.name, { color: c.text }]}>Single model</Text>
              {!active && <Feather name="check" size={19} color={c.link} />}
            </Pressable>
            {pairs.map((pair) => {
              const selected = pair.id === active;
              const missing = missingOrchestratorSides(endpoints, pair);
              const edit = () => router.push({ pathname: '/settings/orchestrator-editor', params: { id: pair.id } });
              return (
                <View
                  key={pair.id}
                  style={[s.row, { borderColor: c.border, backgroundColor: selected ? c.accentText + '0D' : undefined }]}
                >
                  <Pressable
                    accessibilityRole={missing.length ? 'button' : 'radio'}
                    accessibilityState={{ checked: selected }}
                    onPress={missing.length ? edit : () => select(pair.id)}
                    style={({ pressed }) => [s.pick, pressed && { opacity: 0.6 }]}
                  >
                    <View style={s.line}>
                      <Text numberOfLines={1} style={[s.name, { color: c.text }]}>
                        {pair.name}
                      </Text>
                      {selected && <Feather name="check" size={19} color={c.link} />}
                    </View>
                    {(['planner', 'executor'] as const).map((role) => {
                      const { model } = pair[role];
                      const lost = missing.includes(role);
                      return (
                        <View key={role} style={s.line}>
                          <Feather
                            name={role === 'planner' ? 'compass' : 'zap'}
                            color={role === 'planner' ? c.accentText : teal}
                            size={14}
                          />
                          <Text style={[s.role, { color: c.textSecondary }]}>
                            {role === 'planner' ? 'Planner' : 'Executor'}
                          </Text>
                          <Text numberOfLines={1} style={[s.model, { color: lost ? c.danger : c.text }]}>
                            {lost ? 'Choose a model' : (friendly && friendlyModelName(model)) || model}
                          </Text>
                        </View>
                      );
                    })}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${pair.name}`}
                    onPress={edit}
                    style={({ pressed }) => [s.edit, pressed && { backgroundColor: c.surfaceHover }]}
                  >
                    <Feather name="edit-2" size={16} color={c.textSecondary} />
                  </Pressable>
                </View>
              );
            })}
          </View>
          <View style={s.note}>
            <Feather name="refresh-cw" size={13} color={c.textSecondary} />
            <Text style={[s.meta, { color: c.textSecondary }]}>Pairs sync across devices. Your selection stays local.</Text>
          </View>
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  page: { width: '100%', maxWidth: 610, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 24, paddingBottom: 54 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  title: { fontSize: 23, fontWeight: '600', letterSpacing: -0.6 },
  caption: { fontSize: 14, lineHeight: 20, marginTop: 6, marginBottom: 20 },
  add: { minHeight: 42, borderRadius: 21, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 6 },
  button: { fontSize: 14, fontWeight: '600' },
  list: { borderRadius: 19, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  single: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 18, minHeight: 56, gap: 12 },
  row: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingRight: 5 },
  pick: { flex: 1, gap: 8, paddingLeft: 18, paddingVertical: 17 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flex: 1, fontSize: 16, fontWeight: '600', letterSpacing: -0.25 },
  role: { fontSize: 13, minWidth: 58 },
  model: { flex: 1, fontSize: 14 },
  edit: { width: 44, height: 44, marginTop: 5, justifyContent: 'center', alignItems: 'center', borderRadius: 22 },
  note: { flexDirection: 'row', gap: 8, marginTop: 16, paddingHorizontal: 3, alignItems: 'baseline' },
  meta: { fontSize: 13, flex: 1, lineHeight: 19 },
  empty: { paddingTop: 60, alignItems: 'center', gap: 12 },
  explain: { fontSize: 15, maxWidth: 340, lineHeight: 22, textAlign: 'center', marginBottom: 12 },
  symbol: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  mark: { width: 54, height: 54, alignItems: 'center', justifyContent: 'center', borderRadius: 18 },
});
