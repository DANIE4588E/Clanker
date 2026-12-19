import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { stopStreaming } from '@/lib/chat';
import { describeEffort } from '@/lib/providers/effort';
import type { SwarmRun, SwarmTask } from '@/lib/swarm/core';
import { useTheme } from '@/lib/theme';
import { runsForChat, swarmForChat, useSwarms } from '@/store/swarms';
import { agentUsage, overview, taskActivity } from './swarmView';

const labels = { todo: 'Waiting', running: 'Running', blocked: 'Blocked', done: 'Done', failed: 'Failed', skipped: 'Skipped' };
const plain = (text: string) => text.replace(/\*\*/g, '');

export function SwarmBoard({ chatId }: { chatId: string | null }) {
  const { colors: c } = useTheme();
  const current = useSwarms((s) => swarmForChat(s, chatId));
  const runs = useSwarms(useShallow((s) => runsForChat(s, chatId)));
  // Browsing history should never replace the live run or its Stop action in chat.
  const [history, setHistory] = useState<{ current: string; selected: string }>();
  if (!current) return <Text style={[s.body, { color: c.textSecondary }]}>{chatId ? 'Start a team with /megaswarm to see its work here.' : 'Open a chat to see its swarm.'}</Text>;
  const run = (history?.current === current.id && runs.find((r) => r.id === history.selected)) || current;
  const { tasks, count, status, tone, active } = overview(run, c);
  return (
    <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
      {runs.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {runs.map((r, i) => <Pressable key={r.id} accessibilityRole="button" accessibilityState={{ selected: r === run }}
          onPress={() => setHistory({ current: current.id, selected: r.id })} style={s.history}>
          <Text style={[s.meta, { color: r === run ? c.accentText : c.textSecondary }]}>{i ? new Date(r.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Latest'}</Text>
        </Pressable>)}
      </ScrollView>}
      <Text selectable style={[s.goal, { color: c.text }]}>{run.goal}</Text>
      <View style={[s.row, { minHeight: 40 }]}>
        <Text style={[s.meta, { color: tone }]}>{status}</Text>
        <Text style={[s.meta, s.flex, { color: c.textSecondary }]}>{count || (active ? run.phase : '')}</Text>
        {active && <Pressable accessibilityRole="button" onPress={() => stopStreaming(run.conversationId)} hitSlop={8}>
          <Text style={{ color: c.danger, fontSize: 14 }}>Stop</Text>
        </Pressable>}
      </View>
      {!!run.error && <Text selectable style={[s.detail, { color: c.danger }]}>{run.error}</Text>}
      {['stopped', 'fixing', 'error'].includes(run.status) && !run.error && !!run.summary && <Text selectable style={[s.detail, { color: c.textSecondary }]}>{plain(run.summary)}</Text>}
      {!!tasks.length && <Text style={[s.label, { color: c.text, paddingVertical: 9 }]}>Tasks</Text>}
      {tasks.map((task) => <Task key={`${run.id}:${task.id}`} run={run} task={task} />)}
      <Usage key={run.id} run={run} />
      <Messages key={`messages:${run.id}`} run={run} />
    </ScrollView>
  );
}

function Task({ run, task: t }: { run: SwarmRun; task: SwarmTask }) {
  const { colors: c } = useTheme();
  const [open, setOpen] = useState(false);
  const { text, steps } = taskActivity(run, t);
  const owner = run.agents.find((a) => a.id === t.owner);
  const trouble = t.status === 'blocked' || t.status === 'failed';
  const tone = trouble ? c.danger : t.status === 'done' ? c.success : t.status === 'running' ? c.accentText : c.textSecondary;
  const details = [t.brief !== text && t.brief, t.fixOf && `Fix for ${t.fixOf}`, t.acceptance && `Acceptance: ${t.acceptance}`,
    t.scope.length && `Scope: ${t.scope.join(', ')}`, t.dependsOn.length && `After: ${t.dependsOn.join(', ')}`,
    t.files?.length && `Files: ${t.files.join(', ')}`, t.tokens.calls && `${t.tokens.calls} calls · ${t.tokens.input + t.tokens.output} tokens · ${t.tokens.cached} cached`].filter(Boolean);
  return <View style={[s.task, { borderColor: c.border }]}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ gap: 4 }}>
      <View style={s.row}>
        <Text numberOfLines={open ? undefined : 2} style={[s.label, s.flex, { color: c.text }]}>{t.title}</Text>
        {owner && <Text numberOfLines={1} style={[s.meta, { color: c.textSecondary, maxWidth: '27%' }]}>{owner.name}</Text>}
        <Text style={[s.meta, { color: tone }]}>{labels[t.status]}</Text>
        <Chevron open={open} />
      </View>
      <View style={s.row}>
        <Text numberOfLines={open ? undefined : 1} style={[s.flex, s.detail, { color: trouble ? c.danger : c.textSecondary }]}>{plain(text)}</Text>
        <View style={s.segments} accessible accessibilityLabel={['Not started', 'Assigned', 'Update received', 'Completed'][steps]}>
          {[1, 2, 3].map((i) => <View key={i} style={[s.segment, { backgroundColor: steps >= i ? tone : c.segmentTrack }]} />)}
        </View>
      </View>
    </Pressable>
    {!!t.outOfScope?.length && <Text selectable style={[s.detail, { color: c.danger }]}>Outside scope: {t.outOfScope.join(', ')}</Text>}
    {open && details.map((value, i) => <Text key={i} selectable style={[s.detail, { color: c.textSecondary }]}>{value}</Text>)}
  </View>;
}

