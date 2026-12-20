import Feather from '@expo/vector-icons/Feather';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SegmentedControl } from '@/components/SegmentedControl';
import { useShallow } from 'zustand/react/shallow';
import { stopStreaming } from '@/lib/chat';
import { friendlyModelName } from '@/lib/modelNames';
import { roleModelFor, type SwarmAgentStatus, type SwarmRun, type SwarmTask, type SwarmTaskStatus } from '@/lib/swarm/core';
import { useTheme, type Colors } from '@/lib/theme';
import { useSettings } from '@/store/settings';
import { runsForChat, swarmForChat, useSwarms } from '@/store/swarms';
import { agentUsage, overview, taskActivity } from './swarmView';

const TASK_LABEL: Record<SwarmTaskStatus, string> = { todo: 'Waiting', running: 'Running', blocked: 'Blocked', done: 'Done', failed: 'Failed', skipped: 'Skipped' };
const AGENT_LABEL: Record<SwarmAgentStatus, string> = { idle: 'Idle', planning: 'Planning', working: 'Working', verifying: 'Checking', done: 'Done', error: 'Failed', stopped: 'Stopped' };
const plain = (text: string) => text.replace(/\*\*/g, '');

/** How much a worker spent, and how much of it came back from the cache. */
const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

type Filter = 'all' | 'run' | 'block' | 'done' | 'wait';
const FILTERS: { key: Filter; label: string; has: (t: SwarmTask) => boolean }[] = [
  { key: 'all', label: 'All', has: () => true },
  { key: 'run', label: 'Running', has: (t) => t.status === 'running' },
  { key: 'block', label: 'Blocked', has: (t) => t.status === 'blocked' || t.status === 'failed' },
  { key: 'done', label: 'Done', has: (t) => t.status === 'done' },
  { key: 'wait', label: 'Waiting', has: (t) => t.status === 'todo' || t.status === 'skipped' },
];
const FILTER_OPTIONS = FILTERS.map((f) => ({ value: f.key, label: f.label }));

