import { WorkflowLink } from './WorkflowLink';
import { AnswerBubble } from './AnswerBubble';
import { ApprovalCard } from './ApprovalCard';
import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from '@/lib/haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { Fragment, memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { attachmentUri } from '@/lib/attachments';
import { useUploads } from '@/lib/uploads';
import { approvalsIn, pendingApprovals, type PendingApproval } from '@/lib/chatIndex';
import { answerNow } from '@/lib/chat';
import type { ContentPart, FilePart, ImagePart, ToolPart } from '@/lib/providers';
import { mentionSpans, sentLabels } from '@/lib/mentions';
import { onlyNote, splitNotes, withoutNotes } from '@/lib/notes';
import { splitQuotes } from '@/lib/quotes';
import { sourcesOf } from '@/lib/sources';
import { segmentsOf, streamedSegments, streamedSites, streamedTagged, type Segment } from '@/lib/streamParts';
import { formatStats } from '@/lib/stats';
import { formatMessageTime } from '@/lib/messageFooter';
import { lastPhase, phaseAfter, phaseChain, phaseText, phasesOf, type Phase, type Role } from '@/lib/orchestrationView';
import { createLiveMessage } from '@/lib/messageList';
import { useTheme } from '@/lib/theme';
import { useActivityLabel } from '@/lib/local/useActivityLabel';
import { replyDetail } from '@/lib/replyDetail';
import { useDisclosure } from '@/lib/useDisclosure';
import { messageText, useChats, type Message } from '@/store/chats';
import { LOCAL_ENDPOINT_ID } from '@/store/localModels';
import { describeCall, summarizeCalls } from '@/lib/tools/describe';
import { answersOf, type Given } from '@/lib/tools/questions';
import { useSettings } from '@/store/settings';
import { BrandIcon } from './BrandIcon';
import { CompactionMarker, CompressionMarker } from './CompactionMarker';
import { FileIcon } from './FileIcon';
import { useFindMarker } from './FindHighlight';
import { brandOfModel, friendlyModelName } from '@/lib/modelNames';
import { RemoteReply } from './RemoteReply';
import { areasSelect, SelectionArea, useSelectable, useTextSelection } from './SelectionArea';
import { Markdown } from './Markdown';
import { ReplyProvider } from './study/shared';
import { NestedScroll } from './NestedScroll';
import { PlanCard } from './PlanCard';
import { QuestionCard } from './QuestionCard';
import { SiteChips, SourcesButton } from './Sources';
import { useFadeText } from './StreamFade';
import { ThinkingIndicator } from './ThinkingIndicator';
import { AgentReports, AgentsWaiting } from './Subagents';
import { LineIcon, type LineIconName } from './LineIcon';
import { RunningJobs, ToolCall, toolIcon } from './ToolCall';
import { filesOf, TurnFiles } from './TurnFiles';
import { WokeLine } from './WokeLine';

// React Native's types omit RN-web's dataSet prop. Never forward DOM markers to native views.
const messageBlock = Platform.OS === 'web' ? ({ dataSet: { messageBlock: '' } } as object) : {};
const messageFooter = Platform.OS === 'web' ? ({ dataSet: { messageFooter: '' } } as object) : {};

type Props = {
  conversationId: string;
  message: Message;
  /** The newest reply in the chat. */
  isLast: boolean;
  onRegenerate?: (messageId: string) => void;
  /** Starts editing one of the user's messages; absent where messages can't be edited (remote chats). */
  onEdit?: (messageId: string) => void;
  /** Starts a new chat with the conversation up to this reply. */
  onBranch?: (messageId: string) => void;
  /** A reply is running: the chat can't be edited, regenerated or switched to another version. */
  busy?: boolean;
  /** Another screen covers the chat: the reply being written stays as it was last shown. */
  paused?: boolean;
  /**
   * In a side chat (the desktop workbench's), whose messages aren't the chat's: nothing in them acts
   * on the chat `conversationId` names, and "Answer now" goes to `onAnswerNow`.
   */
  side?: boolean;
  onAnswerNow?: () => void;
};

/** "‹ 2/3 ›" on a message that starts a version of the chat, to switch to the others. */
function Versions({ conversationId, forkId, disabled }: { conversationId: string; forkId: string; disabled?: boolean }) {
  const { colors } = useTheme();
  const fork = useChats(
    useShallow((s) => {
      const f = s.conversations[conversationId]?.forks?.[forkId];
      return { count: f?.versions.length ?? 0, current: f?.current ?? 0 };
    })
  );
  if (fork.count < 2) return null;
  const go = (to: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    useChats.getState().switchVersion(conversationId, forkId, to);
  };
  const first = disabled || fork.current === 0;
  const last = disabled || fork.current === fork.count - 1;
  return (
    <View style={styles.versions}>
      <Pressable
        onPress={() => go(fork.current - 1)}
        disabled={first}
        hitSlop={8}
        style={styles.versionStep}
        accessibilityLabel="Previous version"
      >
        <Feather name="chevron-left" size={17} color={first ? colors.textTertiary : colors.textSecondary} />
      </Pressable>
      <Text style={[styles.versionText, { color: disabled ? colors.textTertiary : colors.textSecondary }]}>
        {fork.current + 1}/{fork.count}
      </Text>
      <Pressable
        onPress={() => go(fork.current + 1)}
        disabled={last}
        hitSlop={8}
        style={styles.versionStep}
        accessibilityLabel="Next version"
      >
        <Feather name="chevron-right" size={17} color={last ? colors.textTertiary : colors.textSecondary} />
      </Pressable>
    </View>
  );
}

