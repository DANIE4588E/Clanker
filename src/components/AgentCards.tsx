import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AgentAction } from '@/lib/agent/bridge';
import { nextWake, pendingAsks, type Agent, type AgentAsk } from '@/lib/agent/core';
import { askText } from '@/lib/agent/policy';
import { agentAct } from '@/lib/agent/runner';
import type { ToolPart } from '@/lib/providers';
import { useTheme } from '@/lib/theme';
import { AGENT_ID, useAgent } from '@/store/agent';
import { useChats } from '@/store/chats';
import { useUI } from '@/store/ui';
import { ApprovalCard } from './ApprovalCard';
import { notify } from './Dialogs';
import { NestedScroll } from './NestedScroll';
import { QuestionCard } from './QuestionCard';
import { shortTime, useMinute } from './ScheduleActions';

/** The always-on agent (lib/agent) in the chat and the sidebar: what it's up to, and what waits for the user. */

export const useTheAgent = () => useAgent((s) => s.agents[AGENT_ID]);

/** Has the agent do something, and says so when it can't. Resolves to whether it did. */
export const agentDo = (action: AgentAction): Promise<boolean> =>
  agentAct(action).then(
    () => true,
    (e) => {
      notify('That didn’t work', e instanceof Error ? e.message : String(e));
      return false;
    }
  );

/** What it's doing, in one line. */
export function agentStatus(a: Agent, now: number) {
  if (a.config.paused) return 'Paused';
  if (a.state.runs.some((r) => r.status === 'running')) return 'Working in the background';
  if (a.state.problem) return a.state.problem;
  const next = nextWake(a, now);
  return next === null ? 'Waiting for you' : `Next look ${shortTime(next, now).replace(/^Today/, 'at').replace(/^Tomorrow/, 'tomorrow')}`;
}

/** Something a background run saved for the user: an action to allow, or a question. */
export function AgentAskCard({ ask }: { ask: AgentAsk }) {
  const part = useMemo((): ToolPart => {
    const base = { type: 'tool' as const, id: ask.id, name: ask.tool, input: ask.input, status: 'running' as const };
    if (ask.kind === 'question') return base;
    return { ...base, approval: { reason: ask.reason ?? '', key: ask.tool, what: askText(ask.title, ask.input), once: true } };
  }, [ask]);
  if (ask.kind === 'question') {
    return (
      <QuestionCard
        part={part}
        chat={ask.chatId}
        onAnswer={(answers) => agentDo(answers ? { type: 'answer', id: ask.id, answers } : { type: 'deny', id: ask.id })}
      />
    );
  }
  return <ApprovalCard part={part} onAnswer={(allow) => agentDo({ type: allow ? 'allow' : 'deny', id: ask.id })} />;
}

/** Under the header of the agent's chat: what it's up to, and the first thing that waits for the user. */
export function AgentBar({ chatId }: { chatId: string | null }) {
  const agent = useTheAgent();
  const isThread = useChats((s) => (chatId ? s.conversations[chatId]?.agent?.role === 'thread' : false));
  if (!agent || !isThread) return null;
  return <Bar agent={agent} />;
}