export function SwarmBoard({ chatId }: { chatId: string | null }) {
  const { colors: c } = useTheme();
  const current = useSwarms((s) => swarmForChat(s, chatId));
  const runs = useSwarms(useShallow((s) => runsForChat(s, chatId)));
  // Browsing history should never replace the live run or its Stop action in chat.
  const [history, setHistory] = useState<{ current: string; selected: string }>();
  const [filter, setFilter] = useState<Filter>('all');
  const [showIdle, setShowIdle] = useState(false);
  const [showAllActivity, setShowAllActivity] = useState(false);
  if (!current) return <Text style={[s.body, { color: c.textSecondary }]}>{chatId ? 'Start a team with /megaswarm to see its work here.' : 'Open a chat to see its swarm.'}</Text>;
  const run = (history?.current === current.id && runs.find((r) => r.id === history.selected)) || current;
  const { tasks, count, status, tone, active } = overview(run, c);
  const done = tasks.filter((t) => t.status === 'done').length;
  const shown = FILTERS.find((f) => f.key === filter) ?? FILTERS[0];
  const visible = tasks.filter(shown.has);
  const activity = run.messages.slice().reverse();
  return (
    <ScrollView style={s.scroll} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
      {runs.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {runs.map((r, i) => <Pressable key={r.id} accessibilityRole="button" accessibilityState={{ selected: r === run }}
          onPress={() => setHistory({ current: current.id, selected: r.id })} style={s.history}>
          <Text style={[s.meta, { color: r === run ? c.accentText : c.textSecondary }]}>{i ? new Date(r.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Latest'}</Text>
        </Pressable>)}
      </ScrollView>}

      <Goal run={run} status={status} tone={tone} count={count} active={active} done={done} total={tasks.length}
        filter={filter} setFilter={setFilter} />
      {!!run.error && <Text selectable style={[s.detail, s.pad, { color: c.danger }]}>{run.error}</Text>}
      {['stopped', 'fixing', 'error'].includes(run.status) && !run.error && !!run.summary && <Text selectable style={[s.detail, s.pad, { color: c.textSecondary }]}>{plain(run.summary)}</Text>}

      {!!tasks.length && <Usage run={run} filter={filter} visible={visible} showIdle={showIdle} setShowIdle={setShowIdle} />}
      {!!tasks.length && <Plan run={run} tasks={visible} filtered={filter !== 'all'} />}
      {!!activity.length && <Activity run={run} all={showAllActivity} setAll={setShowAllActivity} />}
    </ScrollView>
  );
}

/** The goal, how far the run is, the way to stop it, and the filter the plan below obeys. */
function Goal({ run, status, tone, count, active, done, total, filter, setFilter }: {
  run: SwarmRun; status: string; tone: string; count: string; active: boolean; done: number; total: number;
  filter: Filter; setFilter: (f: Filter) => void;
}) {
  const { colors: c } = useTheme();
  const elapsed = useElapsed(run.createdAt, active);
  const spent = run.stats.input + run.stats.output;
  const num = (text: string) => <Text style={{ color: c.text, fontWeight: '600' }}>{text}</Text>;
  return (
    <View style={[s.pad, s.block, { borderBottomColor: c.border }]}>
      <View style={s.row}>
        <View style={[s.dot, { backgroundColor: tone }]} />
        <Text style={[s.status, { color: c.text }]}>{status}</Text>
        {active && <Text style={[s.meta, { color: c.textTertiary }]}>{elapsed}</Text>}
        <View style={s.flex} />
        {active && <Pressable accessibilityRole="button" accessibilityLabel="Stop the swarm" onPress={() => stopStreaming(run.conversationId)} hitSlop={8} style={s.stop}>
          <Text style={[s.meta, { color: c.danger }]}>Stop</Text>
        </Pressable>}
      </View>
      <Text selectable style={[s.goal, { color: c.text }]}>{run.goal}</Text>
      <View style={[s.bar, { backgroundColor: c.segmentTrack }]}>
        <View style={[s.barFill, { width: `${total ? (100 * done) / total : 0}%`, backgroundColor: run.status === 'error' ? c.danger : c.accent }]} />
      </View>
      <View style={s.inline}>
        {!!count && <Text style={[s.meta, { color: c.textTertiary }]}>{num(count)}</Text>}
        {!count && active && <Text style={[s.meta, { color: c.textTertiary }]}>{run.phase}</Text>}
        {!!spent && <Text style={[s.meta, { color: c.textTertiary }]}>{num(spent.toLocaleString())} tokens</Text>}
        {!!run.stats.calls && <Text style={[s.meta, { color: c.textTertiary }]}>{num(String(run.stats.calls))} calls</Text>}
        {run.options.verify && <Text style={[s.meta, { color: c.textTertiary }]}>verify on</Text>}
      </View>
      <SegmentedControl size="sm" value={filter} onChange={setFilter} options={FILTER_OPTIONS} />
    </View>
  );
}

function useElapsed(since: number, live: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return clock(now - since);
}

/** Every worker as one row: what it is doing and what it cost. */
function Usage({ run, filter, visible, showIdle, setShowIdle }: {
  run: SwarmRun; filter: Filter; visible: SwarmTask[]; showIdle: boolean; setShowIdle: (v: boolean) => void;
}) {
  const { colors: c } = useTheme();
  const friendly = useSettings((s) => s.friendlyModelNames);
  const { busy, idle, peak } = agentUsage(run);
  const ids = useMemo(() => new Set(visible.map((t) => t.id)), [visible]);
  const rows = filter === 'all' ? busy : busy.filter(({ agent }) => !agent.taskId || ids.has(agent.taskId));
  const nameOf = (model: string) => (friendly ? friendlyModelName(model) || model : model);
  const planner = roleModelFor(run, 'planner');
  const worker = roleModelFor(run, 'worker');
  return (
    <View style={[s.pad, s.block, { borderBottomColor: c.border }]}>
      {!rows.length && <Text style={[s.detail, { color: c.textTertiary }]}>Nothing on this filter.</Text>}
      {rows.map(({ agent, tokens: spent }) => {
        const task = agent.taskId ? run.tasks[agent.taskId] : undefined;
        const tone = agentTone(agent.status, run, c);
        return (
          <View key={agent.id} accessible accessibilityLabel={`${agent.name}, ${AGENT_LABEL[agent.status]}, ${spent} tokens, ${agent.cached} cached, ${nameOf(agent.model)}`}
            style={[s.urow, { borderColor: c.border }]}>
            <View style={[s.dot, { backgroundColor: tone }]} />
            <Text numberOfLines={1} style={[s.uname, { color: c.text }]}>{agent.name}</Text>
            <View style={[s.flex, s.track, { backgroundColor: c.surface }]}>
              <View style={[s.track, s.trackFill, { width: `${Math.max(2, (100 * spent) / peak)}%`, backgroundColor: c.accent }]}>
                {!!agent.cached && spent > 0 && <View style={[s.trackFill, { width: `${(100 * Math.min(agent.cached, spent)) / spent}%`, backgroundColor: c.accent, opacity: 0.3 }]} />}
              </View>
            </View>
            <Text style={[s.uval, { color: c.textSecondary }]}>{spent ? `${tokens(spent)} tok` : '—'}</Text>
            <Text numberOfLines={1} style={[s.uval, s.uend, { color: spent ? c.textSecondary : tone }]}>{agent.calls ? `${agent.calls} calls` : AGENT_LABEL[agent.status]}</Text>
            {task ? <Text numberOfLines={1} style={[s.utask, { color: c.textTertiary }]}>{task.title}</Text> : null}
          </View>
        );
      })}
      {!!idle.length && (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showIdle }} onPress={() => setShowIdle(!showIdle)} style={[s.urow, { borderColor: c.border }]}>
          <View style={[s.dot, { backgroundColor: c.border }]} />
          <Text style={[s.uname, { color: c.textSecondary }]}>{idle.length} idle</Text>
          <View style={s.flex} />
          <Text style={[s.uval, { color: c.textTertiary }]}>{showIdle ? 'hide' : 'show'}</Text>
        </Pressable>
      )}
      {showIdle && !!idle.length && <Text style={[s.detail, { color: c.textTertiary }]}>{idle.map(({ agent }) => agent.name).join(', ')}</Text>}
      <Text style={[s.detail, { color: c.textTertiary }]}>
        {planner.model === worker.model
          ? `Everyone on ${nameOf(planner.model)}.`
          : `${run.agents.find((a) => a.kind === 'lead')?.name ?? 'Lead'} on ${nameOf(planner.model)}, workers on ${nameOf(worker.model)}.`}
      </Text>
    </View>
  );
}