function Files({ files, align }: { files: FilePart[]; align: 'flex-end' | 'flex-start' }) {
  const { colors } = useTheme();
  if (!files.length) return null;
  return (
    <View style={[styles.images, { justifyContent: align }]}>
      {files.map((f, i) => f.uploading ? <UploadingFile key={f.uploading} id={f.uploading} name={f.name} /> : (
        <View
          key={`${f.file ?? f.name}-${i}`}
          style={[styles.fileChip, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <FileIcon name={f.name} uri={f.file ? attachmentUri(f.file) : undefined} size={28} />
          <Text numberOfLines={1} style={[styles.fileName, { color: colors.text }]}>
            {f.name}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** An attachment the message was sent with before it had finished uploading (see lib/uploads). */
function UploadingFile({ id, name }: { id: string; name: string }) {
  const { colors } = useTheme();
  const uploading = useUploads((s) => !!s[id]);
  return (
    <View
      accessible
      accessibilityLabel={uploading ? `Uploading ${name}` : `${name} was not uploaded`}
      style={[styles.fileChip, { maxWidth: '100%', backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <View style={styles.uploadIcon}>
        {uploading ? (
          <ActivityIndicator size="small" color={colors.textSecondary} />
        ) : (
          <Feather name="alert-circle" size={18} color={colors.textTertiary} />
        )}
      </View>
      <Text numberOfLines={1} style={[styles.fileName, { flexShrink: 0, color: colors.textSecondary }]}>
        {uploading ? 'Uploading…' : 'Not uploaded'}
      </Text>
    </View>
  );
}

function Images({ images, align }: { images: ImagePart[]; align: 'flex-end' | 'flex-start' }) {
  if (!images.length) return null;
  const size = images.length === 1 ? 220 : 120;
  return (
    <View style={[styles.images, { justifyContent: align }]}>
      {images.map((img) => (
        <Image
          key={img.file}
          source={{ uri: attachmentUri(img.file) }}
          style={{
            width: size,
            height: img.width && img.height && images.length === 1 ? Math.min(size * (img.height / img.width), 320) : size,
            borderRadius: 16,
          }}
          contentFit="cover"
        />
      ))}
    </View>
  );
}

// While a reply streams, the text after its last step could be another progress note. Use its
// length to decide when to stop showing the working timer, independent of which text is visible.
const ANSWER_CHARS = 240;

/** Thoughts and tools share the same work disclosure at every detail level. */
function splitWork(segments: Segment[]) {
  const end = segments.findLastIndex((s) => s.kind !== 'text');
  if (end < 0) return null;
  const answer = segments[end + 1];
  // Working notes after the last step aren't the answer yet.
  return answer?.kind === 'text' ? { end, chars: withoutNotes(answer.text).trim().length, at: answer.at } : { end, chars: 0 };
}

function duration(ms: number) {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** Milliseconds since `since`, ticking every second while `live`. */
function useElapsed(since: number, live: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  return Math.max(0, now - since);
}

const TAIL = 300;

/** The end of a stretch of text on one line, so the newest words stay in view as it streams. */
function tail(text: string) {
  // Only the end is shown, so only the end is tidied: what's left of the last 600 characters, once
  // tidied, ends the same as the whole text tidied, and is the answer when it's long enough.
  const end = text.length > TAIL * 2 ? text.slice(-TAIL * 2).replace(/\s+/g, ' ').trim() : null;
  if (end != null && end.length > TAIL) return end.slice(-TAIL);
  return text.replace(/\s+/g, ' ').trim().slice(-TAIL);
}

/**
 * What the model is doing right now, in one line: the running call, the end of its streaming
 * thoughts or note, or "Thinking…" between steps. Tapping it opens the steps.
 */
function CurrentStep({ seg, onPress, agents = 0 }: { seg: Segment | null; onPress: () => void; agents?: number }) {
  const { colors } = useTheme();
  let icon: LineIconName = 'activity';
  let text = 'Thinking…';
  let running = false;
  if (seg?.kind === 'tool') {
    icon = toolIcon(seg.part.name, seg.part.input);
    // Subagents working side by side are counted rather than named one by one.
    text = seg.part.name === 'spawn_agent' && agents > 1 ? `${agents} subagents working` : describeCall(seg.part.name, seg.part.input);
    running = seg.part.status === 'writing' || seg.part.status === 'running';
  } else if (seg) {
    if (seg.kind === 'text') icon = 'edit-3';
    text = tail(seg.text) || text;
  }
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={`${text}, show steps`}
      style={({ pressed }) => [styles.step, pressed && { opacity: 0.6 }]}
    >
      <LineIcon name={icon} size={14} color={colors.textTertiary} />
      <Text
        numberOfLines={1}
        // Streaming text keeps its newest words; a call keeps the start of its description.
        ellipsizeMode={seg && seg.kind !== 'tool' ? 'head' : 'tail'}
        style={[styles.stepText, { color: colors.textTertiary }]}
      >
        {text}
      </Text>
      {running && <ActivityIndicator size="small" color={colors.textTertiary} style={styles.stepSpinner} />}
    </Pressable>
  );
}

/** A stretch of text holding only a working note, as the step it describes: shown while the work is folded. */
function noteStep(seg: Segment | undefined): Segment | null {
  const note = seg?.kind === 'text' ? onlyNote(seg.text) : null;
  return note ? { kind: 'text', text: note } : null;
}

// The two roles of an orchestrated run, told apart at a glance in the work view.
const roleIcon = (role: Role): keyof typeof Feather.glyphMap => (role === 'planner' ? 'compass' : 'zap');

/**
 * Who is doing the work, on which model, and why it changed hands: one line with the work's header,
 * so a reply folded to its current step still says who is at it. Once the reply is over the line
 * shows the whole run — which role did which stretch, on what — only when the work did change hands.
 */
function PhaseLine({ phases, streaming, onPress }: { phases: Phase[]; streaming: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const last = lastPhase(phases);
  const label = !last ? '' : streaming ? phaseText(last) : phases.length > 1 ? phaseChain(phases) : '';
  if (!last || !label) return null;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={`${label}, show steps`}
      accessibilityHint="Shows the steps of the reply"
      style={({ pressed }) => [styles.step, pressed && { opacity: 0.6 }]}
    >
      <Feather
        name={streaming ? roleIcon(last.role) : 'repeat'}
        size={14}
        color={streaming && last.role === 'planner' ? colors.accentText : colors.textTertiary}
      />
      <Text numberOfLines={1} style={[styles.stepText, { color: colors.textTertiary }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The toggle for the tool calls and thoughts shown in the reply. */
function WorkHeader({
  open,
  onToggle,
  working,
  since,
  ms,
  content,
  foldSites,
}: {
  open: boolean;
  onToggle: () => void;
  /** Start the "Searched N websites" chips hidden. */
  foldSites: boolean;
  /** Whether the work is still under way: the reply streams and no answer has come yet. */
  working: boolean;
  /** When the reply started, for the running time. */
  since: number;
  /** How long the work took, once done. */
  ms: number;
  content: ContentPart[];
}) {
  const { colors } = useTheme();
  const elapsed = useElapsed(since, working);
  // Worked out again as the reply streams, but handed on only when the sites change.
  const found = streamedSites(content);
  const siteKey = `${found.searched}:${found.sites.map((s) => s.host).join(' ')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { sites, searched } = useMemo(() => found, [siteKey]);
  const label = working ? `Working for ${duration(elapsed)}` : `Worked for ${duration(ms)}`;
  return (
    <>
      <Pressable
        onPress={onToggle}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${open ? 'hide' : 'show'} steps`}
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.workHeader, pressed && { opacity: 0.6 }]}
      >
        <Text style={[styles.workLabel, { color: colors.textSecondary }]}>{label}</Text>
        <Feather
          name="chevron-down"
          size={14}
          color={colors.textSecondary}
          style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
        />
      </Pressable>
      <SiteChips sites={sites} searched={searched} folded={foldSites} />
    </>
  );
}

/**
 * Steps that came between two stretches of text, under one line that sums them up ("Ran commands,
 * read files"); tapping it shows or hides them. `children` renders the steps, told whether they show.
 */
function StepGroup({
  segs,
  live,
  defaultOpen,
  scope,
  children,
}: {
  segs: Segment[];
  /** Whether the model is still thinking at the end of the group. */
  live: boolean;
  defaultOpen: boolean;
  scope: string;
  children: (open: boolean) => ReactNode;
}) {
  const { colors } = useTheme();
  // A tap lasts for this phase, not past completion or a change in detail.
  const [open, setOpen] = useDisclosure(defaultOpen, scope);
  const tools = segs.flatMap((s) => (s.kind === 'tool' ? [s.part] : []));
  const label = summarizeCalls(tools) || 'Thought';
  const running =
    live || tools.some((p) => p.status === 'writing' || p.status === 'running' || p.background?.status === 'running');
  // A subagent the user stopped isn't a failure, though its tool call ends as one.
  const failed = tools.filter(
    (p) => (p.status === 'error' && p.agent?.status !== 'stopped') || p.background?.status === 'error',
  ).length;
  return (
    <>
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`${label}${failed ? `, ${failed} failed` : ''}, ${open ? 'hide' : 'show'} steps`}
        accessibilityHint="Shows or hides only this group of steps"
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.group, pressed && { opacity: 0.6 }]}
      >
        <LineIcon name={tools[0] ? toolIcon(tools[0].name, tools[0].input) : 'activity'} size={14} color={colors.textSecondary} />
        <Text numberOfLines={1} style={[styles.groupLabel, { color: colors.textSecondary }]}>
          {label}
        </Text>
        {!!failed && <Text style={[styles.groupMeta, { color: colors.danger }]}>{failed} failed</Text>}
        {running && <ActivityIndicator size="small" color={colors.textTertiary} style={styles.stepSpinner} />}
        <Feather
          name="chevron-down"
          size={14}
          color={colors.textTertiary}
          style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
        />
      </Pressable>
      {open ? <View style={styles.groupSteps}>{children(true)}</View> : children(false)}
    </>
  );
}

// Split long reasoning into stable append-only chunks so streaming only re-layouts the tail ~1KB
// instead of forcing Android to rebuild a giant StaticLayout on every token flush.
const THOUGHT_CHUNK_TARGET = 1200;
const THOUGHT_CHUNK_MAX = 2400;

function splitThoughtChunks(text: string): string[] {
  if (text.length <= THOUGHT_CHUNK_MAX) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (text.length - start > THOUGHT_CHUNK_MAX) {
    const minCut = start + THOUGHT_CHUNK_TARGET;
    const maxCut = start + THOUGHT_CHUNK_MAX;
    const nl = text.indexOf('\n', minCut);
    if (nl !== -1 && nl <= maxCut) {
      chunks.push(text.slice(start, nl));
      start = nl + 1;
    } else {
      const sp = text.lastIndexOf(' ', maxCut);
      const cut = sp > minCut ? sp : maxCut;
      chunks.push(text.slice(start, cut));
      start = cut === sp ? sp + 1 : cut;
    }
  }
  if (start < text.length) chunks.push(text.slice(start));
  return chunks;
}

const ThoughtChunk = memo(function ThoughtChunk({
  text,
  color,
  live,
  fadeInitial,
}: {
  text: string;
  color: string;
  live: boolean;
  fadeInitial: boolean;
}) {
  const content = useFadeText(text, live, color, { fadeInitial });
  const selectable = useSelectable();
  return (
    <Text selectable={selectable} style={[styles.thoughtsText, { color }]}>
      {content}
    </Text>
  );
});

/**
 * One stretch of the model's thinking: a "Thought for Ns" pill that shows or hides the text.
 * Folded while it streams, the pill is followed by the newest of it on one line.
 */
const Thoughts = memo(function Thoughts({
  text,
  ms,
  live,
  keepOpen,
}: {
  text: string;
  ms?: number;
  live: boolean;
  keepOpen: boolean;
}) {
  const { colors } = useTheme();
  // Expanded while it streams, or for good when `keepOpen`; a tap pins the choice either way.
  const [openOverride, setOpenOverride] = useState<boolean | null>(null);
  const open = openOverride ?? (live || keepOpen);
  const chunks = useMemo(() => (open ? splitThoughtChunks(text) : []), [open, text]);
  return (
    <>
      <ThinkingIndicator
        thinking={live}
        expanded={open}
        toggleable
        thoughtMs={ms}
        onToggle={() => setOpenOverride(!open)}
      />
      {open && (
        // Capped in height, so while thoughts stream it follows their end until the user drags back to read.
        <NestedScroll style={styles.thoughts} follow={live}>
          <SelectionArea style={[styles.thoughtsInner, { borderLeftColor: colors.border }]}>
            {chunks.map((chunk, i) => (
              <ThoughtChunk
                key={i}
                text={chunk}
                color={colors.textSecondary}
                live={live && i === chunks.length - 1}
                fadeInitial={i === 0}
              />
            ))}
          </SelectionArea>
        </NestedScroll>
      )}
      {!open && live && <CurrentStep seg={{ kind: 'thought', text }} onPress={() => setOpenOverride(true)} />}
    </>
  );
});

const NO_APPROVALS: PendingApproval[] = [];

function MessageBubbleInner({ conversationId, message: row, isLast, onRegenerate, onEdit, onBranch, busy, paused = false, side, onAnswerNow }: Props) {
  const [live] = useState(createLiveMessage);
  const message = useChats((s) => {
    if (side || row.status !== 'streaming') return row;
    return live(row, s.conversations[conversationId]?.messages.at(-1), paused);
  });
  // Said by the always-on agent unasked: the line above has its time, and there's no question to answer again.
  const unasked = useChats((s) => {
    const c = s.conversations[conversationId];
    if (side || row.role !== 'assistant' || c?.agent?.role !== 'thread') return false;
    return c.messages[c.messages.findIndex((m) => m.id === row.id) - 1]?.auto === 'wake';
  });
  const { colors } = useTheme();
  const [copied, setCopied] = useState(false);
  const showSpeed = useSettings((s) => s.decodeSpeed);
  const showCache = useSettings((s) => s.cacheHits);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const detail = useSettings((s) => s.chatDetail);
  const steered = !!message.steered;
  const detailStreaming = message.status === 'streaming';
  const disclosureScope = `${message.id}:${detail}:${detailStreaming}:${steered}`;
  const disclosure = replyDetail(detail, detailStreaming);
  // A steer or completion resets even manually opened work; later taps still take effect.
  const [workOpen, setWorkOverride] = useDisclosure(!(steered && detailStreaming) && disclosure.workOpen, disclosureScope);
  // A reply from an on-device model first waits on the model loading and the prompt being read.
  const localModel = useChats((s) => {
    const c = s.conversations[conversationId];
    return c?.endpointId === LOCAL_ENDPOINT_ID && (!c.backendId || c.backendId === 'local') ? c.model : undefined;
  });
  const activity = useActivityLabel(message.status === 'streaming' ? localModel : undefined);
  // Find in chat's matches, marked in the user's text (replies mark theirs in Markdown).
  const mark = useFindMarker();
  // Whether the user's own text selects (the setting): a Text inside the selection area stays
  // plain where the native scope does the selecting.
  const textSelects = useTextSelection();
  const selectable = textSelects && !areasSelect;
  const stats = formatStats(message.stats, { speed: showSpeed, cache: showCache });
  const timestamp = useMemo(() => formatMessageTime(message.createdAt), [message.createdAt]);
  // A reply that worked for long has hundreds of parts, and it renders again with every streamed
  // token: what's read off its parts is worked out again only when they change.
  const { content, reasoning, thoughtMs } = message;
  const assistant = message.role === 'assistant';
  // A reply's whole text is only wanted once it's done (to copy it, and for its files).
  const streamingReply = assistant && message.status === 'streaming';
  const parts = useMemo(() => {
    const tools = content.filter((p): p is ToolPart => p.type === 'tool');
    const segments: Segment[] = assistant ? (reasoning ? segmentsOf(content, reasoning, thoughtMs) : streamedSegments(content)) : [];
    return {
      text: streamingReply ? '' : withoutNotes(messageText({ content })),
      images: content.filter((p): p is ImagePart => p.type === 'image'),
      files: content.filter((p): p is FilePart => p.type === 'file'),
      segments,
      // Whether the model marked its working notes (lib/notes.ts); a reply that didn't is folded by
      // guesswork. Read off the parts as they fold: scanning every step's text again to answer one
      // yes-or-no question is work a long reply pays for each streamed token.
      tagged: assistant && streamedTagged(segments),
      // Questions waiting on the user show under the work rather than in it, where folding could hide them.
      asking: tools.filter((p) => p.name === 'ask_user' && p.status === 'running'),
      // Once answered, the answer shows where it was given, as a message from the user would.
      given: new Map(
        tools.flatMap((p): [ToolPart, Given][] => {
          const given = p.name === 'ask_user' && p.status === 'done' ? answersOf(p.output, p.input) : null;
          return given ? [[p, given]] : [];
        })
      ),
      // A plan being written or waiting for approval shows there too; once decided it folds into the work.
      planning: tools.filter((p) => p.name === 'exit_plan_mode' && (p.status === 'writing' || p.status === 'running')),
    };
  }, [content, reasoning, thoughtMs, assistant, streamingReply]);
  const { text, images, files, segments, tagged, asking, given, planning } = parts;
  // Commands waiting for permission show under the reply being written, their own rows staying with
  // the work. It asks for the whole chat: a subagent may still be on an earlier reply.
  const approving = useChats(
    useShallow((s) => {
      if (!streamingReply) return NO_APPROVALS;
      if (side) return approvalsIn(content);
      return isLast ? pendingApprovals(s.conversations[conversationId]?.messages ?? []) : NO_APPROVALS;
    })
  );
  // Model ids shown as names, the way the reply's footer shows its own.
  const nameOf = useMemo(() => (model: string) => (friendly ? friendlyModelName(model) || model : model), [friendly]);
  // Which role is doing the work, on what model, and why it came to them: read off the reply's
  // handoff calls and per-response numbers, so it is worked out when those change, not per token.
  const phases = useMemo(
    () =>
      assistant
        ? phasesOf({ content, steps: message.steps, model: message.model, orchestration: message.orchestration }, nameOf)
        : [],
    [assistant, content, message.steps, message.model, message.orchestration, nameOf]
  );
  // Gathered at the end of the turn, since the calls that made them fold away with the work.
  const finished = message.status === 'done';
  const sources = useMemo(() => (assistant && finished ? sourcesOf(content) : []), [assistant, finished, content]);
  const made = useMemo(() => (assistant && !streamingReply ? filesOf(content) : []), [assistant, streamingReply, content]);

  // Shown under the reply, as the calls that started them fold away with the work.
  const jobsLeft = content.filter((p): p is ToolPart => p.type === 'tool' && p.background?.status === 'running');

  const copy = async () => {
    await Clipboard.setStringAsync(text);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  // The app's own nudge to keep a /goal going: a quiet line rather than a message from the user.
  // Subagents' reports, brought in by the app: folded, as they're for the model.
  if (message.role === 'user' && message.auto === 'agents') return <AgentReports text={text} />;
  if (message.role === 'user' && message.auto === 'jobs') return <AgentReports text={text} jobs />;

  // What woke the always-on agent, above what it did or said.
  if (message.role === 'user' && message.auto === 'wake') {
    return <WokeLine text={text} time={timestamp} />;
  }

  if (message.role === 'user' && message.auto === 'goal') {
    return (
      <View style={styles.autoRow} accessibilityRole="text">
        <Feather name="target" size={13} color={colors.textTertiary} />
        <Text style={[styles.autoText, { color: colors.textTertiary }]}>Continuing toward the goal</Text>
      </View>
    );
  }

  if (message.role === 'user') {
    // Text the user picked from the chat to ask about rides at the top of the message as quotes.
    const { quotes, text: asked } = splitQuotes(text);
    // The @mentions and /commands it was found to have when sent, shown in color.
    const mentions = message.content.flatMap((p) => (p.type === 'text' ? (p.mentions ?? []) : []));
    return (
      <View style={styles.userRow} {...messageBlock}>
        {message.auto === 'schedule' && (
          // Sent by a schedule when it came due, not typed by the user.
          <View style={[styles.autoRow, { alignSelf: 'flex-end' }]} accessibilityRole="text">
            <Feather name="clock" size={13} color={colors.textTertiary} />
            <Text style={[styles.autoText, { color: colors.textTertiary }]}>Sent by a schedule</Text>
          </View>
        )}
        {message.auto === 'task' && (
          // A card of the task board, started in this chat.
          <View style={[styles.autoRow, { alignSelf: 'flex-end' }]} accessibilityRole="text">
            <Feather name="trello" size={13} color={colors.textTertiary} />
            <Text style={[styles.autoText, { color: colors.textTertiary }]}>Task from the board</Text>
          </View>
        )}
        {message.auto === 'swarm' && (
          // The goal of a /megaswarm run, posted on the user's behalf.
          <View style={[styles.autoRow, { alignSelf: 'flex-end' }]} accessibilityRole="text">
            <Feather name="users" size={13} color={colors.textTertiary} />
            <Text style={[styles.autoText, { color: colors.textTertiary }]}>Swarm goal</Text>
          </View>
        )}
        <Images images={images} align="flex-end" />
        <Files files={files} align="flex-end" />
        {quotes.map((q, i) => (
          <View key={i} style={[styles.quote, { backgroundColor: colors.surface }]}>
            <Feather name="corner-down-right" size={14} color={colors.textSecondary} style={styles.quoteIcon} />
            <Text numberOfLines={2} style={[styles.quoteText, { color: colors.textSecondary }]}>
              {mark ? mark(q.replace(/\s+/g, ' ')) : q.replace(/\s+/g, ' ')}
            </Text>
          </View>
        ))}
        {!!asked && (
          // Held, the text selects where it can; where nothing selects (the setting off), holding copies it all.
          <Pressable
            onLongPress={textSelects && areasSelect ? undefined : copy}
            style={[styles.userBubble, { backgroundColor: colors.userBubble }]}
          >
            <SelectionArea>
              <Text selectable={selectable} style={[styles.userText, { color: colors.text }]}>
                {mentionSpans(asked, sentLabels(mentions)).map((s, i) =>
                  s.mention ? (
                    <Text key={i} style={{ color: colors.accentText }}>
                      {mark ? mark(s.text) : s.text}
                    </Text>
                  ) : (
                    <Fragment key={i}>{mark ? mark(s.text) : s.text}</Fragment>
                  )
                )}
              </Text>
            </SelectionArea>
          </Pressable>
        )}
        <View style={styles.userActions} {...messageFooter}>
          <Text style={[styles.timestamp, { color: colors.textTertiary }]}>{timestamp}</Text>
          {!!message.fork && <Versions conversationId={conversationId} forkId={message.fork} disabled={busy} />}
          {!!text && (
            <Pressable onPress={copy} hitSlop={8} style={styles.action} accessibilityLabel="Copy message">
              <Feather name={copied ? 'check' : 'copy'} size={16} color={colors.textSecondary} />
            </Pressable>
          )}
          {!!onEdit && !busy && (
            <Pressable onPress={() => onEdit(message.id)} hitSlop={8} style={styles.action} accessibilityLabel="Edit message">
              <Feather name="edit-2" size={16} color={colors.textSecondary} />
            </Pressable>
          )}
        </View>
      </View>
    );
  }

  const streaming = message.status === 'streaming';
  const lastSeg = segments[segments.length - 1];
  // A bare pulsing pill while the model is working with nothing streaming yet: before its first
  // token, and while it works out its next step after a round of tool calls. Streamed thoughts
  // pulse in their own pill instead.
  const waiting =
    streaming &&
    (!lastSeg ||
      (lastSeg.kind === 'tool' && (lastSeg.part.status === 'done' || lastSeg.part.status === 'error')) ||
      (lastSeg.kind === 'thought' && lastSeg.ms != null));
  const split = splitWork(segments);
  const answered = !!split?.chars && (!streaming || split.chars > ANSWER_CHARS);
  const working = streaming && !answered;
  const showSteps = !split || workOpen;
  // Folded work still shows its current step in one line, at every detail level.
  const workStep =
    split && working && !workOpen && !message.awaitingAgents ? (
      <CurrentStep
        seg={waiting ? null : (noteStep(segments[split.end + 1]) ?? segments[split.end])}
        onPress={() => setWorkOverride(true)}
        agents={message.content.filter((p) => p.type === 'tool' && p.name === 'spawn_agent' && p.status === 'running').length}
      />
    ) : null;
  // From the start of the reply to the start of its answer; replies saved without that time add up their steps.
  const workedMs =
    split && answered && split.at
      ? split.at - message.createdAt
      : (split ? segments : []).reduce(
          (ms, s) => ms + (s.kind === 'tool' ? (s.part.durationMs ?? 0) : s.kind === 'thought' ? (s.ms ?? 0) : 0),
          0
        );
  // Once the model has thought or called tools, and until its answer is coming, it can be told to
  // answer from what it has. Local and side chats only (remote ones have no onRegenerate).
  const canAnswerNow =
    working && !!(side ? onAnswerNow : onRegenerate) && segments.some((s) => s.kind !== 'text') && (split ? true : lastSeg?.kind !== 'text');

  // Working notes fold away with the steps. When visible, they use the same readable body
  // styling as the answer; only tool/thought summaries are muted.
  const showNotes = !split || workOpen;
  // A reply without marked notes (older chats, or a model that ignored the instruction) has its
  // notes guessed instead: text before the last step folds away, except text running straight into
  // the last steps and then the answer, with no thinking between ("here's a widget…", a run to check
  // it, the widget). That's shown once the answer comes, so notes don't flash up meanwhile.
  let leadIn = -1;
  if (!tagged && split?.chars) {
    let j = split.end;
    while (j >= 0 && segments[j].kind === 'tool') j--;
    if (j < split.end && segments[j]?.kind === 'text') leadIn = j;
  }
  const guessedNote = (i: number) => !tagged && !!split && !workOpen && i < split.end && i !== leadIn;

  // The reply in order: a stretch of text by its index, or the steps between two stretches as a
  // list of theirs. An answer from the user stands on its own, never folded with the steps. Blank
  // text doesn't split steps, and questions and plans shown under the work
  // aren't among them.
  const blocks: (number | number[])[] = [];
  let run: number[] | null = null;
  segments.forEach((seg, i) => {
    if (seg.kind === 'text') {
      if (!seg.text.trim()) return;
      run = null;
      blocks.push(i);
    } else if (seg.kind === 'tool' && given.has(seg.part)) {
      run = null;
      blocks.push(i);
    } else if (seg.kind !== 'tool' || !(asking.includes(seg.part) || planning.includes(seg.part))) {
      if (!run) blocks.push((run = []));
      run.push(i);
    }
  });

  const lastGroup = blocks.findLast((b) => Array.isArray(b));

  // `steps`: whether this step shows. Images it read or captured fold with it: they were for the
  // model, which puts the ones the user should see in its text.
  const render = (seg: Segment, i: number, steps = showSteps) => {
    if (seg.kind === 'text') {
      if (guessedNote(i)) return null;
      const pieces = splitNotes(seg.text);
      const live = streaming && seg === lastSeg;
      return pieces.map((piece, k) =>
        (!piece.note || showNotes) && (
          <Markdown key={`t${i}-${k}`} value={piece.text} live={live && k === pieces.length - 1} />
        )
      );
    }
    if (seg.kind === 'thought') {
      return steps && (
        <Thoughts
          key={`r${i}`}
          text={seg.text}
          ms={seg.ms}
          live={streaming && seg === lastSeg && seg.ms == null}
          keepOpen={detail === 'verbose'}
        />
      );
    }

    const part = seg.part;
    if (asking.includes(part) || planning.includes(part)) return null;
    const answer = given.get(part);
    if (answer) return <AnswerBubble key={part.id} part={part} given={answer} />;
    if (part.name === 'exit_plan_mode') return steps && <PlanCard key={part.id} part={part} />;
    return steps && (
      <ToolCall key={`tool-${part.id}`} part={part} phase={phaseAfter(phases, part)} conversationId={side ? undefined : conversationId} agentBase={side ? undefined : message.id} />
    );
  };

  return (
    <View style={styles.assistantRow} {...messageBlock}>
      {split && (
        <WorkHeader
          open={workOpen}
          onToggle={() => setWorkOverride(!workOpen)}
          working={working}
          since={message.createdAt}
          ms={workedMs}
          content={message.content}
          foldSites={!workOpen}
        />
      )}
      {!!phases.length && <PhaseLine phases={phases} streaming={streaming} onPress={() => setWorkOverride(true)} />}
      {blocks.map((b) => {
        if (typeof b === 'number') return render(segments[b], b);
        // Even a single step gets a summary, so all modes obey the same disclosure rules.
        if (!showSteps) return b.map((i) => render(segments[i], i));
        const end = b[b.length - 1];
        return (
          <StepGroup
            key={`g${b[0]}`}
            segs={b.map((i) => segments[i])}
            live={streaming && end === segments.length - 1 && lastSeg.kind === 'thought' && lastSeg.ms == null}
            defaultOpen={disclosure.summaryOpen(b === lastGroup)}
            scope={`${disclosureScope}:${detail === 'detailed' ? b === lastGroup : ''}`}
          >
            {(open) => b.map((i) => render(segments[i], i, open))}
          </StepGroup>
        );
      })}
      {workStep}
      {!streaming && !side && jobsLeft.length > 0 && <RunningJobs parts={jobsLeft} conversationId={conversationId} />}
      {streaming && message.awaitingAgents && <AgentsWaiting conversationId={conversationId} />}
      {!!message.workflowRunId && <WorkflowLink runId={message.workflowRunId} chatId={conversationId} label="View run" />}
      {Object.entries(message.workflowLinks ?? {}).map(([id, summary]) => (
        <WorkflowLink key={id} runId={id} chatId={conversationId} label={`View run · ${summary}`} />
      ))}
      {asking.map((part) => (
        <QuestionCard key={part.id} part={part} />
      ))}
      {planning.map((part) => (
        <PlanCard key={part.id} part={part} />
      ))}
      {approving.map(({ part, from }) => (
        <ApprovalCard key={part.approval?.id ?? part.id} part={part} from={from} />
      ))}
      {/* Folded work already says the model is at it, in its header and current step. */}
      {waiting && !(split && !workOpen) && (
        <ThinkingIndicator
          thinking
          expanded={false}
          toggleable={false}
          label={activity}
          onToggle={() => {}}
        />
      )}
      {canAnswerNow && (
        <Pressable
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            if (side) onAnswerNow?.();
            else answerNow(conversationId);
          }}
          disabled={!!message.answerNow}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Answer now"
          accessibilityHint="Stops the work and answers from what it has found so far"
          accessibilityState={{ disabled: !!message.answerNow }}
          style={({ pressed }) => [
            styles.answerNow,
            { backgroundColor: colors.surface, borderColor: colors.border },
            (pressed || !!message.answerNow) && { opacity: 0.6 },
          ]}
        >
          {message.answerNow ? (
            <ActivityIndicator size="small" color={colors.textSecondary} style={styles.stepSpinner} />
          ) : (
            <Feather name="fast-forward" size={13} color={colors.text} />
          )}
          <Text style={[styles.answerNowText, { color: message.answerNow ? colors.textSecondary : colors.text }]}>
            {message.answerNow ? 'Answering…' : 'Answer now'}
          </Text>
        </Pressable>
      )}
      {!!made.length && <TurnFiles files={made} text={text} autoPreview={isLast && !busy && made.length <= 4} />}
      {!onRegenerate && !side && <RemoteReply chatId={conversationId} reply={message.remote} reconnect={!!message.error} />}
      {message.error && message.status !== 'error' && <Text style={{ color: colors.textSecondary }}>{message.error}</Text>}

      {message.status === 'error' && (
        <View style={[styles.error, { backgroundColor: colors.dangerBg, borderColor: colors.danger }]}>
          <View style={styles.reasonRow}>
            <Feather name="alert-circle" size={15} color={colors.danger} style={styles.reasonIcon} />
            <Text style={[styles.errorText, { color: colors.danger }]}>{message.error || 'Interrupted by an error'}</Text>
          </View>
          {onRegenerate && <Pressable
            onPress={() => onRegenerate(message.id)}
            style={[styles.retry, { borderColor: colors.danger }]}
            hitSlop={6}
          >
            <Feather name="rotate-ccw" size={14} color={colors.danger} />
            <Text style={{ color: colors.danger, fontWeight: '500' }}>Retry</Text>
          </Pressable>}
        </View>
      )}

      {message.status === 'done' && !!message.interrupted && (
        <View style={[styles.interrupted, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Feather name="pause-circle" size={14} color={colors.textSecondary} />
          <Text style={[styles.interruptedText, { color: colors.textSecondary }]}>{message.interrupted}</Text>
        </View>
      )}

      {message.status === 'done' && (
        <View style={styles.actions} {...messageFooter}>
          {!unasked && <Text style={[styles.timestamp, { color: colors.textTertiary }]}>{timestamp}</Text>}
          {!!message.fork && <Versions conversationId={conversationId} forkId={message.fork} disabled={busy} />}
          {!!text && (
            <Pressable onPress={copy} hitSlop={8} style={[styles.action, unasked && styles.firstAction]} accessibilityLabel="Copy reply">
              <Feather name={copied ? 'check' : 'copy'} size={16} color={colors.textSecondary} />
            </Pressable>
          )}
          {/* Regenerating keeps the reply it replaces as another version, so any reply can be redone. */}
          {onRegenerate && !busy && !unasked && (
            <Pressable onPress={() => onRegenerate(message.id)} hitSlop={8} style={styles.action} accessibilityLabel="Regenerate reply">
              <Feather name="refresh-cw" size={16} color={colors.textSecondary} />
            </Pressable>
          )}
          {/* Branching off the newest reply would only copy the whole chat. */}
          {onBranch && !busy && !isLast && (
            <Pressable onPress={() => onBranch(message.id)} hitSlop={8} style={styles.action} accessibilityLabel="Branch in new chat">
              <MaterialCommunityIcons name="call-split" size={18} color={colors.textSecondary} />
            </Pressable>
          )}
          {!!message.model &&
            (friendly && message.model !== 'Clanker' ? (
              <View style={styles.modelBrand}>
                {brandOfModel(message.model) && <BrandIcon brand={brandOfModel(message.model)!} size={13} />}
                <Text numberOfLines={1} style={[styles.model, { color: colors.textTertiary, marginLeft: brandOfModel(message.model) ? 0 : 6 }]}>
                  {friendlyModelName(message.model) || message.model}
                </Text>
              </View>
            ) : (
              <Text numberOfLines={1} style={[styles.model, { color: colors.textTertiary }]}>
                {message.model}
              </Text>
            ))}
          {!!stats && <Text style={[styles.stats, { color: colors.textTertiary }]}>· {stats}</Text>}
          {!!sources.length && (
            <View style={styles.sources}>
              <SourcesButton sources={sources} />
            </View>
          )}
        </View>
      )}
      {!!message.memorySaved?.length && (
        <Pressable
          onPress={() => router.push('/settings/memory')}
          hitSlop={6}
          style={({ pressed }) => [styles.memory, pressed && { opacity: 0.5 }]}
          accessibilityLabel={`Memory updated: ${message.memorySaved.join('; ')}`}
          {...messageFooter}
        >
          <Feather name="bookmark" size={13} color={colors.textTertiary} />
          <Text numberOfLines={1} style={[styles.memoryText, { color: colors.textTertiary }]}>
            Memory updated · {message.memorySaved.join('; ')}
          </Text>
        </Pressable>
      )}
      {message.memoryFull && (
        <Pressable
          onPress={() => router.push('/settings/memory')}
          hitSlop={6}
          style={({ pressed }) => [styles.memory, pressed && { opacity: 0.5 }]}
          accessibilityLabel="Memory is full. Open memory settings to make room."
          {...messageFooter}
        >
          <Feather name="alert-circle" size={13} color={colors.danger} />
          <Text numberOfLines={1} style={[styles.memoryText, { color: colors.danger }]}>
            Memory is full, so something wasn’t saved. Tap to make room.
          </Text>
        </Pressable>
      )}
      {!!message.skillSaved?.length && (
        <Pressable
          onPress={() =>
            message.skillSaved!.length === 1
              ? router.push({ pathname: '/skills/skill', params: { name: message.skillSaved![0].name } })
              : router.push('/skills')
          }
          hitSlop={6}
          style={({ pressed }) => [styles.memory, pressed && { opacity: 0.5 }]}
          accessibilityLabel={skillLabel(message.skillSaved)}
          {...messageFooter}
        >
          <Feather name="book-open" size={13} color={colors.textTertiary} />
          <Text numberOfLines={1} style={[styles.memoryText, { color: colors.textTertiary }]}>
            {skillLabel(message.skillSaved)}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/** The message, and below it the marks of history compressed during it and of a /compact that ended on it, if any. */
function MessageWithCompaction(props: Props) {
  // A side chat's study cards have no chat to send results to, and /compact never ends on its messages.
  if (props.side) return <MessageBubbleInner {...props} />;
  return (
    <>
      {/* Study cards in a reply send the user's results back to its chat. */}
      <ReplyProvider conversationId={props.conversationId} messageId={props.message.id}>
        <MessageBubbleInner {...props} />
      </ReplyProvider>
      <CompressionMarker conversationId={props.conversationId} messageId={props.message.id} />
      <CompactionMarker conversationId={props.conversationId} messageId={props.message.id} />
    </>
  );
}

export const MessageBubble = memo(MessageWithCompaction);

/** "Skill learned · a · Skill improved · b", for the line under a reply the skill review changed. */
function skillLabel(saved: { name: string; created: boolean }[]) {
  const created = saved.filter((s) => s.created).map((s) => s.name);
  const improved = saved.filter((s) => !s.created).map((s) => s.name);
  return [created.length && `Skill learned · ${created.join(', ')}`, improved.length && `Skill improved · ${improved.join(', ')}`]
    .filter(Boolean)
    .join(' · ');
}

const styles = StyleSheet.create({
  userRow: { alignItems: 'flex-end', paddingHorizontal: 16, marginVertical: 10, gap: 6 },
  autoRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 16, marginVertical: 8 },
  autoText: { fontSize: 13 },
  userBubble: { maxWidth: '82%', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10 },
  userText: { fontSize: 16, lineHeight: 23 },
  quote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    maxWidth: '82%',
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  quoteIcon: { marginTop: 3 },
  quoteText: { fontSize: 14, lineHeight: 20, flexShrink: 1 },
  images: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, maxWidth: '82%' },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '82%',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 7,
    paddingRight: 12,
    paddingVertical: 7,
  },
  fileName: { fontSize: 15, flexShrink: 1 },
  uploadIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  assistantRow: { paddingHorizontal: 16, marginVertical: 6, gap: 2 },
  thoughts: { maxHeight: 260, marginVertical: 4 },
  thoughtsInner: { borderLeftWidth: 3, paddingLeft: 12, paddingRight: 4 },
  thoughtsText: { fontSize: 14, lineHeight: 21 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, marginTop: 2 },
  userActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 4, marginTop: -2, marginRight: -6 },
  timestamp: { fontSize: 12, fontVariant: ['tabular-nums'], marginRight: 4, paddingVertical: 6 },
  versions: { flexDirection: 'row', alignItems: 'center' },
  versionStep: { paddingVertical: 6, paddingHorizontal: 2 },
  versionText: { fontSize: 13, fontVariant: ['tabular-nums'], minWidth: 26, textAlign: 'center' },
  action: { padding: 6 },
  // Its icon in line with the text above.
  firstAction: { marginLeft: -6 },
  modelBrand: { flexDirection: 'row', alignItems: 'center', gap: 5, marginLeft: 6, minWidth: 0, flexShrink: 1 },
  model: { fontSize: 12, marginLeft: 6, flexShrink: 1 },
  stats: { fontSize: 12, fontVariant: ['tabular-nums'] },
  sources: { marginLeft: 'auto' },
  memory: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%', paddingVertical: 4 },
  memoryText: { fontSize: 13, flexShrink: 1 },
  workHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6, marginLeft: 2, alignSelf: 'flex-start' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, marginLeft: 2, maxWidth: '100%' },
  stepText: { fontSize: 14, flexShrink: 1 },
  stepSpinner: { transform: [{ scale: 0.7 }], marginVertical: -4 },
  // Lined up with the steps' own rows (ToolCall).
  group: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, marginVertical: 2, alignSelf: 'flex-start', maxWidth: '100%' },
  groupSteps: { paddingLeft: 22, minWidth: 0, gap: 2 },
  groupLabel: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  groupMeta: { fontSize: 12 },
  workLabel: { fontSize: 15, fontWeight: '500' },
  error: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 10, marginTop: 4 },
  reasonRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  reasonIcon: { marginTop: 2.5 },
  errorText: { flex: 1, fontSize: 14, lineHeight: 20 },
  interrupted: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 4,
  },
  interruptedText: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  retry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  answerNow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginTop: 6,
  },
  answerNowText: { fontSize: 13, fontWeight: '500' },
});
