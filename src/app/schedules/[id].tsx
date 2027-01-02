import Feather from '@expo/vector-icons/Feather';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Row, Section, ToggleRow } from '@/components/Form';
import {
  confirmDeleteSchedule,
  editSchedule,
  editScheduleInChat,
  openScheduleChat,
  openWorkflowRun,
  openWorkflows,
  pickScheduleChat,
  pickScheduleDevice,
  runNow,
  shortTime,
  useMinute,
} from '@/components/ScheduleActions';
import { useReach } from '@/lib/devices/reach';
import { cantRunNow } from '@/lib/schedules/runner';
import { describeWhen, nextRuns } from '@/lib/schedules/cron';
import { inputRows, targetProblem, trustNote, workflowOf } from '@/lib/schedules/targets';
import { deviceChoices, deviceLabel, runsOn } from '@/lib/schedules/where';
import { useTheme } from '@/lib/theme';
import { useChatList } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { ANY_DEVICE, limitReached, useSchedules } from '@/store/schedules';
import { useFlowHistory, useWorkflows } from '@/store/workflows';

const RUN_CHATS_SHOWN = 20;

/** One schedule: what it does, when, its settings, and the chats its runs made. */
export default function ScheduleScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const s = useSchedules((st) => st.schedules[id]);
  const project = useProjects((st) => (s?.projectId ? st.projects[s.projectId] : undefined));
  const conversations = useChatList();
  // Its workflow, and whether this device has it or has trusted it, change what the page says.
  const workflows = useWorkflows((st) => st.workflows);
  useFlowHistory((st) => st.trusted);
  const now = useMinute();
  // Which device it runs on, and whether Run now can reach it, change with these.
  useDevices((st) => st.devices);
  useReach();

  const runs = useMemo(
    () =>
      Object.values(conversations)
        .filter((c) => c.scheduleId === id || (s?.target === 'existing' && c.id === s.chatId))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations, id, s]
  );

  if (!s) {
    return (
      <View style={[styles.container, styles.gone, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title: '' }} />
        <Text style={{ color: colors.textTertiary }}>This schedule was deleted.</Text>
      </View>
    );
  }

  let next: number[] = [];
  try {
    if (s.enabled && !limitReached(s)) next = nextRuns(s.when, s.timezone, now, 3);
  } catch {
    // A cron this version can't read: shown as it is above.
  }
  const update = useSchedules.getState().update;
  const last = s.lastRun;
  const why = cantRunNow(s);
  const where = runsOn(s);
  const workflow = workflowOf(s, workflows);
  const problem = targetProblem(s, workflows);
  // Only the device that runs it knows whether it has read and trusted its workflow.
  const review = workflow && (where === ANY_DEVICE || where === selfDeviceId()) ? trustNote(s, workflow) : null;
  const lastStatus = last
    ? last.status === 'running'
      ? 'Running now'
      : last.status === 'error'
        ? `Failed: ${last.error ?? 'unknown error'}`
        : 'Finished'
    : undefined;

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Stack.Screen
        options={{
          title: s.title,
          headerRight: () => (
            <Pressable onPress={() => editSchedule(s.id)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Edit schedule">
              <Feather name="edit-2" size={20} color={colors.text} />
            </Pressable>
          ),
        }}
      />

      {s.workflowId ? (
        <Section
          title="Runs"
          footer={
            problem
              ? problem.detail
              : 'Each run launches the workflow itself on the device it’s set to, with these inputs. Nothing is sent as a prompt.'
          }
        >
          <Row
            icon="git-branch"
            title={workflow ? workflow.name : 'A workflow that isn’t here'}
            detail={workflow ? `/${workflow.slug}${problem ? ` · its inputs need fixing` : ''}` : 'It was deleted, or hasn’t synced to this device yet.'}
            onPress={workflow ? openWorkflows : undefined}
          />
          {workflow &&
            inputRows(s, workflow).map(([name, value]) => <Row key={name} title={name} value={value || '(nothing)'} muted />)}
          {!!review && <Row icon="alert-circle" title="Review and trust it here" detail={review} tint="link" onPress={openWorkflows} />}
        </Section>
      ) : (
        <Section title="Prompt">
          <View style={styles.prompt}>
            <Text selectable style={[styles.promptText, { color: colors.text }]}>
              {s.prompt}
            </Text>
          </View>
        </Section>
      )}

      <Section
        title="When"
        footer={`Times are in ${s.timezone}. ${s.enabled ? '' : 'Turned back on, it doesn’t catch up on runs missed while it was off.'}`}
      >
        <ToggleRow icon="power" title="On" value={s.enabled} onValueChange={(on) => useSchedules.getState().setEnabled(s.id, on)} />
        <Row icon="clock" title={describeWhen(s.when, s.timezone)} detail={'cron' in s.when ? `cron ${s.when.cron}` : undefined} />
        {next.map((t, i) => (
          <Row key={t} icon={i === 0 ? 'chevrons-right' : undefined} title={shortTime(t)} muted={i > 0} detail={i === 0 ? 'Next run' : undefined} />
        ))}
        {s.enabled && !next.length && (
          <Row icon="check" title="Won’t run again" detail={limitReached(s) ? 'It has made all the runs its limit allows.' : undefined} muted />
        )}
      </Section>

      <Section title="Send results to">
        <Row
          icon="message-circle"
          title="An existing chat"
          detail={s.target === 'existing' ? conversations[s.chatId ?? '']?.title ?? 'Chat unavailable — choose another' : 'Add runs to a chat you already have'}
          selected={s.target === 'existing'}
          onPress={() => pickScheduleChat(s.chatId, s.projectId, (c) => update(s.id, { target: 'existing', chatId: c.id }))}
          accessibilityRole="radio"
        />
        <Row
          icon="message-square"
          title="A separate schedule chat"
          detail="Create one on the first run and reuse it"
          selected={s.target === 'same'}
          onPress={() => update(s.id, { target: 'same' })}
          accessibilityRole="radio"
        />
        <Row
          icon="plus-square"
          title="Starts a new chat"
          selected={s.target === 'new'}
          onPress={() => update(s.id, { target: 'new' })}
          accessibilityRole="radio"
        />
      </Section>

      <Section
        title="Runs on"
        footer={
          where === ANY_DEVICE
            ? 'Experimental: whichever of your devices has Clanker open when it’s due, computers first. A phone counts while it’s open or has “Stay reachable” on.'
            : 'Only this device runs it, while Clanker is open there (a phone: open, or with “Stay reachable” on). The chats its runs make sync to your other devices.'
        }
      >
        <Row
          icon={where === ANY_DEVICE ? 'shuffle' : deviceChoices().find((d) => d.id === where)?.phone ? 'smartphone' : 'monitor'}
          title={deviceLabel(where)}
          tint="link"
          detail="Tap to change"
          onPress={() => pickScheduleDevice(where, (runOn) => update(s.id, { runOn }), !!s.workflowId)}
        />
      </Section>

      <Section title="If it couldn’t run on time" footer="Catching up runs it once when it can within 24 hours, however many times it was due.">
        <Row
          icon="rotate-ccw"
          title="Catch up once"
          selected={s.missed === 'catchUp'}
          onPress={() => update(s.id, { missed: 'catchUp' })}
          accessibilityRole="radio"
        />
        <Row icon="skip-forward" title="Skip it" selected={s.missed === 'skip'} onPress={() => update(s.id, { missed: 'skip' })} accessibilityRole="radio" />
      </Section>

      {!!s.maxRuns && (
        <Section title="Run limit" footer="Only runs at their set time count; Run now doesn’t.">
          <Row
            icon="hash"
            title={`Stops after ${s.maxRuns} run${s.maxRuns === 1 ? '' : 's'}`}
            value={`${Math.min(s.runCount ?? 0, s.maxRuns)} done`}
          />
          {(s.runCount ?? 0) > 0 && (
            <Row icon="rotate-ccw" title="Start counting again" tint="link" onPress={() => useSchedules.getState().resetRuns(s.id)} />
          )}
        </Section>
      )}

      <Section title="Runs with">
        <Row icon="cpu" title="Model" value={s.model} />
        {project && <Row icon="folder" title="Project" value={project.name} />}
      </Section>

      {last && (
        <Section title="Last run" footer={last.runId ? 'A workflow run’s steps are kept on the device that ran it.' : undefined}>
          <Row
            icon={last.status === 'error' ? 'alert-circle' : last.status === 'running' ? 'loader' : 'check-circle'}
            title={lastStatus!}
            detail={`${shortTime(last.at)}${last.deviceName ? ` on ${last.deviceName}` : ''}`}
            onPress={last.chatId ? () => openScheduleChat(last.chatId!) : undefined}
          />
          {!!last.runId && (
            <Row icon="git-branch" title="Its workflow run" detail="What each step did" tint="link" onPress={() => openWorkflowRun(last.runId!)} />
          )}
        </Section>
      )}

      {runs.length > 0 && (
        <Section title={s.target === 'existing' ? 'Destination and past run chats' : s.target === 'same' ? 'Its chat' : 'Chats from its runs'}>
          {runs.slice(0, RUN_CHATS_SHOWN).map((c) => (
            <Row key={c.id} icon="message-circle" title={c.title} detail={shortTime(c.createdAt)} onPress={() => openScheduleChat(c.id)} />
          ))}
        </Section>
      )}

      <Section
        footer={
          why
            ? `Run now isn’t available: ${why}`
            : where !== ANY_DEVICE && where !== selfDeviceId()
              ? `Run now runs it on ${deviceLabel(where)}.`
              : undefined
        }
      >
        <Row icon="play" title="Run now" tint="link" disabled={!!why || last?.status === 'running'} onPress={() => runNow(s)} />
        <Row icon="edit-2" title="Edit" tint="link" onPress={() => editSchedule(s.id)} />
        <Row icon="message-circle" title="Change in chat" tint="link" onPress={() => editScheduleInChat(s)} />
        <Row icon="trash-2" title="Delete schedule" tint="danger" onPress={() => confirmDeleteSchedule(s, () => router.back())} />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  gone: { alignItems: 'center', justifyContent: 'center' },
  content: { paddingVertical: 8, paddingBottom: 48 },
  prompt: { paddingHorizontal: 16, paddingVertical: 12 },
  promptText: { fontSize: 15, lineHeight: 21 },
});
