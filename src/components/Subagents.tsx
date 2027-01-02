import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { buildAgentGroups, createAgentCache, type AgentGroup } from '@/lib/agentGroups';
import { friendlyModelName } from '@/lib/modelNames';
import { splitNotes } from '@/lib/notes';
import type { AgentRun, ContentPart, ToolPart } from '@/lib/providers';
import { agentTree, answerAgentNow, shownStatus, stopAgent, type AgentNode } from '@/lib/subagents';
import { useTheme } from '@/lib/theme';
import { describeCall } from '@/lib/tools';
import type { StepAgent } from '@/lib/workflows/types';
import { useChatReady } from '@/lib/useChatReady';
import { isWorking, useChats, type Message } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { useWorkbench } from '@/store/workbench';
import { Markdown } from './Markdown';
import { NestedScroll } from './NestedScroll';
import { PageStack } from './PageStack';
import { QuestionCard } from './QuestionCard';
import { ToolCall } from './ToolCall';

/**
 * Subagents on screen (see lib/subagents): the row a spawn_agent call shows as in a reply, and the
 * view of every subagent a chat started with what each did, which the desktop's workbench shows as
 * its Subagents tab and phones as a page of their own.
 */

type AgentPart = ToolPart & { agent: AgentRun };

export const STATUS_LABEL: Record<AgentRun['status'], string> = {
  queued: 'waiting for a slot',
  running: 'working',
  done: 'done',
  error: 'failed',
  stopped: 'stopped',
};

export function duration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Milliseconds since `since`, ticking every second while `live`. */
export function useElapsed(since: number, live: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return Math.max(0, now - since);
}

function useModelName(model: string) {
  const friendly = useSettings((s) => s.friendlyModelNames);
  return (friendly && friendlyModelName(model)) || model;
}

/** The tool calls a run has made so far. */
export const callsOf = (run: AgentRun) => run.content.filter((p) => p.type === 'tool' && p.status !== 'writing').length;

/** What the agent is doing right now, in a few words. */
export function currentStep(run: AgentRun): string {
  const last = run.content[run.content.length - 1];
  if (!last) return 'Starting…';
  if (last.type === 'thought') return 'Thinking…';
  if (last.type === 'text') return 'Writing…';
  if (last.type === 'tool') {
    if (last.status === 'running' && last.name === 'ask_user') return 'Waiting for your answer';
    return last.status === 'running' || last.status === 'writing' ? `${describeCall(last.name, last.input)}…` : 'Thinking…';
  }
  return 'Working…';
}

/** Whether the chat's reply is working, so subagents can be: one marked working in a finished chat was cut off. */
function useChatWorking(conversationId: string | null | undefined): boolean | undefined {
  return useChats((s) => {
    const c = conversationId ? s.conversations[conversationId] : undefined;
    return c ? isWorking(c) : undefined;
  });
}
const ChatWorking = createContext<boolean | undefined>(undefined);
const useShown = (part: AgentPart) => shownStatus(part, useContext(ChatWorking));

// A transcript can also be shown outside its chat. Only target the matching workbench.
export function openAgents(conversationId: string, agent?: string) {
  const wb = useWorkbench.getState();
  if (wb.key === `chat:${conversationId}`) {
    wb.openTab({ kind: 'agents', agent });
    return;
  }
  router.push({ pathname: '/chats/agents', params: { chat: conversationId, agent } });
}

function StatusMark({ part, size }: { part: AgentPart; size?: number }) {
  return <StatusIcon status={useShown(part)} size={size} />;
}

export function StatusIcon({ status, size = 14 }: { status: AgentRun['status']; size?: number }) {
  const { colors } = useTheme();
  if (status === 'running' || status === 'queued') return <ActivityIndicator size="small" color={colors.textTertiary} style={styles.spinner} />;
  const icon = status === 'done' ? 'check-circle' : status === 'error' ? 'alert-circle' : 'slash';
  return <Feather name={icon} size={size} color={status === 'done' ? colors.success : status === 'error' ? colors.danger : colors.textTertiary} />;
}

