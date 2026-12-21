import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Calendar } from '@/components/Calendar';
import type { MenuIcon } from '@/components/ContextMenu';
import { choose } from '@/components/Dialogs';
import { Chip, Disclosure, Input, Label, Row, Section } from '@/components/Form';
import {
  confirmDeleteSchedule,
  openWorkflows,
  pickScheduleChat,
  pickScheduleDevice,
  pickScheduleWorkflow,
  shortTime,
  useMinute,
} from '@/components/ScheduleActions';
import { Select, SelectField } from '@/components/Select';
import { projectHost } from '@/lib/devices/owner';
import { friendlyModelName } from '@/lib/modelNames';
import { WORKFLOW_FEATURE } from '@/lib/schedules/claims';
import { describeWhen, deviceTimeZone, nextRun, type When } from '@/lib/schedules/cron';
import { dateIn, formOf, nameFrom, newWhen, parseTime, timeText, whenOf, type Repeat, type WhenForm } from '@/lib/schedules/form';
import { inputFields, trustNote } from '@/lib/schedules/targets';
import { deviceLabel, runsOn } from '@/lib/schedules/where';
import { normalizeInputs } from '@/lib/workflows/inputs';
import type { Values } from '@/lib/workflows/types';
import { fonts, useTheme } from '@/lib/theme';
import { useChatList } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import {
  ANY_DEVICE,
  isWorkflowNote,
  MAX_SCHEDULE_PROMPT,
  MAX_SCHEDULE_TITLE,
  runLimit,
  SCHEDULE_DEFAULTS,
  useSchedules,
  workflowNote,
  type Schedule,
  type ScheduleMissed,
  type ScheduleTarget,
} from '@/store/schedules';
import { useSettings, type ModelRef } from '@/store/settings';
import { useFlowHistory, useWorkflows } from '@/store/workflows';

/** The time now, for what's done on a press rather than while drawing. */
const clock = () => Date.now();

const icon = (feather: Extract<MenuIcon, { feather: unknown }>['feather']): MenuIcon => ({ feather });

const REPEATS: { value: Repeat; label: string; icon: MenuIcon }[] = [
  { value: 'daily', label: 'Every day', icon: icon('sun') },
  { value: 'weekdays', label: 'Weekdays', icon: icon('briefcase') },
  { value: 'weekly', label: 'Every week', icon: icon('repeat') },
  { value: 'monthly', label: 'Every month', icon: icon('calendar') },
  { value: 'hourly', label: 'Every hour', icon: icon('clock') },
  { value: 'once', label: 'Once', icon: icon('bell') },
  { value: 'custom', label: 'Custom (cron)', icon: icon('code') },
];

const MISSED: { value: ScheduleMissed; label: string; icon: MenuIcon }[] = [
  { value: 'catchUp', label: 'Catch up once', icon: icon('rotate-ccw') },
  { value: 'skip', label: 'Skip them', icon: icon('skip-forward') },
];

/** Monday first, as Sunday-0 numbers. */
const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const;

/** Makes a schedule by hand (no id), or changes one. */
export default function EditScheduleScreen() {
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const schedule = useSchedules((s) => (id ? s.schedules[id] : undefined));
  if (id && !schedule) {
    return (
      <View style={[styles.gone, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title: 'Edit schedule' }} />
        <Text style={{ color: colors.textTertiary }}>This schedule was deleted.</Text>
      </View>
    );
  }
  return <ScheduleForm key={id ?? 'new'} schedule={schedule} />;
}