function Bar({ agent }: { agent: Agent }) {
  const { colors } = useTheme();
  const now = useMinute();
  const asks = pendingAsks(agent.state);
  const [shut, setShut] = useState(false);
  const first = asks[0];
  const { paused } = agent.config;
  const working = agent.state.runs.some((r) => r.status === 'running');
  const problem = !paused && !working && !!agent.state.problem;
  return (
    <View style={styles.bar}>
      <View style={styles.line}>
        <Pressable
          onPress={() => router.push('/agent')}
          accessibilityRole="button"
          accessibilityLabel={`${agent.config.name}: ${agentStatus(agent, now)}. Show activity`}
          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
            styles.pill,
            styles.status,
            { borderColor: colors.border, backgroundColor: pressed || hovered ? colors.surfaceHover : colors.background },
          ]}
        >
          {paused ? (
            <Feather name="pause" size={12} color={colors.textSecondary} />
          ) : (
            <View style={[styles.statusDot, { backgroundColor: problem ? colors.danger : working ? colors.accent : colors.textTertiary }]} />
          )}
          <Text numberOfLines={1} style={[styles.pillText, { color: problem ? colors.danger : colors.textSecondary }]}>
            {agentStatus(agent, now)}
          </Text>
          <Feather name="chevron-right" size={14} color={colors.textTertiary} />
        </Pressable>
        {asks.length > 0 && (
          <Pressable
            onPress={() => setShut(!shut)}
            accessibilityRole="button"
            accessibilityState={{ expanded: !shut }}
            style={[styles.pill, { backgroundColor: colors.accent }]}
          >
            <Text style={[styles.pillText, { color: colors.accentFg, fontWeight: '600' }]}>{`${asks.length} need${asks.length === 1 ? 's' : ''} you`}</Text>
            <Feather name={shut ? 'chevron-down' : 'chevron-up'} size={14} color={colors.accentFg} />
          </Pressable>
        )}
      </View>
      {first && !shut && (
        <NestedScroll style={[styles.asks, { backgroundColor: colors.background }]}>
          <AgentAskCard key={first.id} ask={first} />
        </NestedScroll>
      )}
    </View>
  );
}

/** In place of the message box in a background run's chat, which nobody talks in. */
export function AgentRunFooter({ thread, onHeight }: { thread?: string; onHeight: (height: number) => void }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const name = useTheAgent()?.config.name;
  const there = useChats((s) => !!thread && !!s.conversations[thread]);
  return (
    <View
      onLayout={(e: LayoutChangeEvent) => onHeight(Math.round(e.nativeEvent.layout.height))}
      style={[styles.runFooter, { backgroundColor: colors.background, borderTopColor: colors.border, paddingBottom: Math.max(insets.bottom, 14) }]}
    >
      <Text style={[styles.runText, { color: colors.textSecondary }]}>A background run. To say something, use the agent’s own chat.</Text>
      {there && (
        <Pressable onPress={() => useUI.getState().openMain(thread!)} accessibilityRole="button" hitSlop={8}>
          <Text style={[styles.runLink, { color: colors.link }]}>{`Open ${name ?? 'the chat'}`}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** In the sidebar: how much waits for the user, or a dot for something it said. */
export function AgentBadge() {
  const { colors } = useTheme();
  const count = useAgent((s) => (s.agents[AGENT_ID] ? pendingAsks(s.agents[AGENT_ID].state).length : 0));
  const threadId = useAgent((s) => s.agents[AGENT_ID]?.state.threadId);
  const unread = useChats((s) => !!threadId && !!s.conversations[threadId]?.unread);
  if (count) {
    return (
      <View accessibilityLabel={`${count} need${count === 1 ? 's' : ''} your attention`} style={[styles.badge, { backgroundColor: colors.accent }]}>
        <Text style={[styles.badgeText, { color: colors.accentFg }]}>{count}</Text>
      </View>
    );
  }
  return unread ? <View accessibilityLabel="New message" style={[styles.dot, { backgroundColor: colors.accent }]} /> : null;
}

const styles = StyleSheet.create({
  bar: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 2, gap: 6 },
  line: { flexDirection: 'row', justifyContent: 'center', gap: 8 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 999, paddingHorizontal: 12, minHeight: 30, flexShrink: 1 },
  status: { borderWidth: StyleSheet.hairlineWidth },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  pillText: { fontSize: 13, flexShrink: 1 },
  asks: { maxHeight: 340, borderRadius: 16 },
  runFooter: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center', gap: 6, paddingTop: 14, paddingHorizontal: 20, borderTopWidth: StyleSheet.hairlineWidth },
  runText: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  runLink: { fontSize: 15, fontWeight: '600' },
  badge: { minWidth: 20, height: 20, borderRadius: 10, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', marginLeft: 'auto' },
  badgeText: { fontSize: 12, fontWeight: '600' },
  dot: { width: 8, height: 8, borderRadius: 4, marginLeft: 'auto' },
});