/** "Sonnet 4.5 · 12 calls · 1m 3s" */
function useMeta(part: AgentPart) {
  const run = part.agent;
  const status = useShown(part);
  const live = status === 'running';
  const elapsed = useElapsed(run.startedAt, live);
  const model = useModelName(run.model);
  const calls = callsOf(run);
  const time = live ? duration(elapsed) : run.finishedAt ? duration(run.finishedAt - run.startedAt) : '';
  return [model, calls ? `${calls} call${calls === 1 ? '' : 's'}` : '', status === 'queued' ? STATUS_LABEL.queued : time].filter(Boolean).join(' · ');
}

/**
 * A spawn_agent call in a reply: what the subagent is for, its model, how it's going, and a way to
 * watch it. `agentKey` is how it's found again (see agentKey in lib/subagents); without one (a side
 * chat's) it can't be opened.
 */
function SubagentCallInner({ part, conversationId, agentKey }: { part: ToolPart; conversationId?: string; agentKey?: string }) {
  const chatWorking = useChatWorking(conversationId);
  const above = useContext(ChatWorking);
  return (
    <ChatWorking.Provider value={chatWorking ?? above}>
      <SubagentCallRow part={part} conversationId={conversationId} agentKey={agentKey} working={chatWorking ?? above} />
    </ChatWorking.Provider>
  );
}