/** The plan as a rail of milestones, then one row per task. */
function Plan({ run, tasks, filtered }: { run: SwarmRun; tasks: SwarmTask[]; filtered: boolean }) {
  const { colors: c } = useTheme();
  const order = run.order.map((id) => run.tasks[id]).filter(Boolean);
  const rail = filtered ? order.filter((t) => tasks.includes(t)) : order;
  return (
    <View style={[s.pad, s.block, { borderBottomColor: c.border }]}>
      <View style={s.rail}>
        {rail.map((t) => <View key={t.id} style={[s.railSeg, { backgroundColor: taskTone(t.status, c) }]} />)}
      </View>
      {!tasks.length && <Text style={[s.detail, { color: c.textTertiary }]}>No task on this filter.</Text>}
      {tasks.map((t) => <Task key={`${run.id}:${t.id}`} run={run} task={t} />)}
    </View>
  );
}

function Task({ run, task: t }: { run: SwarmRun; task: SwarmTask }) {
  const { colors: c } = useTheme();
  const [open, setOpen] = useState(false);
  const { text } = taskActivity(run, t);
  const owner = run.agents.find((a) => a.id === t.owner || a.name === t.owner);
  const trouble = t.status === 'blocked' || t.status === 'failed';
  const tone = taskTone(t.status, c);
  const spent = t.tokens.input + t.tokens.output;
  const took = t.startedAt && t.finishedAt ? clock(t.finishedAt - t.startedAt) : '';
  // The rail already says finished or waiting, so only the states that need a word get one.
  const label = t.status === 'running' || trouble ? TASK_LABEL[t.status] : '';
  const second = [label, spent ? `${tokens(spent)} tok` : '', took, trouble && (t.blockedReason || t.error)].filter(Boolean).join(' · ');
  const details = [t.brief !== text && t.brief, t.deliverable && `Deliverable: ${t.deliverable}`, t.acceptance && `Acceptance: ${t.acceptance}`,
    t.scope.length && `Scope: ${t.scope.join(', ')}`, t.dependsOn.length && `After: ${t.dependsOn.join(', ')}`,
    t.files?.length && `Files: ${t.files.join(', ')}`, t.outOfScope?.length && `Outside scope: ${t.outOfScope.join(', ')}`,
    t.tokens.calls && `${t.tokens.calls} calls · ${t.tokens.input} in · ${t.tokens.output} out · ${t.tokens.cached} cached`].filter(Boolean);
  return (
    <View style={[s.task, { borderColor: c.border }]}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={s.taskRow}>
        <View style={[s.railMark, { backgroundColor: tone }]} />
        <View style={[s.flex, { gap: 3 }]}>
          <View style={s.row}>
            <Text numberOfLines={open ? undefined : 2} style={[s.taskTitle, s.flex, { color: c.text }]}>{t.title}</Text>
            {owner ? <Text style={[s.meta, { color: c.textTertiary }]}>{owner.name}</Text> : null}
            <Feather name={open ? 'chevron-down' : 'chevron-right'} size={13} color={c.textTertiary} />
          </View>
          <Text numberOfLines={open ? undefined : 1} style={[s.detail, { color: trouble ? c.danger : c.textSecondary }]}>{plain(text)}</Text>
          <Text style={[s.meta, { color: c.textTertiary }]}>{second}</Text>
        </View>
      </Pressable>
      {open && details.map((value, i) => <Text key={i} selectable style={[s.detail, { color: c.textSecondary }]}>{value}</Text>)}
    </View>
  );
}