function Chevron({ open }: { open: boolean }) {
  const { colors } = useTheme();
  return <Feather name={open ? 'chevron-down' : 'chevron-right'} size={13} color={colors.textSecondary} />;
}

function Section({ title, value, open, toggle }: { title: string; value: string; open: boolean; toggle: () => void }) {
  const { colors: c } = useTheme();
  return <Pressable style={[s.row, s.section, { borderColor: c.border }]} accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={toggle}>
    <Text style={[s.label, s.flex, { color: c.text }]}>{title}</Text>
    <Text style={[s.meta, { color: c.textSecondary }]}>{value}</Text>
    <Chevron open={open} />
  </Pressable>;
}

function Usage({ run }: { run: SwarmRun }) {
  const { colors: c } = useTheme();
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const { busy, idle, peak } = agentUsage(run);
  const lead = run.agents.find((a) => a.kind === 'lead');
  const effort = run.effort ? describeEffort(run.effort)[0] : 'Default effort';
  const total = run.stats.input + run.stats.output;
  return <View>
    <Section title="Team & usage" value={`${total.toLocaleString()} tokens`} open={open} toggle={() => setOpen(!open)} />
    {open && <View style={{ paddingBottom: 6 }}>
      <Text style={[s.detail, { color: c.textSecondary, marginBottom: 6 }]}>{run.agents.length} agents · {lead?.name} leads · {effort}</Text>
      {busy.map(({ agent, tokens }) => <View key={agent.id} style={[s.row, { minHeight: 30 }]} accessible accessibilityLabel={`${agent.name}, ${agent.status}, ${tokens} tokens, ${agent.cached} cached`}>
        <Text style={[s.meta, { color: c.text, width: '32%' }]}>{agent.name}</Text>
        <View style={[s.flex, s.track, { backgroundColor: c.surface }]}>
          <View style={[s.track, { backgroundColor: c.accent, width: `${100 * tokens / peak}%` }]} />
        </View>
        <Text style={[s.meta, s.number, { color: c.text }]}>{tokens.toLocaleString()}</Text>
      </View>)}
      {!!idle.length && <Pressable style={[s.row, { minHeight: 36 }]} accessibilityRole="button" accessibilityState={{ expanded: all }} onPress={() => setAll(!all)}>
        <Text style={[s.meta, s.flex, { color: c.textSecondary }]}>{idle.length} idle</Text>
        <Text style={[s.meta, { color: c.textSecondary }]}>0 tokens</Text>
        <Chevron open={all} />
      </Pressable>}
      {all && !!idle.length && <Text style={[s.detail, { color: c.textSecondary }]}>{idle.map(({ agent }) => agent.name).join(', ')}</Text>}
    </View>}
  </View>;
}

function Messages({ run }: { run: SwarmRun }) {
  const { colors: c } = useTheme();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(20);
  return <View>
    <Section title="Shared messages" value={String(run.messages.length)} open={open} toggle={() => setOpen(!open)} />
    {open && !run.messages.length && <Text style={[s.detail, { color: c.textSecondary }]}>No messages yet.</Text>}
    {open && run.messages.slice(-limit).reverse().map((m) => <View key={m.id} style={{ gap: 3, paddingVertical: 7 }}>
      <View style={s.row}>
        <Text style={[s.label, { color: c.text }]}>{m.fromName}</Text>
        <Text style={[s.meta, s.flex, { color: m.kind === 'blocker' ? c.danger : c.textSecondary }]}>{m.kind}{m.taskId ? ` · ${m.taskId}` : ''}</Text>
      </View>
      <Text selectable style={[s.detail, { color: c.textSecondary }]}>{plain(m.text)}</Text>
    </View>)}
    {open && run.messages.length > limit && <Pressable accessibilityRole="button" onPress={() => setLimit(limit + 20)} style={s.history}>
      <Text style={{ color: c.accentText }}>Show older ({run.messages.length - limit})</Text>
    </Pressable>}
  </View>;
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  body: { paddingHorizontal: 20, paddingTop: 10, paddingBottom: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  goal: { fontSize: 15, lineHeight: 21, fontWeight: '500' },
  label: { fontSize: 14, lineHeight: 19, fontWeight: '500' },
  meta: { fontSize: 13, lineHeight: 18 },
  detail: { fontSize: 13, lineHeight: 19 },
  history: { paddingVertical: 10, paddingRight: 14 },
  task: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12, gap: 5 },
  segments: { width: 62, flexDirection: 'row', gap: 3 },
  segment: { flex: 1, height: 4, borderRadius: 1 },
  section: { minHeight: 42, borderTopWidth: StyleSheet.hairlineWidth },
  number: { minWidth: 52, textAlign: 'right', fontVariant: ['tabular-nums'] },
  track: { height: 6, borderRadius: 2 },
});