function ScheduleForm({ schedule: s }: { schedule?: Schedule }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const now = useMinute();
  const projects = useProjects((st) => st.projects);
  const conversations = useChatList();
  const endpoints = useSettings((st) => st.endpoints);
  const active = useSettings((st) => st.active);
  const friendly = useSettings((st) => st.friendlyModelNames);

  const [title, setTitle] = useState(s?.title ?? '');
  // A schedule that runs a workflow keeps a note where its instruction would be, so the box starts blank.
  const [prompt, setPrompt] = useState(() => (s?.workflowId && isWorkflowNote(s.prompt) ? '' : (s?.prompt ?? '')));
  const [timezone, setTimezone] = useState(() => s?.timezone ?? deviceTimeZone());
  // What the form opened with: a time that isn't touched is saved as it was, whatever way it was written.
  const [opened] = useState(() => ({ timezone, form: s ? formOf(s.when, s.timezone, Date.now()) : newWhen(Date.now(), timezone) }));
  const [form, setForm] = useState<WhenForm>(opened.form);
  const [target, setTarget] = useState<ScheduleTarget>(s?.target ?? SCHEDULE_DEFAULTS.target);
  const [chatId, setChatId] = useState(s?.chatId);
  const destination = chatId ? conversations[chatId] : undefined;
  const [missed, setMissed] = useState<ScheduleMissed>(s?.missed ?? SCHEDULE_DEFAULTS.missed);
  const [projectId, setProjectId] = useState(s?.projectId);
  const destinationProblem = target === 'existing' && (!destination || destination.projectId !== projectId);
  const [limit, setLimit] = useState(s?.maxRuns ? String(s.maxRuns) : '');
  const [picked, setPicked] = useState<ModelRef | null>(s ? { endpointId: s.endpointId, model: s.model } : active);
  // A new one runs on the device it's made on.
  const [runOn, setRunOn] = useState(() => (s ? runsOn(s) : selfDeviceId()));
  const devices = useDevices((st) => st.devices);
  const host = projectHost(projectId ? projects[projectId] : undefined);
  const hostName = host && (host === selfDeviceId() ? 'this device' : (devices.find((d) => d.id === host)?.name ?? 'another computer'));

  // ---- What each run runs: its own instruction, or one of the saved workflows --------------------
  const workflows = useWorkflows((st) => st.workflows);
  useFlowHistory((st) => st.trusted);
  const [workflowId, setWorkflowId] = useState(s?.workflowId);
  const [values, setValues] = useState<Values>(() => (s?.workflowId === undefined ? {} : (s?.inputs ?? {})));
  const workflow = workflowId ? workflows[workflowId] : undefined;
  // Its workflow isn't on this device: its settings stay as they are until another is picked.
  const gone = !!workflowId && !workflow;
  const wrongProject = !!workflow?.projectId && workflow.projectId !== projectId;
  const wfFields = workflow ? inputFields(workflow) : [];
  let inputs: Values | undefined;
  let inputProblem = wrongProject
    ? `“${workflow?.name}” belongs to another project, so a schedule of “${projectId ? projects[projectId]?.name : 'no project'}” can’t run it.`
    : null;
  if (workflow && !wrongProject) {
    try {
      inputs = normalizeInputs(workflow, values);
    } catch (e) {
      inputProblem = e instanceof Error ? e.message : String(e);
    }
  }
  // Only the device that runs it knows whether it has read and trusted the workflow.
  const review = workflow && (runOn === selfDeviceId() || runOn === ANY_DEVICE) ? trustNote({ workflowId, projectId }, workflow) : null;
  // Why the device it's set to can't run it, if it can't: its project's folder, or too old for workflows.
  const peer = runOn !== ANY_DEVICE && runOn !== selfDeviceId() ? devices.find((d) => d.id === runOn) : undefined;
  const runWarning =
    host && runOn !== host && runOn !== ANY_DEVICE
      ? `Its project’s folder is on ${hostName}, so it can only run there.`
      : workflowId && peer && !peer.features?.includes(WORKFLOW_FEATURE)
        ? `${peer.name} runs a Clanker that can’t run workflows. Update it there, or pick another device.`
        : null;

  const pickWorkflow = (id: string | undefined) => {
    setWorkflowId(id);
    // Another workflow's inputs are its own, except the ones this schedule was saved with.
    setValues(id === s?.workflowId ? (s?.inputs ?? {}) : {});
  };

  const change = (patch: Partial<WhenForm>) => setForm((f) => ({ ...f, ...patch }));
  const tz = timezone.trim();
  const touched = tz !== opened.timezone || JSON.stringify(form) !== JSON.stringify(opened.form);

  const read = (at: number): { when?: When; problem?: string } => {
    if (s && !touched) return { when: s.when };
    try {
      return { when: whenOf(form, tz, at) };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : String(e) };
    }
  };
  const { when, problem } = read(now);
  let summary = '';
  if (when) {
    let next: number | null = null;
    try {
      next = nextRun(when, tz, now);
    } catch {
      // A cron this version can't read, left as it is.
    }
    const elsewhere = tz !== deviceTimeZone() ? ` (${tz})` : '';
    summary = `${describeWhen(when, tz)}${elsewhere}. ${next === null ? 'Won’t run again.' : `Next: ${shortTime(next, now)}.`}`;
  }

  const canSave = !!when && !!picked && !inputProblem && !destinationProblem && (workflowId ? true : !!prompt.trim());
  const save = () => {
    // Read again, as a time may have passed since the last minute's look.
    const { when } = read(clock());
    if (!canSave || !when || !picked) return;
    // What it runs: the workflow with its inputs, or its own instruction. A workflow's `prompt` keeps a
    // note rather than an instruction, so a device too old to run workflows can't run the task itself.
    const what = workflow
      ? { workflowId: workflow.id, inputs: inputs ?? values, prompt: workflowNote(workflow.name) }
      : gone
        ? { workflowId, inputs: s?.inputs, prompt: s?.prompt ?? '' }
        : { workflowId: undefined, inputs: undefined, prompt: prompt.trim() };
    const fields = {
      title: title.trim() || workflow?.name || nameFrom(prompt),
      ...what,
      when,
      timezone: tz,
      target,
      chatId: target === 'existing' ? chatId : target === 'same' && s?.target === 'same' && s.projectId === projectId ? s.chatId : undefined,
      missed,
      projectId,
      runOn,
      maxRuns: runLimit(limit),
      endpointId: picked.endpointId,
      model: picked.model,
    };
    const store = useSchedules.getState();
    if (s) {
      store.update(s.id, fields);
      router.back();
    } else {
      const id = store.add({ ...fields, enabled: true });
      router.replace({ pathname: '/schedules/[id]', params: { id } });
    }
  };

  const modelName = (m: string) => (friendly ? friendlyModelName(m) || m : m);
  const pickModel = () =>
    choose({
      title: 'Model',
      choices: endpoints.flatMap((e) =>
        e.models.map((model) => ({
          label: modelName(model),
          detail: e.name,
          icon: icon('cpu'),
          selected: picked?.endpointId === e.id && picked.model === model,
          onPress: () => setPicked({ endpointId: e.id, model }),
        }))
      ),
    });
  const pickProject = () =>
    choose({
      title: 'Project',
      choices: [
        { label: 'No project', icon: icon('slash'), selected: !projectId, onPress: () => setProjectId(undefined) },
        ...Object.values(projects)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => ({ label: p.name, icon: icon('folder'), selected: p.id === projectId, onPress: () => setProjectId(p.id) })),
      ],
    });

  const timed = form.repeat !== 'hourly' && form.repeat !== 'custom';
  const note = { color: colors.textTertiary };

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.flex, { backgroundColor: colors.background }]}>
      <Stack.Screen options={{ title: s ? 'Edit schedule' : 'New schedule' }} />
      <ScrollView style={styles.flex} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Label>Name (optional)</Label>
        <Input
          value={title}
          onChangeText={setTitle}
          placeholder={nameFrom(prompt) || 'Morning news digest'}
          autoCapitalize="sentences"
          maxLength={MAX_SCHEDULE_TITLE}
          accessibilityLabel="Name"
        />

        <Label>What it runs</Label>
        <SelectField
          label="What it runs"
          value={workflow ? `${workflow.name} (/${workflow.slug})` : gone ? 'A workflow that isn’t here' : 'Its own instruction'}
          onPress={() => pickScheduleWorkflow(workflowId, projectId, pickWorkflow)}
        />
        <Text style={[styles.note, note]}>
          {gone
            ? 'Its workflow isn’t on this device: it was deleted, or hasn’t synced yet. Choose another one, or set it back to its own instruction.'
            : workflow
              ? 'Each run launches the workflow itself, with the inputs below, on the device it’s set to. Nothing is sent as a prompt.'
              : 'Each run sends the instruction below to the model, as if you had typed it yourself.'}
        </Text>

        {!workflowId && (
          <>
            <Label>Instruction</Label>
            <Input
              value={prompt}
              onChangeText={setPrompt}
              placeholder="What to do each time, written so it makes sense on its own"
              autoCapitalize="sentences"
              autoCorrect
              multiline
              maxLength={MAX_SCHEDULE_PROMPT}
              accessibilityLabel="Instruction"
              style={styles.prompt}
            />
          </>
        )}

        {workflow &&
          wfFields.map((f) => (
            <View key={f.name}>
              <Label>{`${f.label || f.name}${f.required ? ' (required)' : ''}`}</Label>
              <Input
                value={values[f.name] ?? ''}
                onChangeText={(v) => setValues((cur) => ({ ...cur, [f.name]: v }))}
                placeholder={f.default || (f.name === 'prompt' ? 'What to do this time' : '')}
                autoCapitalize={f.name === 'prompt' ? 'sentences' : 'none'}
                autoCorrect={f.name === 'prompt'}
                multiline={f.name === 'prompt'}
                maxLength={f.name === 'prompt' ? MAX_SCHEDULE_PROMPT : 300}
                accessibilityLabel={f.label || f.name}
                style={f.name === 'prompt' ? (styles.prompt as object) : undefined}
              />
            </View>
          ))}
        {!!inputProblem && (
          <Text style={[styles.note, { color: colors.danger }]}>{inputProblem}</Text>
        )}
        {!!review && (
          <Section footer={review}>
            <Row icon="alert-circle" title="Review and trust it" detail={workflow?.name} tint="link" onPress={openWorkflows} />
          </Section>
        )}

        <Label>Frequency</Label>
        <View style={styles.line}>
          <Select label="Frequency" options={REPEATS} value={form.repeat} onChange={(repeat) => change({ repeat })} style={styles.grow} />
          {form.repeat === 'monthly' && (
            <View style={styles.pair}>
              <Text style={[styles.word, note]}>on day</Text>
              <Input
                value={form.monthDay ? String(form.monthDay) : ''}
                onChangeText={(t) => change({ monthDay: Number(t.replace(/\D/g, '')) })}
                keyboardType="number-pad"
                maxLength={2}
                selectTextOnFocus
                accessibilityLabel="Day of the month"
                style={styles.small}
              />
            </View>
          )}
          {timed && (
            <View style={styles.pair}>
              <Text style={[styles.word, note]}>at</Text>
              <Input
                value={form.time}
                onChangeText={(time) => change({ time })}
                onBlur={() => {
                  const t = parseTime(form.time);
                  if (t !== null) change({ time: timeText(t) });
                }}
                placeholder="08:00"
                maxLength={10}
                selectTextOnFocus
                accessibilityLabel="Time"
                style={styles.time}
              />
            </View>
          )}
          {form.repeat === 'hourly' && (
            <View style={styles.pair}>
              <Text style={[styles.word, note]}>at minute</Text>
              <Input
                value={form.minute}
                onChangeText={(t) => change({ minute: t.replace(/\D/g, '') })}
                keyboardType="number-pad"
                maxLength={2}
                selectTextOnFocus
                accessibilityLabel="Minutes past the hour"
                style={styles.small}
              />
            </View>
          )}
        </View>
        {form.repeat === 'weekly' && (
          <View style={styles.days}>
            {DAYS.map(([day, name]) => {
              const on = form.days.includes(day);
              return <Chip key={day} label={name} selected={on} onPress={() => change({ days: on ? form.days.filter((d) => d !== day) : [...form.days, day] })} />;
            })}
          </View>
        )}
        {form.repeat === 'once' && <Calendar value={form.date} min={dateIn(now, tz)} onChange={(date) => change({ date })} />}
        {form.repeat === 'custom' && (
          <>
            <Input value={form.cron} onChangeText={(cron) => change({ cron })} placeholder="*/30 9-17 * * 1-5" accessibilityLabel="Cron expression" style={styles.cron} />
            <Text style={[styles.note, note]}>Minute, hour, day of month, month and day of week.</Text>
          </>
        )}
        <Text style={[styles.note, { color: problem ? colors.danger : colors.textTertiary }]}>{problem ?? summary}</Text>
        {form.repeat === 'monthly' && form.monthDay > 28 && form.monthDay <= 31 && (
          <Text style={[styles.note, note]}>Months without day {form.monthDay} are skipped.</Text>
        )}

        <Label>Send results to</Label>
        <Section style={styles.section}>
          <Row
            icon="message-circle"
            title="An existing chat"
            detail={target === 'existing' ? destination?.title ?? 'Choose a chat' : 'Add runs to a chat you already have'}
            selected={target === 'existing'}
            onPress={() => pickScheduleChat(chatId, projectId, (c) => { setChatId(c.id); setTarget('existing'); })}
            accessibilityRole="radio"
            accessibilityState={{ checked: target === 'existing' }}
          />
          <Row
            icon="message-square"
            title="A separate schedule chat"
            detail="Create one on the first run and reuse it"
            selected={target === 'same'}
            onPress={() => setTarget('same')}
            accessibilityRole="radio"
            accessibilityState={{ checked: target === 'same' }}
          />
          <Row
            icon="plus-square"
            title="Starts a new chat"
            selected={target === 'new'}
            onPress={() => setTarget('new')}
            accessibilityRole="radio"
            accessibilityState={{ checked: target === 'new' }}
          />
        </Section>

        {target === 'existing' && (
          <>
            <SelectField label="Destination chat" value={destination?.title ?? 'Choose a chat'} onPress={() => pickScheduleChat(chatId, projectId, (c) => setChatId(c.id))} />
            {!!destinationProblem && <Text style={[styles.note, { color: colors.danger }]}>Choose an existing chat in this project before saving.</Text>}
          </>
        )}

        <Label>Project</Label>
        <SelectField label="Project" value={(projectId && projects[projectId]?.name) || 'No project'} onPress={pickProject} />

        <Label>Runs on</Label>
        <SelectField label="Runs on" value={deviceLabel(runOn)} onPress={() => pickScheduleDevice(runOn, setRunOn, !!workflowId)} />
        <Text style={[styles.note, { color: runWarning ? colors.danger : colors.textTertiary }]}>
          {runWarning ??
            (runOn === ANY_DEVICE
              ? 'Experimental: whichever of your devices has Clanker open when it’s due, computers first.'
              : 'Only that device runs it, while Clanker is open there. Its chats sync to your other devices.')}
        </Text>

        <Disclosure title="Advanced" initiallyOpen={!picked}>
          <Label>Model</Label>
          <SelectField label="Model" value={picked ? modelName(picked.model) : 'Choose a model'} onPress={pickModel} />
          {!endpoints.length && <Text style={[styles.note, { color: colors.danger }]}>Add a provider in Settings first.</Text>}
          {!!workflowId && (
            <Text style={[styles.note, note]}>
              {target !== 'new'
                ? 'Its agent steps use the destination chat’s model once it has one; this model starts a new schedule chat.'
                : 'Its agent steps run with this model.'}
            </Text>
          )}

          <Label>Missed runs</Label>
          <Select label="Missed runs" options={MISSED} value={missed} onChange={setMissed} />
          <Text style={[styles.note, note]}>
            {missed === 'catchUp'
              ? 'If it couldn’t run at the time (Clanker was closed there), it runs once when it can within 24 hours.'
              : 'If it couldn’t run at the time (Clanker was closed there), it waits for the next time.'}
          </Text>

          <Label>Run limit</Label>
          <View style={styles.pair}>
            <Text style={[styles.word, note]}>Stop after</Text>
            <Input
              value={limit}
              onChangeText={(t) => setLimit(t.replace(/\D/g, ''))}
              placeholder="∞"
              keyboardType="number-pad"
              maxLength={6}
              selectTextOnFocus
              accessibilityLabel="Stop after this many runs"
              style={styles.limit}
            />
            <Text style={[styles.word, note]}>runs</Text>
          </View>
          <Text style={[styles.note, note]}>
            {runLimit(limit)
              ? `${s?.runCount ? `It has run ${s.runCount} time${s.runCount === 1 ? '' : 's'} so far. ` : ''}Only runs at their set time count; Run now doesn’t.`
              : 'Leave it empty to keep running.'}
          </Text>

          <Label>Time zone</Label>
          <Input value={timezone} onChangeText={setTimezone} placeholder="Asia/Singapore" accessibilityLabel="Time zone" />
        </Disclosure>
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, 12) }]}>
        {s && <Button label="Delete" color={colors.danger} onPress={() => confirmDeleteSchedule(s, () => router.dismissTo('/schedules'))} />}
        <View style={styles.flex} />
        <Button label="Cancel" color={colors.textSecondary} onPress={() => router.back()} />
        <Button label={s ? 'Save' : 'Create'} color={colors.sendFg} background={colors.sendBg} disabled={!canSave} onPress={save} />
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
  grow: { flexGrow: 1, flexBasis: 160 },
  gone: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  content: { paddingHorizontal: 16, paddingBottom: 32 },
  prompt: { minHeight: 130, maxHeight: 320, lineHeight: 22, textAlignVertical: 'top', resize: 'vertical' } as object,
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  // A word and the field it goes with wrap together.
  pair: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  word: { fontSize: 15 },
  time: { width: 104, minHeight: 46, textAlign: 'center', fontVariant: ['tabular-nums'] },
  limit: { width: 88, minHeight: 46, textAlign: 'center', fontVariant: ['tabular-nums'] },
  small: { width: 60, minHeight: 46, textAlign: 'center', fontVariant: ['tabular-nums'] },
  days: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  cron: { marginTop: 10, fontFamily: fonts.mono },
  note: { fontSize: 13, lineHeight: 18, marginTop: 8, marginHorizontal: 4 },
  section: { marginBottom: 0 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  button: { height: 40, borderRadius: 999, paddingHorizontal: 18, justifyContent: 'center' },
  buttonText: { fontSize: 15, fontWeight: '600' },
});
