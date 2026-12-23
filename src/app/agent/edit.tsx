import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheAgent } from '@/components/AgentCards';
import { choose, confirm } from '@/components/Dialogs';
import { Disclosure, Input, Label, Section, ToggleRow } from '@/components/Form';
import { Select, SelectField } from '@/components/Select';
import { AGENT_FEATURE } from '@/lib/agent/bridge';
import { AGENT_DEFAULTS, CHECK_HOURS, MAX_INSTRUCTIONS, type Agent, type AgentConfig } from '@/lib/agent/core';
import { deleteAgent } from '@/lib/agent/runner';
import { useOpenSection } from '@/lib/layout';
import { friendlyModelName } from '@/lib/modelNames';
import { deviceTimeZone, validTimeZone } from '@/lib/schedules/cron';
import { parseTime, timeText } from '@/lib/schedules/form';
import { deviceChoices, deviceLabel } from '@/lib/schedules/where';
import { useTheme } from '@/lib/theme';
import { useAgent } from '@/store/agent';
import { selfDeviceId, useDevices } from '@/store/devices';
import { usePlugins } from '@/store/plugins';
import { useSettings, type ModelRef } from '@/store/settings';

const EVERY = [...CHECK_HOURS, 0].map((h) => ({ value: String(h), label: h === 0 ? 'Never by itself' : h === 1 ? 'Every hour' : h === 24 ? 'Once a day' : `Every ${h} hours`, icon: { feather: h === 0 ? 'moon' : 'radio' } as const }));

/** Sets up the always-on agent, or changes its settings. */
export default function EditAgentScreen() {
  const agent = useTheAgent();
  return <AgentForm key={agent?.id ?? 'new'} agent={agent} />;
}

const digits = (t: string) => t.replace(/\D/g, '');