/** The board's messages, newest first, with the older ones folded away. */
function Activity({ run, all, setAll }: { run: SwarmRun; all: boolean; setAll: (v: boolean) => void }) {
  const { colors: c } = useTheme();
  const feed = run.messages.slice().reverse();
  const head = all ? feed : feed.slice(0, 4);
  return (
    <View style={[s.pad, s.block]}>
      {head.map((m) => {
        const agent = run.agents.find((a) => a.id === m.from || a.name === m.from);
        const tone = m.kind === 'blocker' ? c.danger : agent?.color ?? c.toggleTrack;
        return (
          <View key={m.id} style={s.event}>
            <View style={[s.dot, s.dotTop, { backgroundColor: tone }]} />
            <Text style={[s.detail, s.flex, { color: c.textSecondary }]}>
              <Text style={{ color: c.text, fontWeight: '600' }}>{m.fromName}</Text> {plain(m.text)}
              {m.taskId ? <Text style={{ color: c.textTertiary }}> · {m.taskId}</Text> : null}
            </Text>
            <Text style={[s.meta, { color: c.textTertiary }]}>{new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
          </View>
        );
      })}
      {feed.length > head.length || all ? (
        <Pressable accessibilityRole="button" onPress={() => setAll(!all)} style={[s.more, { borderColor: c.border }]}>
          <Text style={[s.meta, { color: c.textSecondary }]}>{all ? 'Show less' : `Show ${feed.length - head.length} earlier`}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function taskTone(status: SwarmTaskStatus, c: Colors) {
  // Grey is finished, the accent is live, red needs you: green would be a fourth meaning.
  if (status === 'done') return c.textTertiary;
  if (status === 'running') return c.accent;
  if (status === 'blocked' || status === 'failed') return c.danger;
  return c.toggleTrack;
}

function agentTone(status: SwarmAgentStatus, run: SwarmRun, c: Colors) {
  if (status === 'working' || status === 'planning' || status === 'verifying') return c.accent;
  if (status === 'error') return c.danger;
  if (status === 'done') return c.textTertiary;
  return run.status === 'done' ? c.textTertiary : c.toggleTrack;
}

const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  body: { padding: 0 },
  scroll: { flex: 1 },
  pad: { paddingHorizontal: 14, paddingBottom: 12 },
  block: { paddingTop: 12, borderBottomWidth: StyleSheet.hairlineWidth, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  inline: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 },
  goal: { fontSize: 14.5, lineHeight: 20, fontWeight: '600', letterSpacing: -0.1 },
  status: { fontSize: 13.5, fontWeight: '500' },
  meta: { fontSize: 12, lineHeight: 17, fontVariant: ['tabular-nums'] },
  detail: { fontSize: 12.5, lineHeight: 18 },
  stop: { paddingHorizontal: 4, paddingVertical: 4 },
  history: { paddingVertical: 8, paddingRight: 14, paddingLeft: 14 },
  bar: { height: 3, borderRadius: 2, overflow: 'hidden' },
  barFill: { height: 3, borderRadius: 2 },
  urow: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 26, flexWrap: 'wrap' },
  uname: { fontSize: 13, fontWeight: '500', width: 56 },
  uval: { fontSize: 12.5, minWidth: 52, textAlign: 'right', fontVariant: ['tabular-nums'] },
  uend: { minWidth: 46 },
  utask: { fontSize: 12, width: '100%', paddingLeft: 21 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotTop: { marginTop: 6 },
  track: { height: 4, borderRadius: 2 },
  trackFill: { height: 4, borderRadius: 2, overflow: 'hidden' },
  rail: { flexDirection: 'row', gap: 2 },
  railSeg: { flex: 1, height: 3, borderRadius: 2 },
  task: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10, paddingBottom: 10 },
  taskRow: { flexDirection: 'row', gap: 10 },
  // A 2px rail on the left of each task carries its status, so the row needs no badge.
  railMark: { width: 2, borderRadius: 1, alignSelf: 'stretch' },
  taskTitle: { fontSize: 13.5, lineHeight: 19, fontWeight: '500', letterSpacing: -0.05 },
  event: { flexDirection: 'row', gap: 8, paddingVertical: 4 },
  more: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, minHeight: 32, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
});
