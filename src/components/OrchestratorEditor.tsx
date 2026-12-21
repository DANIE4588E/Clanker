import Feather from '@expo/vector-icons/Feather';
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { confirm } from '@/components/Dialogs';
import { Input } from '@/components/Form';
import { OrchestratorDropdown } from '@/components/OrchestratorDropdown';
import { friendlyModelName } from '@/lib/modelNames';
import { defaultEffort, describeEffort } from '@/lib/providers/effort';
import { useTheme } from '@/lib/theme';
import {
  ORCHESTRATOR_NAME_MAX,
  resolveOrchestratorEffort,
  useSettings,
  type ModelRef,
  type OrchestratorPair,
} from '@/store/settings';

type Choice = OrchestratorPair['planner'];
const keyOf = (ref: ModelRef) => JSON.stringify([ref.endpointId, ref.model]);
const levelName = (level: string) =>
  ['off', 'none'].includes(level) ? 'Off' : level === 'on' ? 'On' : describeEffort(level)[0];

export function OrchestratorEditor({ pair, onDone }: { pair?: OrchestratorPair; onDone: () => void }) {
  const { colors: c, scheme } = useTheme();
  const endpoints = useSettings((s) => s.endpoints);
  const active = useSettings((s) => s.active);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const models = useMemo(
    () =>
      endpoints.flatMap((e) =>
        e.models.map((model) => ({
          value: keyOf({ endpointId: e.id, model }),
          model,
          provider: e.name,
          endpointId: e.id,
          label: (friendly && friendlyModelName(model)) || model,
        })),
      ),
    [endpoints, friendly],
  );
  const modelOf = (choice?: Choice) => choice && models.find((m) => m.value === keyOf(choice));
  const [name, setName] = useState(pair?.name ?? '');
  const [planner, setPlanner] = useState<Choice | undefined>(
    () => pair?.planner ?? (active && modelOf(active) ? active : models[0]),
  );
  const [executor, setExecutor] = useState<Choice | undefined>(pair?.executor);
  const [error, setError] = useState('');
  const plan = modelOf(planner);
  const work = modelOf(executor);
  const direct =
    plan &&
    work &&
    plan.value === work.value &&
    planner &&
    executor &&
    resolveOrchestratorEffort(endpoints, planner)?.level === resolveOrchestratorEffort(endpoints, executor)?.level;
  const save = () => {
    if (!name.trim()) return setError('Enter a name for the pair.');
    if (!plan || !planner) return setError('Choose a planner model.');
    if (!work || !executor) return setError('Choose an executor model.');
    const ref = ({ endpointId, model, effort }: Choice) => ({ endpointId, model, ...(effort ? { effort } : {}) });
    const values = { name: name.trim(), planner: ref(planner), executor: ref(executor) };
    const store = useSettings.getState();
    if (pair) store.updateOrchestrator(pair.id, values);
    else store.addOrchestrator(values);
    onDone();
  };
  const remove = () =>
    pair &&
    confirm({
      title: 'Delete pair?',
      message: `“${pair.name}” will be removed from your paired devices. Existing chats will stay.`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        useSettings.getState().removeOrchestrator(pair.id);
        onDone();
      },
    });
  const role = (title: 'Planner' | 'Executor', choice: Choice | undefined, update: (value?: Choice) => void) => {
    const planning = title === 'Planner';
    const color = planning ? c.accentText : scheme === 'dark' ? '#69D5C0' : '#087965';
    const picked = modelOf(choice);
    const levels = picked && choice ? resolveOrchestratorEffort(endpoints, choice)?.levels : undefined;
    const override = choice?.effort && levels?.includes(choice.effort) ? choice.effort : undefined;
    return (
      <View style={s.role}>
        {planning && (
          <View
            style={{
              position: 'absolute',
              top: 40,
              left: 19,
              bottom: work && plan ? -45 : -27,
              width: 1,
              backgroundColor: c.border,
            }}
          />
        )}
        <View style={s.heading}>
          <View style={[s.icon, { backgroundColor: c.background }]}>
            <View style={[s.icon, { backgroundColor: color + '1C' }]}>
              <Feather name={planning ? 'compass' : 'zap'} color={color} size={19} />
            </View>
          </View>
          <View style={s.copy}>
            <Text style={[s.title, { color: c.text }]}>{title}</Text>
            <Text style={[s.caption, { color: c.textSecondary }]}>
              {planning ? 'Plans, reviews and replies.' : 'Runs tools and reports back.'}
            </Text>
          </View>
        </View>
        <View style={s.controls}>
          <OrchestratorDropdown
            label={`${title} model`}
            value={picked?.value}
            options={models}
            missing={!picked ? choice?.model : undefined}
            onChange={(key) => {
              const next = models.find((m) => m.value === key);
              if (next) update({ endpointId: next.endpointId, model: next.model });
              setError('');
            }}
          />
          {levels?.length && choice ? (
            <View style={s.levels}>
              <Text style={[s.caption, { color: c.textSecondary }]}>Thinking</Text>
              <View style={s.chips}>
                {[undefined, ...levels].map((level) => {
                  const selected = override === level;
                  const label = level ? levelName(level) : 'Auto';
                  return (
                    <Pressable
                      key={level ?? 'default'}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      accessibilityLabel={`${title} thinking: ${level ? label : `default, ${levelName(defaultEffort(levels))}`}`}
                      onPress={() => update({ ...choice, effort: level })}
                      style={({ pressed }) => [
                        s.chip,
                        {
                          backgroundColor: selected ? color + '1C' : pressed ? c.surfaceHover : c.sidebar,
                          borderColor: selected ? color + '73' : c.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: selected ? '600' : '400',
                          color: selected ? (planning ? c.link : color) : c.textSecondary,
                        }}
                      >
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}
        </View>
      </View>
    );
  };
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: c.background }}
    >
      <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
        <Text style={[s.label, { color: c.text }]}>Pair name</Text>
        <Input
          accessibilityLabel="Pair name"
          placeholder="e.g. Everyday coding"
          value={name}
          maxLength={ORCHESTRATOR_NAME_MAX}
          onChangeText={(text) => {
            setName(text);
            setError('');
          }}
          autoCapitalize="sentences"
          returnKeyType="done"
          style={[s.input, { backgroundColor: c.sidebar, borderColor: c.border }]}
        />
        <View style={s.path}>
          {role('Planner', planner, setPlanner)}
          <View style={[s.connector, (!work || !plan) && { height: 26 }]}>
            {plan && work && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Swap planner and executor"
                onPress={() => {
                  setPlanner(executor);
                  setExecutor(planner);
                  setError('');
                }}
                style={({ pressed }) => [
                  s.swap,
                  {
                    backgroundColor: pressed ? c.surfaceHover : c.background,
                    borderColor: c.border,
                  },
                ]}
              >
                <Feather name="repeat" size={16} color={c.textSecondary} />
              </Pressable>
            )}
          </View>
          {role('Executor', executor, setExecutor)}
        </View>
        <View style={s.note}>
          <Feather name={direct || !work || !plan ? 'info' : 'eye'} size={15} color={c.textSecondary} />
          <Text style={[s.caption, { color: c.textSecondary, flex: 1 }]}>
            {!plan || !work
              ? 'Choose two models that support tool calls.'
              : direct
                ? 'Same model and thinking level. This pair will run directly without handoffs.'
                : plan.endpointId === work.endpointId
                  ? `Both roles share the conversation through ${plan.provider}.`
                  : `${plan.provider} and ${work.provider} can both receive chat history, tool results and attachments.`}
          </Text>
        </View>
        {!!error && (
          <Text accessibilityRole="alert" style={{ color: c.danger, marginTop: 14 }}>
            {error}
          </Text>
        )}
        <View style={[s.actions, { borderColor: c.border }]}>
          {!!pair && (
            <Pressable accessibilityRole="button" accessibilityLabel="Delete pair" onPress={remove} style={s.delete}>
              <Feather name="trash-2" size={17} color={c.danger} />
              <Text style={[s.label, { color: c.danger }]}>Delete</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={save}
            style={({ pressed }) => [s.save, { backgroundColor: c.sendBg, opacity: pressed ? 0.75 : 1 }]}
          >
            <Text style={[s.label, { color: c.sendFg }]}>{pair ? 'Save changes' : 'Create pair'}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
const s = StyleSheet.create({
  page: { width: '100%', maxWidth: 580, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 22, paddingBottom: 56 },
  label: { fontSize: 15, fontWeight: '600' },
  input: { marginTop: 10, borderWidth: 1, minHeight: 50, borderRadius: 14, fontSize: 16 },
  path: { marginTop: 28 },
  role: { gap: 12 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, gap: 2 },
  title: { fontSize: 17, fontWeight: '600', letterSpacing: -0.3 },
  caption: { fontSize: 13, lineHeight: 18 },
  controls: { paddingLeft: 50, gap: 12 },
  connector: { height: 44, justifyContent: 'center', alignItems: 'center', width: 38 },
  swap: {
    minHeight: 36,
    width: 36,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  levels: { gap: 7 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 11, minHeight: 36, justifyContent: 'center' },
  note: { flexDirection: 'row', alignItems: 'baseline', gap: 9, marginTop: 22 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 18,
    gap: 16,
  },
  delete: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 4 },
  save: { flex: 1, marginLeft: 'auto', minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 23 },
});
