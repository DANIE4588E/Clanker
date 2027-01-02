import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Row, Section } from '@/components/Form';
import { friendlyModelName } from '@/lib/modelNames';
import { useTheme } from '@/lib/theme';
import { resolveTaskModel, SUBAGENT_DEFAULTS, SUBAGENT_MIN, useSettings } from '@/store/settings';

/** Settings → Agent → Subagents: how many subagents run at once (0: off), how deep they nest and on which models. */
export default function SubagentsScreen() {
  const { colors } = useTheme();
  const tools = useSettings((s) => s.tools);
  const depth = useSettings((s) => s.subagentMaxDepth);
  const setDepth = useSettings((s) => s.setSubagentMaxDepth);
  const parallelism = useSettings((s) => s.subagentParallelism);
  const setParallelism = useSettings((s) => s.setSubagentParallelism);
  const friendly = useSettings((s) => s.friendlyModelNames);
  // The name only: a selector that makes a new object each time would re-render forever.
  const defaultModel = useSettings((s) => resolveTaskModel(s.endpoints, s.subagentModel)?.model);
  const choices = useSettings((s) => s.subagentModels.filter((r) => resolveTaskModel(s.endpoints, r)).length);
  const active = tools && parallelism > 0;

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={[styles.intro, { color: colors.textTertiary }]}>
        Models can hand parts of a task to subagents: other agents that start with a fresh context, work on their own with
        the same tools and workspace, and report back. Several can work at once. Watch them from a reply&apos;s agent rows, or
        the Subagents tab.
      </Text>

      <Section title="Limits" inset={16} footer={tools ? undefined : 'Subagents need Files & code turned on.'}>
        <NumberField
          label="Subagent parallelism limit"
          value={parallelism}
          min={SUBAGENT_MIN.parallelism}
          fallback={SUBAGENT_DEFAULTS.parallelism}
          onChange={setParallelism}
          hint={
            parallelism > 0
              ? 'How many subagents run at once, across all chats. More wait their turn; models on this device run one at a time. Set 0 to turn subagents off.'
              : 'Subagents are off: models do all the work themselves. Set 1 or more to turn them on.'
          }
        />
        <NumberField
          label="Maximum recursion depth"
          value={depth}
          min={SUBAGENT_MIN.depth}
          fallback={SUBAGENT_DEFAULTS.depth}
          onChange={setDepth}
          disabled={!active}
          hint={
            depth === 1
              ? 'Only the chat’s model starts subagents; they can’t start their own.'
              : `Subagents can start their own, down to ${depth} levels below the chat.`
          }
        />
      </Section>

      <Section title="Models">
        <Row
          icon="cpu"
          title="Default subagent model"
          value={defaultModel ? (friendly ? friendlyModelName(defaultModel) || defaultModel : defaultModel) : 'The chat’s model'}
          onPress={() => router.push({ pathname: '/settings/subagent-models', params: { mode: 'default' } })}
          disabled={!active}
        />
        <Row
          icon="list"
          title="Models agents may choose"
          value={choices ? `${choices} model${choices === 1 ? '' : 's'}` : 'None'}
          onPress={() => router.push({ pathname: '/settings/subagent-models', params: { mode: 'choices' } })}
          disabled={!active}
        />
      </Section>
      <Text style={[styles.footer, { color: colors.textTertiary }]}>
        With none to choose from, subagents always run on the default. Otherwise models pick per task: a small, fast model
        for lookups, a stronger one for hard work.
      </Text>
    </ScrollView>
  );
}

/** A whole number typed in, or stepped with − and +; no upper limit. Applied when typing ends. */
function NumberField({
  label,
  value,
  min,
  fallback,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  fallback: number;
  onChange: (n: number) => void;
  hint: string;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  // What's being typed; null shows the setting itself, so changes from the steppers or another device show.
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? String(value);

  const commit = () => {
    if (draft === null) return;
    const n = draft.trim() === '' ? fallback : Number(draft);
    const next = Number.isFinite(n) ? Math.max(min, Math.floor(n)) : value;
    setDraft(null);
    if (next !== value) onChange(next);
  };

  return (
    <View style={[styles.card, disabled && styles.off]}>
      <Text style={[styles.label, { color: colors.text }]}>{label}</Text>
      <View style={styles.stepper}>
        <Pressable
          onPress={() => {
            setDraft(null);
            onChange(Math.max(min, value - 1));
          }}
          disabled={disabled || value <= min}
          accessibilityRole="button"
          accessibilityLabel={`Decrease ${label}`}
          style={[styles.step, { borderColor: colors.border }, value <= min && styles.dim]}
        >
          <Feather name="minus" size={18} color={colors.text} />
        </Pressable>
        <TextInput
          value={text}
          onChangeText={(t) => setDraft(t.replace(/\D/g, ''))}
          onBlur={commit}
          onSubmitEditing={commit}
          editable={!disabled}
          keyboardType="number-pad"
          returnKeyType="done"
          selectTextOnFocus
          accessibilityLabel={label}
          style={[styles.input, { color: colors.text, borderColor: colors.border }]}
        />
        <Pressable
          onPress={() => {
            setDraft(null);
            onChange(value + 1);
          }}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={`Increase ${label}`}
          style={[styles.step, { borderColor: colors.border }]}
        >
          <Feather name="plus" size={18} color={colors.text} />
        </Pressable>
      </View>
      <Text style={[styles.hint, { color: colors.textTertiary }]}>{hint}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  intro: { fontSize: 13, lineHeight: 18, marginHorizontal: 16, marginBottom: 24 },
  card: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 12, gap: 8 },
  off: { opacity: 0.4, pointerEvents: 'none' },
  dim: { opacity: 0.4 },
  label: { fontSize: 16, fontWeight: '500' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  step: { width: 40, height: 40, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  input: {
    width: 88,
    height: 40,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    textAlign: 'center',
    fontSize: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    paddingVertical: 0,
  },
  hint: { fontSize: 13, lineHeight: 18 },
  footer: { fontSize: 13, lineHeight: 18, marginTop: -20, marginHorizontal: 16 },
});