function SubagentCallRow({ part, conversationId, agentKey, working }: { part: ToolPart; conversationId?: string; agentKey?: string; working?: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const description = typeof part.input.description === 'string' && part.input.description ? part.input.description : 'Subagent';
  const prompt = typeof part.input.prompt === 'string' ? part.input.prompt : '';
  const agent = part.agent ? (part as AgentPart) : null;
  const status = agent ? shownStatus(agent, working) : part.status === 'writing' ? 'queued' : part.status === 'error' ? 'error' : 'done';
  // What it reported; a background one's call output only says it started.
  const report = agent?.agent.report ?? (agent?.agent.background ? undefined : part.output);
  const failed = status === 'error';
  const running = status === 'running' || status === 'queued';
  const canOpen = !!agent && !!conversationId && !!agentKey;

  return (
    <View style={styles.call}>
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`Subagent ${description}, ${STATUS_LABEL[status]}`}
        style={({ pressed }) => [styles.callRow, pressed && { opacity: 0.6 }]}
      >
        <Feather name="git-branch" size={14} color={failed ? colors.danger : colors.textSecondary} />
        <Text numberOfLines={1} style={[styles.callLabel, { color: failed ? colors.danger : colors.textSecondary }]}>
          {description}
        </Text>
        {agent && <AgentMeta part={agent} />}
        {agent ? <StatusMark part={agent} size={13} /> : part.status === 'writing' && <ActivityIndicator size="small" color={colors.textTertiary} style={styles.spinner} />}
        <Feather name="chevron-down" size={14} color={colors.textTertiary} style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }} />
      </Pressable>
      {running && agent && !open && (
        <Text numberOfLines={1} style={[styles.step, { color: colors.textTertiary }]}>
          {currentStep(agent.agent)}
        </Text>
      )}
      {open && (
        <View style={[styles.details, { borderLeftColor: colors.border }]}>
          {!!prompt && (
            <NestedScroll style={[styles.brief, { backgroundColor: colors.codeBg }]} contentContainerStyle={styles.briefContent}>
              <Text selectable style={[styles.briefText, { color: colors.textSecondary }]}>
                {prompt}
              </Text>
            </NestedScroll>
          )}
          {report != null && (
            <NestedScroll style={[styles.brief, { backgroundColor: colors.codeBg }]} contentContainerStyle={styles.briefContent}>
              <Text selectable style={[styles.briefText, { color: failed ? colors.danger : colors.text }]}>
                {report}
              </Text>
            </NestedScroll>
          )}
          {canOpen && (
            <Pressable
              onPress={() => openAgents(conversationId!, agentKey!)}
              accessibilityRole="button"
              style={({ pressed }) => [styles.openButton, { borderColor: colors.border }, pressed && { backgroundColor: colors.surfaceHover }]}
            >
              <Feather name="maximize-2" size={13} color={colors.textSecondary} />
              <Text style={[styles.openText, { color: colors.text }]}>{running ? 'Watch it work' : 'See what it did'}</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

export const SubagentCall = memo(SubagentCallInner);

function AgentMeta({ part }: { part: AgentPart }) {
  const { colors } = useTheme();
  const meta = useMeta(part);
  return (
    <Text numberOfLines={1} style={[styles.meta, { color: colors.textTertiary }]}>
      {meta}
    </Text>
  );
}

// ---- A chat's subagents ------------------------------------------------------------------------

type Group = AgentGroup<AgentNode>;

/**
 * Every subagent the chat's replies started, by reply, newest reply first.
 *
 * Built in the selector, where only messages not seen before are walked and the same list comes
 * back while a token changes nothing about the agents. Each streamed token replaces the chat's
 * messages array, so rebuilding every reply's tree for it (the obvious way) costs every part of
 * every reply, several times a second.
 */
export function useChatAgents(conversationId: string | null): Group[] {
  const [cache] = useState(createAgentCache<AgentNode>);
  return useChats((s) =>
    buildAgentGroups(conversationId ? (s.conversations[conversationId]?.messages ?? EMPTY) : EMPTY, (m) => agentTree(m.content, m.id), cache)
  );
}
const EMPTY: Message[] = [];

function findNode(groups: Pick<Group, 'nodes'>[], key: string | undefined): AgentNode | null {
  if (!key) return null;
  const walk = (nodes: AgentNode[]): AgentNode | null => {
    for (const n of nodes) {
      if (n.key === key) return n;
      const hit = walk(n.children);
      if (hit) return hit;
    }
    return null;
  };
  for (const g of groups) {
    const hit = walk(g.nodes);
    if (hit) return hit;
  }
  return null;
}

const countNodes = (nodes: AgentNode[]): number => nodes.reduce((n, a) => n + 1 + countNodes(a.children), 0);
const runningIn = (nodes: AgentNode[], working?: boolean): number =>
  nodes.reduce((n, a) => n + (['running', 'queued'].includes(shownStatus(a.part, working)) ? 1 : 0) + runningIn(a.children, working), 0);

/**
 * A chat's subagents: the list, then one agent's work in full. `selected` is the agent shown (its
 * key), and `onSelect` changes it (undefined goes back to the list).
 */
export function SubagentsView({
  conversationId,
  selected,
  onSelect,
}: {
  conversationId: string | null;
  selected?: string;
  onSelect: (key: string | undefined) => void;
}) {
  const { colors } = useTheme();
  // Beside a chat being opened, it waits as the chat does, rather than have it read first.
  const opened = useChatReady(conversationId);
  const groups = useChatAgents(opened ? conversationId : null);
  const node = findNode(groups, selected);
  const [onlyRunning, setOnlyRunning] = useState(false);
  const working = useChatWorking(conversationId);

  if (!conversationId) return <Empty title="Subagents" detail="Open a chat to follow its subagents and review their results." />;
  if (!opened) return null;
  // How far down the tree of agents the page is, so going back up comes in from the other side.
  const paged = (id: string, depth: number, page: ReactNode) => (
    <PageStack id={id} depth={depth}>
      <ChatWorking.Provider value={working}>{page}</ChatWorking.Provider>
    </PageStack>
  );
  if (node) return paged(node.key, 1 + depthOf(groups.flatMap((g) => g.nodes), node.key), <AgentDetail conversationId={conversationId} node={node} onSelect={onSelect} />);
  if (!groups.length) {
    return <Empty title="No subagents yet" detail="When this chat delegates a task, you can follow its steps and read the result here." />;
  }

  const all = groups.reduce((n, g) => n + countNodes(g.nodes), 0);
  const live = groups.reduce((n, g) => n + runningIn(g.nodes, working), 0);
  const shown = onlyRunning ? groups.map((g) => ({ ...g, nodes: filterRunning(g.nodes, working) })).filter((g) => g.nodes.length) : groups;

  return paged('', 0,
    <ScrollView style={styles.flex} contentContainerStyle={styles.list}>
      <View style={[styles.listHeader, { backgroundColor: colors.surface }]}>
        {[false, true].map((running) => {
          const selected = running === onlyRunning;
          return (
            <Pressable key={String(running)} onPress={() => setOnlyRunning(running)}
              accessibilityRole="tab" accessibilityState={{ selected }}
              style={({ pressed }) => [styles.filter, selected && { backgroundColor: colors.segmentThumb }, pressed && { opacity: 0.7 }]}>
              <Text style={[styles.filterText, { color: selected ? colors.text : colors.textSecondary }]}>
                {running ? 'Running' : 'All'}
              </Text>
              <Text style={[styles.countText, { color: running && live ? colors.accentText : colors.textSecondary }]}>{running ? live : all}</Text>
            </Pressable>
          );
        })}
      </View>
      {shown.map((g) => (
        <View key={g.messageId} style={styles.group}>
          <Text style={[styles.groupTitle, { color: colors.textTertiary }]}>Reply {g.index}</Text>
          <View style={[styles.card, { backgroundColor: colors.surface }]}>
            {g.nodes.map((n) => (
              <AgentRow key={n.key} node={n} level={0} onSelect={onSelect} />
            ))}
          </View>
        </View>
      ))}
      {onlyRunning && !shown.length && <Text style={[styles.summary, { color: colors.textTertiary }]}>No subagents running. Select All to review past tasks.</Text>}
    </ScrollView>
  );
}

/** How many agents are above this one, or -1 when it isn't among them. */
function depthOf(nodes: AgentNode[], key: string): number {
  for (const n of nodes) {
    if (n.key === key) return 0;
    const below = depthOf(n.children, key);
    if (below >= 0) return below + 1;
  }
  return -1;
}

function filterRunning(nodes: AgentNode[], working?: boolean): AgentNode[] {
  return nodes.flatMap((n) => {
    const children = filterRunning(n.children, working);
    const live = ['running', 'queued'].includes(shownStatus(n.part, working));
    return live || children.length ? [{ ...n, children }] : [];
  });
}

function AgentRow({ node, level, onSelect }: { node: AgentNode; level: number; onSelect: (key: string) => void }) {
  const { colors } = useTheme();
  const meta = useMeta(node.part);
  const status = useShown(node.part);
  return (
    <>
      <Pressable
        onPress={() => onSelect(node.key)}
        accessibilityRole="button"
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.agentRow, { paddingLeft: 12 + Math.min(level, 5) * 14 }, (pressed || hovered) && { backgroundColor: colors.surfaceHover }]}
      >
        {level > 0 && <Feather name="corner-down-right" size={13} color={colors.textTertiary} />}
        <StatusMark part={node.part} />
        <View style={styles.flex}>
          <Text numberOfLines={2} style={[styles.agentTitle, { color: colors.text }]}>
            {node.part.agent.description}
          </Text>
          <Text numberOfLines={1} style={[styles.agentMeta, { color: status === 'error' ? colors.danger : colors.textTertiary }]}>
            {status === 'running' ? `Running · ${currentStep(node.part.agent)} · ${meta}` : `${STATUS_LABEL[status]} · ${meta}`}
          </Text>
        </View>
        <Feather name="chevron-right" size={16} color={colors.textTertiary} />
      </Pressable>
      {node.children.map((c) => (
        <AgentRow key={c.key} node={c} level={level + 1} onSelect={onSelect} />
      ))}
    </>
  );
}

/**
 * A workflow step's agent (see useFlowAgents), shown as a chat's subagent is: its thoughts, tool
 * calls and text as they come, the question it waits on, and any subagents it started.
 */
export function StepAgentView({ conversationId, agent, onBack }: { conversationId: string; agent: StepAgent; onBack: () => void }) {
  const [selected, setSelected] = useState(agent.key);
  const root = useMemo((): AgentNode => {
    const { key, prompt, run } = agent;
    return {
      key,
      part: { type: 'tool', id: key, name: 'spawn_agent', input: { description: run.description, prompt }, status: 'running', agent: run },
      children: agentTree(run.content, key),
    };
  }, [agent]);
  const node = findNode([{ nodes: [root] }], selected) ?? root;
  return <AgentDetail key={node.key} conversationId={conversationId} node={node} onSelect={(key) => (key ? setSelected(key) : onBack())} />;
}

function AgentDetail({ conversationId, node, onSelect }: { conversationId: string; node: AgentNode; onSelect: (key: string | undefined) => void }) {
  const { colors } = useTheme();
  const run = node.part.agent;
  const status = useShown(node.part);
  const live = status === 'running' || status === 'queued';
  const report = run.report ?? (run.background ? undefined : node.part.output);
  const meta = useMeta(node.part);
  const prompt = typeof node.part.input.prompt === 'string' ? node.part.input.prompt : '';
  const [briefOpen, setBriefOpen] = useState(false);
  // Keeps up with the newest while it works, unless scrolled up to read.
  const scroll = useRef<ScrollViewInstance>(null);
  const atEnd = useRef(true);
  // The agent above, to step back up to, when this one was started by another subagent.
  const up = node.key.split('/').length > 2 ? node.key.split('/').slice(0, -1).join('/') : undefined;

  return (
    <View style={styles.flex}>
      <View style={[styles.detailHeader, { borderBottomColor: colors.border }]}>
        <Pressable onPress={() => onSelect(up)} hitSlop={8} accessibilityRole="button" accessibilityLabel={up ? 'Back to the agent above' : 'Back'}>
          <Feather name="chevron-left" size={18} color={colors.textSecondary} />
        </Pressable>
        <StatusMark part={node.part} />
        <View style={styles.flex}>
          <Text numberOfLines={2} style={[styles.agentTitle, { color: colors.text }]}>
            {run.description}
          </Text>
          <Text numberOfLines={1} style={[styles.agentMeta, { color: colors.textTertiary }]}>
            {STATUS_LABEL[status]} · {meta}
            {run.depth > 1 ? ` · level ${run.depth}` : ''}
          </Text>
        </View>
        {live && (
          <>
            <SmallButton icon="fast-forward" label="Report now" disabled={!!run.answerNow} onPress={() => answerAgentNow(conversationId, node.key)} />
            <SmallButton icon="square" label="Stop" danger onPress={() => stopAgent(conversationId, node.key)} />
          </>
        )}
      </View>
      <ScrollView
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={styles.transcript}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={100}
        onScroll={({ nativeEvent: e }) => {
          atEnd.current = e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 60;
        }}
        onContentSizeChange={() => {
          if (live && atEnd.current) scroll.current?.scrollToEnd({ animated: false });
        }}
      >
        <Pressable onPress={() => setBriefOpen(!briefOpen)} style={styles.briefToggle} accessibilityRole="button">
          <Feather name="file-text" size={13} color={colors.textTertiary} />
          <Text style={[styles.sectionLabel, { color: colors.textTertiary }]}>Brief</Text>
          <Feather name={briefOpen ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textTertiary} />
        </Pressable>
        <Text selectable numberOfLines={briefOpen ? undefined : 3} style={[styles.briefText, { color: colors.textSecondary }]}>
          {prompt}
        </Text>
        <View style={[styles.rule, { backgroundColor: colors.border }]} />
        {run.content.length === 0 && (
          <Text style={[styles.summary, { color: colors.textTertiary }]}>{status === 'queued' ? 'Waiting for a free slot…' : live ? 'Starting…' : 'It did nothing.'}</Text>
        )}
        <AgentTranscript conversationId={conversationId} content={run.content} messages={run.messages} base={node.key} live={live} onOpen={onSelect} />
        {!live && report != null && (status === 'error' || status === 'stopped') && (
          <Text selectable style={[styles.briefText, { color: colors.danger }]}>
            {report}
          </Text>
        )}
        {!live && report == null && status === 'stopped' && (
          <Text style={[styles.briefText, { color: colors.textTertiary }]}>It stopped before it finished.</Text>
        )}
        {run.error && status === 'error' && report == null && <Text style={[styles.briefText, { color: colors.danger }]}>{run.error}</Text>}
      </ScrollView>
    </View>
  );
}

/** What an agent did, in order: its thoughts folded, its text, and its tool calls (its own subagents openable). */
function AgentTranscript({
  conversationId,
  content,
  messages = NO_MESSAGES,
  base,
  live,
  onOpen,
}: {
  conversationId: string;
  content: ContentPart[];
  messages?: NonNullable<AgentRun['messages']>;
  base: string;
  live: boolean;
  onOpen: (key: string) => void;
}) {
  const { colors } = useTheme();
  // Messages from the parent or children, where they came in.
  const sentAt = (i: number) =>
    messages
      .filter((m) => m.at === i)
      .map((m, k) => (
        <View key={`m${i}-${k}`} style={[styles.sent, { backgroundColor: colors.surface }]}>
          <View style={styles.sentHead}>
            <Feather name="message-circle" size={12} color={colors.textTertiary} />
            <Text style={[styles.sectionLabel, { color: colors.textTertiary }]}>{m.fromChild ? `From ${m.fromChild}` : 'Message from the agent above'}</Text>
          </View>
          <Text selectable style={[styles.briefText, { color: colors.text }]}>
            {m.text}
          </Text>
        </View>
      ));
  return (
    <View style={styles.parts}>
      {sentAt(0)}
      {content.map((p, i) => {
        const last = i === content.length - 1;
        const after = sentAt(i + 1);
        const shown = partView(p, i, last);
        return after.length ? (
          <Fragment key={`p${i}`}>
            {shown}
            {after}
          </Fragment>
        ) : (
          shown
        );
      })}
    </View>
  );

  function partView(p: ContentPart, i: number, last: boolean) {
        if (p.type === 'thought') return <Thought key={i} text={p.text} ms={p.ms} live={live && last && p.ms == null} />;
        if (p.type === 'text') {
          return splitNotes(p.text).map((piece, k) =>
            piece.note ? (
              <View key={`${i}-${k}`} style={[styles.note, { borderLeftColor: colors.border }]}>
                <Markdown value={piece.text} live={live && last} />
              </View>
            ) : (
              <Markdown key={`${i}-${k}`} value={piece.text} live={live && last} />
            )
          );
        }
        if (p.type !== 'tool') return null;
        if (p.name === 'spawn_agent' && p.agent) {
          const key = `${base}/${p.id}`;
          return (
            <View key={p.id}>
              <SubagentCall part={p} />
              <Pressable onPress={() => onOpen(key)} style={styles.inlineOpen} accessibilityRole="button">
                <Text style={[styles.inlineOpenText, { color: colors.link }]}>Open this subagent</Text>
              </Pressable>
            </View>
          );
        }
        if (p.name === 'ask_user' && p.status === 'running' && live) return <QuestionCard key={p.id} part={p} chat={conversationId} />;
        return <ToolCall key={p.id} part={p} />;
  }
}
const NO_MESSAGES: NonNullable<AgentRun['messages']> = [];

function Thought({ text, ms, live }: { text: string; ms?: number; live: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable onPress={() => setOpen(!open)} style={styles.thoughtRow} accessibilityRole="button">
        <Feather name="cpu" size={13} color={colors.textTertiary} />
        <Text style={[styles.meta, { color: colors.textTertiary }]}>{live ? 'Thinking…' : ms ? `Thought for ${duration(ms)}` : 'Thought'}</Text>
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textTertiary} />
      </Pressable>
      {open && (
        <NestedScroll style={styles.thought} follow={live}>
          <Text selectable style={[styles.thoughtText, { color: colors.textSecondary, borderLeftColor: colors.border }]}>
            {text}
          </Text>
        </NestedScroll>
      )}
    </View>
  );
}

/** Under a reply that has ended its turn to let its subagents work: how many are at it, and a way to watch. */
export function AgentsWaiting({ conversationId }: { conversationId: string }) {
  const { colors } = useTheme();
  const groups = useChatAgents(conversationId);
  const count = groups.reduce((n, g) => n + runningIn(g.nodes, true), 0);
  return (
    <Pressable
      onPress={() => openAgents(conversationId)}
      accessibilityRole="button"
      accessibilityLabel={`Waiting for ${count} subagents, show them`}
      style={({ pressed }) => [styles.waiting, pressed && { opacity: 0.6 }]}
    >
      <Feather name="git-branch" size={14} color={colors.textTertiary} />
      <Text style={[styles.meta, { color: colors.textTertiary }]}>
        {count ? `Waiting for ${count} subagent${count === 1 ? '' : 's'} to report` : 'Waiting for subagents to report'}
      </Text>
      <ActivityIndicator size="small" color={colors.textTertiary} style={styles.spinner} />
    </Pressable>
  );
}

/** The message the app sent the model with subagents' reports: one quiet line, the reports folded under it. */
/** `jobs`: news of background jobs rather than of subagents, folded the same way. */
export function AgentReports({ text, jobs }: { text: string; jobs?: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const titles = [...text.matchAll(/^## (agent-\w+: .+)$/gm)].map((m) => m[1]);
  const kind = text.startsWith('[Subagent message') ? 'Message' : 'Report';
  const jobNews = jobs ? [...text.matchAll(/^## j\w+ \w+ ".*": (running|done|error)/gm)].map((m) => m[1]) : [];
  const jobWord = jobNews.length > 1 ? `${jobNews.length} background jobs` : 'Background job';
  const jobState = jobNews.every((s) => s === 'running') ? 'still running' : jobNews.includes('error') ? 'failed' : 'finished';
  const label = jobs ? `${jobWord}${jobNews.length > 1 && new Set(jobNews).size > 1 ? ': update' : ` ${jobState}`}` : titles.length === 1 ? `${kind} from ${titles[0].replace(/^agent-\w+: /, '')}` : `${kind}s from subagents (${titles.length})`;
  return (
    <View style={styles.reports}>
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${open ? 'hide' : 'show'}`}
        style={({ pressed }) => [styles.reportsRow, pressed && { opacity: 0.6 }]}
      >
        <Feather name="corner-down-left" size={13} color={colors.textTertiary} />
        <Text numberOfLines={1} style={[styles.meta, { color: colors.textTertiary }]}>
          {label}
        </Text>
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textTertiary} />
      </Pressable>
      {open && (
        <NestedScroll style={[styles.reportsBody, { backgroundColor: colors.surface }]} contentContainerStyle={styles.briefContent}>
          <Markdown value={text.replace(/^\[(?:Subagent (?:report|message)s?|Background job update)\. The app sends this, not the user\.\]\s*/, '')} />
        </NestedScroll>
      )}
    </View>
  );
}

function SmallButton({ icon, label, onPress, danger, disabled }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void; danger?: boolean; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.small, { borderColor: colors.border, opacity: disabled ? 0.4 : 1 }, pressed && { backgroundColor: colors.surfaceHover }]}
    >
      <Feather name={icon} size={12} color={danger ? colors.danger : colors.textSecondary} />
      <Text style={[styles.smallText, { color: danger ? colors.danger : colors.text }]}>{label}</Text>
    </Pressable>
  );
}

function Empty({ title, detail }: { title: string; detail: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.surface }]}>
        <Feather name="git-branch" size={18} color={colors.textSecondary} />
      </View>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>{title}</Text>
      <Text style={[styles.emptyDetail, { color: colors.textTertiary }]}>{detail}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0, minHeight: 0 },
  call: { marginVertical: 2 },
  callRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, alignSelf: 'flex-start', maxWidth: '100%' },
  callLabel: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  meta: { fontSize: 12, flexShrink: 1 },
  step: { fontSize: 12.5, marginLeft: 22, marginTop: -4, marginBottom: 2 },
  spinner: { transform: [{ scale: 0.7 }], marginVertical: -4 },
  details: { borderLeftWidth: 3, paddingLeft: 12, marginLeft: 5, marginBottom: 6, gap: 6 },
  brief: { maxHeight: 200, borderRadius: 8 },
  briefContent: { padding: 10 },
  briefText: { fontSize: 13.5, lineHeight: 19 },
  openButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    minHeight: 36,
  },
  openText: { fontSize: 13.5, fontWeight: '500' },
  list: { padding: 12, paddingBottom: 32, gap: 4 },
  listHeader: { flexDirection: 'row', borderRadius: 12, padding: 4, marginBottom: 12 },
  summary: { fontSize: 13, textAlign: 'center', marginTop: 16 },
  filter: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 9, minHeight: 38 },
  filterText: { fontSize: 14, fontWeight: '500' },
  countText: { fontSize: 13, fontVariant: ['tabular-nums'] },
  group: { marginBottom: 14 },
  groupTitle: { fontSize: 13, fontWeight: '500', marginBottom: 6, marginLeft: 4 },
  card: { borderRadius: 12, overflow: 'hidden' },
  agentRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: 10, paddingVertical: 12, minHeight: 60 },
  agentTitle: { fontSize: 14.5, fontWeight: '500' },
  agentMeta: { fontSize: 12.5, marginTop: 4, fontVariant: ['tabular-nums'] },
  detailHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  transcript: { padding: 14, paddingBottom: 40 },
  briefToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  sectionLabel: { fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 12 },
  parts: { gap: 2 },
  note: { borderLeftWidth: 2, paddingLeft: 10, opacity: 0.75 },
  inlineOpen: { marginLeft: 22, marginBottom: 4, alignSelf: 'flex-start', paddingVertical: 4 },
  inlineOpenText: { fontSize: 12.5 },
  thoughtRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 5, alignSelf: 'flex-start' },
  thought: { maxHeight: 240 },
  thoughtText: { fontSize: 13, lineHeight: 19, borderLeftWidth: 2, paddingLeft: 10 },
  small: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, paddingHorizontal: 8, minHeight: 30 },
  smallText: { fontSize: 12.5 },
  sent: { borderRadius: 10, padding: 10, gap: 4, marginVertical: 4 },
  sentHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, alignSelf: 'flex-start' },
  reports: { marginVertical: 4, gap: 6 },
  reportsRow: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center', maxWidth: '100%', paddingVertical: 4 },
  reportsBody: { maxHeight: 360, borderRadius: 12 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 6 },
  emptyIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  emptyTitle: { fontSize: 14.5, fontWeight: '600' },
  emptyDetail: { fontSize: 13, textAlign: 'center', maxWidth: 260, lineHeight: 18 },
});