function AgentForm({ agent }: { agent?: Agent }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const openSection = useOpenSection();
  const endpoints = useSettings((s) => s.endpoints);
  const active = useSettings((s) => s.active);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const devices = useDevices((s) => s.devices);
  // What the form opened with: only what's changed here is saved, as the agent may change its instructions meanwhile.
  const [opened] = useState((): AgentConfig => {
    const zone = deviceTimeZone();
    return agent?.config ?? { ...AGENT_DEFAULTS, watch: { ...AGENT_DEFAULTS.watch }, timezone: zone, runOn: selfDeviceId(), endpointId: active?.endpointId ?? '', model: active?.model ?? '' };
  });
  const [form, setForm] = useState(opened);
  const [brief, setBrief] = useState(opened.brief ?? '07:30');
  const [briefOn, setBriefOn] = useState(!!opened.brief);
  const [maxRuns, setMaxRuns] = useState(opened.maxRuns ? String(opened.maxRuns) : '');
  const [maxSteps, setMaxSteps] = useState(String(opened.maxSteps));
  const whatsapp = usePlugins((s) => !!s.installed.whatsapp);
  const change = (patch: Partial<AgentConfig>) => setForm((f) => ({ ...f, ...patch }));

  const times = [form.from, form.to, ...(briefOn ? [brief] : [])].map(parseTime);
  const peer = devices.find((d) => d.id === form.runOn);
  const problem = !form.model
    ? 'Choose a model.'
    : times.some((t) => t === null)
      ? 'Write times like 08:00.'
      : !validTimeZone(form.timezone.trim())
        ? 'That time zone isn’t known. Write one like Asia/Singapore.'
        : !Number(maxSteps)
          ? 'A run needs at least 1 round of tool calls.'
          : form.runOn !== selfDeviceId() && !peer?.features?.includes(AGENT_FEATURE)
            ? `${deviceLabel(form.runOn)} can’t run it: update Clanker there, or pick another device.`
            : null;

  const save = () => {
    if (problem) return;
    const [from, to, briefAt] = times.map((t) => timeText(t!));
    const next: AgentConfig = {
      ...form,
      name: form.name.trim() || AGENT_DEFAULTS.name,
      instructions: form.instructions.trim(),
      timezone: form.timezone.trim(),
      from,
      to,
      brief: briefOn ? briefAt : undefined,
      maxRuns: Number(maxRuns) || 0,
      maxSteps: Math.min(Number(maxSteps), 500),
    };
    const changed: Partial<AgentConfig> = Object.fromEntries(Object.entries(next).filter(([k, v]) => !agent || JSON.stringify(v) !== JSON.stringify(opened[k as keyof AgentConfig])));
    // An unset brief is a change too, though it has no entry of its own to compare.
    if (agent && opened.brief && !briefOn) changed.brief = undefined;
    if (Object.keys(changed).length) useAgent.getState().configure(changed);
    router.back();
  };

  const modelName = (m: string) => (friendly ? friendlyModelName(m) || m : m);
  const pickModel = () => {
    const pick = ({ endpointId, model }: ModelRef) => change({ endpointId, model });
    choose({
      title: 'Model',
      choices: endpoints.flatMap((e) =>
        e.models.map((model) => ({
          label: modelName(model),
          detail: e.name,
          icon: { feather: 'cpu' } as const,
          selected: form.endpointId === e.id && form.model === model,
          onPress: () => pick({ endpointId: e.id, model }),
        }))
      ),
    });
  };
  const pickDevice = () =>
    choose({
      title: 'Lives on',
      message: 'It works only there, while Clanker is open (on a phone: open, or with “Stay reachable” on), with the apps signed in there. Its chat syncs to your other devices.',
      choices: deviceChoices().map((d) => ({
        label: d.self ? `This device (${d.name})` : d.name,
        icon: { feather: d.phone ? 'smartphone' : 'monitor' } as const,
        selected: form.runOn === d.id,
        onPress: () => change({ runOn: d.id }),
      })),
    });
  const remove = () =>
    confirm({
      title: `Delete ${agent?.config.name}?`,
      message: 'Its chat, notes, follow-ups and background runs are deleted too, on all your devices.',
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        deleteAgent();
        openSection('/', { resetChat: true });
      },
    });

  const note = [styles.note, { color: colors.textTertiary }];
  const time = (value: string, set: (v: string) => void, label: string) => (
    <Input
      value={value}
      onChangeText={set}
      onBlur={() => {
        const t = parseTime(value);
        if (t !== null) set(timeText(t));
      }}
      placeholder="08:00"
      maxLength={10}
      selectTextOnFocus
      accessibilityLabel={label}
      style={styles.time}
    />
  );

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.flex, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ title: agent ? 'Agent settings' : 'Set up the agent' }} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Label>Name</Label>
        <Input value={form.name} onChangeText={(name) => change({ name })} placeholder={AGENT_DEFAULTS.name} autoCapitalize="words" maxLength={40} accessibilityLabel="Name" />

        <Label>What to look out for</Label>
        <Input
          value={form.instructions}
          onChangeText={(instructions) => change({ instructions })}
          placeholder="Tell me about mail that needs an answer today and deadlines in the next three days. Skip newsletters."
          autoCapitalize="sentences"
          autoCorrect
          multiline
          maxLength={MAX_INSTRUCTIONS}
          accessibilityLabel="What to look out for"
          style={styles.prompt}
        />
        <Text style={note}>Its standing instructions. You can also just tell it in its chat, and it asks before changing these.</Text>

        <Label>Checks in</Label>
        <Select label="Checks in" options={EVERY} value={String(form.everyHours)} onChange={(v) => change({ everyHours: Number(v) })} />
        <View style={styles.line}>
          <Text style={[styles.word, { color: colors.textTertiary }]}>between</Text>
          {time(form.from, (from) => change({ from }), 'Active from')}
          <Text style={[styles.word, { color: colors.textTertiary }]}>and</Text>
          {time(form.to, (to) => change({ to }), 'Active until')}
        </View>
        <Text style={note}>Outside these hours it runs only for your answers and for reminders you asked for.</Text>

        <Section title="Looks at" style={styles.section}>
          <ToggleRow
            icon="grid"
            title="Connected apps"
            detail="Reads mail, calendar, tasks and the like from your plugins"
            value={form.watch.apps}
            onValueChange={(apps) => change({ watch: { ...form.watch, apps } })}
          />
          <ToggleRow
            icon="activity"
            title="Clanker itself"
            detail="Failed schedules and workflows, tasks ready for review"
            value={form.watch.clanker}
            onValueChange={(clanker) => change({ watch: { ...form.watch, clanker } })}
          />
          <ToggleRow
            icon="message-circle"
            title="Answer WhatsApp for me"
            detail={whatsapp || form.watch.whatsapp ? 'Replies to new messages as “Clanker:” without asking you first, and tells you what matters' : 'Add WhatsApp under Plugins first, on the computer the agent lives on'}
            value={!!form.watch.whatsapp}
            disabled={!whatsapp && !form.watch.whatsapp}
            onValueChange={(on) => change({ watch: { ...form.watch, whatsapp: on } })}
          />
          <ToggleRow icon="sun" title="Morning brief" detail="A short message on what matters today" value={briefOn} onValueChange={setBriefOn} />
        </Section>
        {form.watch.whatsapp && (
          <Text style={note}>
            In groups it only answers messages that mention you or reply to you. While answering it sees that one chat, and none of your mail, files, notes or memories. Outside the hours above, messages wait.
          </Text>
        )}
        {briefOn && (
          <View style={styles.line}>
            <Text style={[styles.word, { color: colors.textTertiary }]}>Brief at</Text>
            {time(brief, setBrief, 'Brief at')}
          </View>
        )}

        <Label>Lives on</Label>
        <SelectField label="Lives on" value={deviceLabel(form.runOn)} onPress={pickDevice} />
        <Text style={note}>It works while Clanker is open there, and not while that device sleeps.</Text>

        <Label>Model</Label>
        <SelectField label="Model" value={form.model ? modelName(form.model) : 'Choose a model'} onPress={pickModel} />
        <Text style={note}>Background runs use this model. A cheaper one is often enough.</Text>

        <Disclosure title="Advanced">
          <Label>Limits</Label>
          <View style={styles.line}>
            <Input value={maxRuns} onChangeText={(t) => setMaxRuns(digits(t))} keyboardType="number-pad" maxLength={3} selectTextOnFocus accessibilityLabel="Background runs a day" style={styles.small} />
            <Text style={[styles.word, { color: colors.textTertiary }]}>background runs a day (empty: no limit)</Text>
          </View>
          <View style={styles.line}>
            <Input value={maxSteps} onChangeText={(t) => setMaxSteps(digits(t))} keyboardType="number-pad" maxLength={3} selectTextOnFocus accessibilityLabel="Rounds of tool calls a run" style={styles.small} />
            <Text style={[styles.word, { color: colors.textTertiary }]}>rounds of tool calls a run</Text>
          </View>
          <Text style={note}>Your answers and “Check now” don’t count toward the daily limit.</Text>
          <Label>Time zone</Label>
          <Input value={form.timezone} onChangeText={(timezone) => change({ timezone })} placeholder="Asia/Singapore" accessibilityLabel="Time zone" />
        </Disclosure>
        {!!problem && <Text style={[styles.note, { color: colors.danger }]}>{problem}</Text>}
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, 12) }]}>
        {agent && <Button label="Delete" color={colors.danger} onPress={remove} />}
        <View style={styles.flex} />
        <Button label="Cancel" color={colors.textSecondary} onPress={() => router.back()} />
        <Button label={agent ? 'Save' : 'Start'} color={colors.sendFg} background={colors.sendBg} disabled={!!problem} onPress={save} />
      </View>
    </KeyboardAvoidingView>
  );
}

function Button({ label, color, background, disabled, onPress }: { label: string; color: string; background?: string; disabled?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.button,
        { backgroundColor: background ?? (hovered ? colors.surfaceHover : 'transparent') },
        (pressed || disabled) && { opacity: disabled ? 0.4 : 0.7 },
      ]}
    >
      <Text style={[styles.buttonText, { color }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  prompt: { minHeight: 110, maxHeight: 320, lineHeight: 22, textAlignVertical: 'top', resize: 'vertical' } as object,
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 10 },
  word: { fontSize: 15 },
  time: { width: 92, minHeight: 46, textAlign: 'center', fontVariant: ['tabular-nums'] },
  small: { width: 72, minHeight: 46, textAlign: 'center', fontVariant: ['tabular-nums'] },
  note: { fontSize: 13, lineHeight: 18, marginTop: 8, marginHorizontal: 4 },
  section: { marginTop: 22, marginBottom: 0 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  button: { height: 40, borderRadius: 999, paddingHorizontal: 18, justifyContent: 'center' },
  buttonText: { fontSize: 15, fontWeight: '600' },
});
