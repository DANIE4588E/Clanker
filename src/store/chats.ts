import { useMemo } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { deleteAttachment } from '@/lib/attachments';
import type { AttachmentPart, ContentPart, Role, ToolPart } from '@/lib/providers';
import { approvalsIn, interruptContent, isDraft, oversizedSummary, previewOf, summarize, waitingOn, type ChatSummary, type Waiting } from '@/lib/chatIndex';
import { chatWire } from '@/lib/chatWire';
import { mirror } from '@/lib/mirror';
import { CHAT_ACTIONS, tellOwner } from '@/lib/devices/passing';
import { chatInFront } from '@/lib/presence';
import { holdLoaded, isStub, loadStub, restub, splitJsonFileStorage, stubLoaded, stubSummary, uid } from '@/lib/storage';
import { chatWorkspace } from '@/lib/workspace';
import { isWebClient } from '@/platform/desktop';
import type { Memory } from './memory';
import type { SkillRef } from './skills';
import type { RemoteReply, RemoteSession } from '@/lib/remote/types';
import { removeRemoteCache } from '@/lib/remote/cache';

export type MessageStatus = 'streaming' | 'done' | 'error';

export interface Message {
  workflowRunId?: string;
  /** Runs launched by tools in this reply; no device-local logs or input values. */
  workflowLinks?: Record<string, string>;
  remote?: RemoteReply;
  id: string;
  role: Role;
  content: ContentPart[];
  createdAt: number;
  status: MessageStatus;
  error?: string;
  /**
   * On a failed reply, how many of its content parts came before the response that failed: Retry
   * keeps those and asks for that response again. Unset when nothing of it has to be taken back.
   */
  failedAt?: number;
  /** Reason the reply stopped early (user stopped, step limit, app closed). */
  interrupted?: string;
  /**
   * Set when the app picked the reply back up on its own after being closed mid-reply (see
   * resumeInterruptedReplies in lib/chat). A reply cut off again while so marked is left for the user.
   */
  autoResumed?: true;
  /** Set while a running reply wraps up to answer from what it has (see answerNow in lib/chat). */
  answerNow?: true;
  /** The reply continued in a new message after a mid-task steer. */
  steered?: true;
  model?: string;
  /** The endpoint `model` was asked at; missing on older replies. */
  endpointId?: string;
  /**
   * Set on a reply of an orchestrated chat (see lib/orchestration): which role holds the turn, the
   * model it is running on, why that role has it, and the pair's name. It changes as control passes
   * between the two roles, so a reply says what answered each part of it. Absent on a chat that
   * runs on one model, which is every remote, side, automation and swarm chat.
   */
  orchestration?: {
    role: 'planner' | 'executor';
    /** The model that wrote this stretch, which isn't always the chat's own. */
    model: string;
    /** Why this role has the turn, e.g. 'Executing plan' or 'Repeated verification failure'. */
    reason: string;
    /** The Orchestrator's name, as the user named it in Settings. */
    name: string;
  };
  /** Thinking from replies saved before thoughts became `thought` content parts. */
  reasoning?: string;
  /** How long the legacy `reasoning` took, in ms. */
  thoughtMs?: number;
  /** Memories the after-reply pass saved or changed from this reply. */
  memorySaved?: string[];
  /** Composer hint only; never included in message content or model history. */
  suggestedPrompt?: string;
  /** The after-reply pass had something to save, but memory is full. */
  memoryFull?: true;
  /** Skills the after-reply review saved or improved from this reply, by name. */
  skillSaved?: { name: string; created: boolean }[];
  /** Numbers from each model response that made up this reply (see lib/stats). */
  steps?: StepStats[];
  /** Decode speed and cache hits over the chat's last few responses, as of this reply's last one. */
  stats?: ReplyStats;
  /** Set on the first message of each version of a fork: the key of the fork in `forks`. */
  fork?: string;
  /**
   * A user message the app sent on the user's behalf: 'goal' keeps a goal going, 'agents' brings
   * the reports of subagents that worked in the background, 'schedule' is a schedule's prompt sent
   * when it came due (see lib/schedules), 'task' starts a chat on a task board card (see lib/board),
   * 'wake' says what woke the always-on agent (see lib/agent), 'jobs' tells of a background job (see
   * lib/jobs).
   */
  auto?: 'goal' | 'agents' | 'schedule' | 'task' | 'swarm' | 'wake' | 'jobs';
  /**
   * On a schedule's prompt, the model its run started on. A run cut off by the app closing is picked
   * up where it left off (see resumeInterruptedReplies in lib/chat), and an orchestrated chat runs
   * its steps on two models, so the message carries the one this reply was writing rather than
   * following whatever the page has picked for another chat since.
   */
  scheduledModel?: { endpointId: string; model: string };
  /** Set while a reply waits for its subagents to finish working in the background. */
  awaitingAgents?: true;
}

/**
 * Where the conversation splits into versions, made by editing a message or regenerating a reply.
 * Each version is the run of messages from the split to the end of the chat as it was. The one
 * on screen lives in `messages` and its slot here is empty; switching swaps them.
 */
export interface Fork {
  versions: Message[][];
  /** The version shown. */
  current: number;
}

/**
 * One model response: `tokens` generated over `ms` (0 when too quick to time), and the prompt
 * tokens it sent and had cached, where the server said.
 */
export type StepStats = {
  tokens: number;
  ms: number;
  input?: number;
  cached?: number;
  /** Clanker's own estimate of the prompt the server counted as `input` (see lib/contextSize). */
  estimate?: number;
  /** When it was asked for, how long until its first token, and how long it took in all, in ms. Missing on older replies. */
  at?: number;
  wait?: number;
  took?: number;
  /**
   * An orchestrated response ran on its role's model rather than the chat's own, so these numbers
   * are for that model at that endpoint. Absent on a step of a chat that runs on one model.
   */
  model?: string;
  endpointId?: string;
  /** The role that made this response, and why it had the turn (see lib/orchestration). */
  role?: 'planner' | 'executor';
  reason?: string;
  /** The Orchestrator's name then: a chat can move from one to another. Older responses go by the reply's. */
  orchestrator?: string;
};

export type ReplyStats = { tokensPerSec?: number; cacheHit?: number };

/**
 * A range of the history the model replaced with its own summary, to save context. `start` and
 * `end` are history unit keys (see lib/context). The originals stay in `messages`; only what is
 * sent to the model changes. A block that swallowed earlier blocks keeps them as `children`.
 */
export interface CompressionBlock {
  id: string;
  start: string;
  end: string;
  summary: string;
  createdAt: number;
  /** Made by the app when the context ran over budget, not by the model. */
  auto?: boolean;
  /** Set on a block the user made with /compact: the estimated tokens of history it replaced. */
  compacted?: number;
  /** The reply it was made during, which the chat marks; unset on /compact's and on older blocks. */
  reply?: string;
  /** Estimated tokens it freed when it was made. */
  saved?: number;
  children?: CompressionBlock[];
}

/**
 * The volatile state (time, history size, workspace, jobs) sent after a history unit when it was
 * the latest one. Kept and resent as it was, so earlier history never changes and prompts cache.
 */
export interface ContextNote {
  text: string;
  /** The workspace listing, when the note shows it (only when it changed since the last one). */
  workspace?: string;
  /** Memory changes since the chat began, when the note shows them (only when they changed). */
  memory?: string;
  /** Memories the note shows because they bear on the user's message: when each was last changed, by id. */
  recalled?: Record<string, number>;
  /** Skill changes since the chat began, when the note shows them (only when they changed). */
  skills?: string;
  /** Plan mode's rules, goal and todo list as the note showed them (empty: none); shown only when they changed. */
  plan?: string;
  goal?: string;
  todos?: string;
  /** Study mode's rules as the note showed them (empty: off); shown only when they changed. */
  study?: string;
  /** The task board as the note showed it (empty: nothing on it); shown only when it changed (see lib/board). */
  board?: string;
  /** Set when the note suggested stretches to compress, so the next one waits for more growth. */
  nudged?: true;
}

/** A message the user sent while a reply was running, waiting to go out. */
export interface QueuedMessage {
  remoteEffort?: string;
  id: string;
  text: string;
  attachments: AttachmentPart[];
  /** Joins the running reply at its next step (see lib/chat) instead of waiting for it to finish. */
  steer?: boolean;
  /** On its way to the device the chat runs on, or waiting to be sent there again (see lib/devices/hosted). */
  unsent?: true;
}

export interface Conversation {
  /** Immutable execution backend; missing on legacy chats means built-in Clanker. */
  backendId?: string;
  remote?: RemoteSession;
  id: string;
  title: string;
  /** True once a model-generated (or user-set) title replaced the placeholder. */
  titled: boolean;
  /** A reply finished while the chat was out of view. */
  unread?: true;
  createdAt: number;
  updatedAt: number;
  endpointId: string;
  model: string;
  /**
   * The Orchestrator this chat runs on, by its id in Settings (store/settings `orchestrators`): a
   * planner and an executor take turns in one conversation. Unset, the chat runs on `model` alone.
   * `model` and `endpointId` stay the planner's, so a chat whose pair went away answers with the
   * planner instead of losing its model. Only chats Clanker runs itself carry one: remote bridge,
   * side, automation and swarm chats never do.
   */
  orchestratorId?: string;
  messages: Message[];
  /** Top-level compression blocks, in history order. */
  compressions?: CompressionBlock[];
  /**
   * Workspace files the model has seen, as path → "mtime:size" when it last read or wrote them.
   * write_file and edit_file refuse files that are missing here or changed since.
   */
  observed?: Record<string, string>;
  /** Context notes by history unit key (see lib/context). */
  notes?: Record<string, ContextNote>;
  /** False for a temporary chat, which neither uses nor saves memories. */
  memory?: false;
  /**
   * The memories as they were at the chat's first request. They go in its system prompt, which
   * must not change; later changes reach the model through context notes.
   */
  memoryBase?: Memory[];
  /** The skills offered at the chat's first request with tools; like memoryBase, for a stable system prompt. */
  skillBase?: SkillRef[];
  /** The project the chat belongs to; it works in the project's workspace. */
  projectId?: string;
  /** Set on chats from before workspaces were per chat: they keep the one they all shared. */
  workspace?: 'shared';
  /** When it was pinned to the top of the chat lists; unset when it isn't. */
  pinnedAt?: number;
  /** When it was archived: hidden from the chat lists unless Settings shows archived chats. */
  archivedAt?: number;
  /** Messages waiting for the running reply, oldest first. */
  queue?: QueuedMessage[];
  /** The chat this one was branched off (see lib/chat branchToNewChat); its titles say so. */
  branchedFrom?: string;
  /** The versions hidden behind each fork in the chat (see Fork), by key. */
  forks?: Record<string, Fork>;
  /** The paired device its replies are written on; unset, they're written where it's used (see lib/devices/hosted). */
  runsOn?: string;
  /** Whether it syncs with paired devices, when the user last said so, on any of them. Unset: it does. */
  sync?: { off: boolean; at: number };
  /**
   * Set on a chat of another device's folder project, which lives there: when what's here of it was
   * last brought up to date, or 0 when it's only listed and was never opened here.
   */
  snapshot?: number;
  /** What the chat is working toward, until the model marks it done or it is cleared. */
  goal?: Goal;
  /**
   * What the model may do without asking (see lib/permissions): accept edits (unset, the default),
   * auto, or plan. Cycled in the composer with Shift+Tab.
   */
  mode?: PermissionMode;
  /** Command words the user allowed for the whole chat, so Accept edits stops asking about them. */
  grants?: string[];
  /** Set while the chat is in study mode: replies tutor and guide rather than hand over answers (see lib/study). */
  study?: StudyMode;
  /**
   * Set once study mode was turned off in this chat, so the model doesn't switch it back on by
   * itself (see the enter_study_mode tool). Turning it on again with /study clears it.
   */
  studyOff?: boolean;
  /** The agent's todo list for the task in hand (see the todo_write tool). */
  todos?: Todo[];
  /** The schedule whose run started it (see store/schedules). */
  scheduleId?: string;
  /** The task board card it was started to work on, by board key and task id (see lib/board). */
  task?: { board: string; taskId: string };
  /**
   * Set on the always-on agent's chats (see lib/agent): the one it has with the user, and those of its
   * background runs, which work in the folder of that one (`thread`). Chat lists leave both out.
   */
  agent?: {
    id: string;
    role: 'thread' | 'run';
    thread?: string;
    /** A run woken by WhatsApp messages: the chat they're in, the only thing it gets to see. */
    about?: string;
    /** Such a run where the agent itself was spoken to. */
    talk?: boolean;
  };
}

/** A goal: replies keep going on their own until the model calls goal_done (see lib/chat). */
export interface Goal {
  text: string;
  setAt: number;
  /** Turns the app has sent in a row to keep it going; a message from the user starts the count over. */
  turns: number;
  /**
   * Set while the goal waits for the user instead of being kept going. `manual` means the user
   * paused it, so only they resume it; otherwise their next message does.
   */
  paused?: { reason: string; manual?: boolean };
  /** Who set it: the user with /goal, the model with goal_start, or the approval of a plan. */
  by?: 'user' | 'agent' | 'plan';
  /** The approved plan the goal carries out, in Markdown. */
  plan?: string;
  /** Turns in a row that ended without a single tool call, which hints the model is stuck or waiting. */
  idle?: number;
}

/**
 * A chat's permission mode (see lib/permissions): accept edits runs everything but asks before a
 * risky shell command, auto runs everything without asking, plan only lets the model look around.
 */
export type PermissionMode = 'accept' | 'auto' | 'plan';

/** Study mode (see lib/study): the chat teaches step by step and tests understanding. */
export interface StudyMode {
  startedAt: number;
  /** Who turned it on: the user with /study, or the model with enter_study_mode. */
  by?: 'user' | 'agent';
}

export type TodoStatus = 'pending' | 'in_progress' | 'completed';

export interface Todo {
  content: string;
  status: TodoStatus;
}

interface ChatsState {
  conversations: Record<string, Conversation>;
  create: (endpointId: string, model: string, opts?: { memory?: false; projectId?: string; backendId?: string; remote?: RemoteSession; scheduleId?: string; task?: Conversation['task']; agent?: Conversation['agent']; orchestratorId?: string; mode?: PermissionMode }) => string;
  setRemote: (id: string, patch: Partial<RemoteSession>) => void;
  remove: (id: string) => void;
  rename: (id: string, title: string, titled?: boolean) => void;
  markReplyUnread: (id: string) => void;
  markRead: (id: string) => void;
  /**
   * Switches a chat to another model, from the next turn on. Only chats Clanker runs itself change;
   * a remote bridge's chat keeps its endpoint. `orchestratorId` is the Orchestrator the turns run on
   * (store/settings `orchestrators`): a pair's id switches the chat to it, and anything else - above
   * all undefined, what the pickers give when a single model was picked - takes the chat off
   * orchestration. So every caller that switches models says what the chat runs on.
   */
  setModel: (id: string, endpointId: string, model: string, orchestratorId?: string | null) => void;
  /** Takes effect from the next turn; the bridge checks the model is one it offers. */
  setRemoteModel: (id: string, model: string) => void;
  setPinned: (id: string, pinned: boolean) => void;
  setSync: (id: string, sync: NonNullable<Conversation['sync']>) => void;
  /** Where its replies are written from now on; undefined: on the device it's used on. */
  setRunsOn: (id: string, deviceId: string | undefined) => void;
  /** Archiving also unpins. */
  setArchived: (id: string, archived: boolean) => void;
  /**
   * Puts the chat in a project (undefined: in none, with a workspace of its own). Only the record:
   * lib/projects moveChatToProject also brings its files. What the model has seen and the
   * memories its prompt shows start over, since its files and memory pool can change.
   */
  moveTo: (id: string, projectId: string | undefined) => void;
  addMessage: (id: string, message: Omit<Message, 'id' | 'createdAt'>) => string;
  updateMessage: (id: string, messageId: string, patch: Partial<Message>) => void;
  appendText: (id: string, messageId: string, text: string) => void;
  /** Extends the thought part at the end of the reply, or starts a new one after other parts. */
  appendReasoning: (id: string, messageId: string, text: string) => void;
  /** Records how long the reply's latest thought part took. */
  finishThought: (id: string, messageId: string, ms: number) => void;
  patchTool: (id: string, messageId: string, toolId: string, patch: Partial<ToolPart>) => void;
  /** Updates tool calls still being written in place, by id, and appends the ones that are new. */
  putDrafts: (id: string, messageId: string, drafts: ToolPart[]) => void;
  /**
   * What a reply streamed since the last update, in one store update rather than one per kind:
   * thinking, then text, then the calls still being written (as appendReasoning, appendText and putDrafts).
   */
  appendStream: (id: string, messageId: string, chunk: { reasoning?: string; text?: string; drafts?: ToolPart[] }) => void;
  /** Replaces the calls still being written with `parts`, where the first of them was. */
  settleDrafts: (id: string, messageId: string, parts: ContentPart[]) => void;
  setCompressions: (id: string, blocks: CompressionBlock[]) => void;
  setNote: (id: string, key: string, note: ContextNote) => void;
  setQueue: (id: string, queue: QueuedMessage[]) => void;
  setMemoryBase: (id: string, memories: Memory[]) => void;
  setSkillBase: (id: string, skills: SkillRef[]) => void;
  /** Sets the chat's goal, or with undefined, clears it. */
  setGoal: (id: string, goal: Goal | undefined) => void;
  /** Sets the chat's permission mode; undefined goes back to the default. */
  setMode: (id: string, mode: PermissionMode | undefined) => void;
  /** Remembers a command word the user allowed, so the chat stops being asked about it. */
  grantTool: (id: string, key: string) => void;
  /** Puts the chat in study mode, or with undefined, takes it out. */
  setStudy: (id: string, study: StudyMode | undefined) => void;
  /** Replaces the chat's todo list; undefined or an empty list clears it. */
  setTodos: (id: string, todos: Todo[] | undefined) => void;
  /** Records file signatures as seen by the model; null forgets a path. */
  observe: (id: string, entries: Record<string, string | null>) => void;
  /** Removes the message with `messageId` and everything after it. */
  truncateFrom: (id: string, messageId: string) => void;
  /**
   * Starts a new version of the chat at `messageId` with `message` in its place, keeping that
   * message and everything after it as the version before. With `replace`, the old run is
   * dropped instead (a failed reply being retried). Returns the new message's id.
   */
  branch: (id: string, messageId: string, message: Omit<Message, 'id' | 'createdAt'>, opts?: { replace?: boolean }) => string;
  /** Shows version `index` of a fork in place of the one on screen. */
  switchVersion: (id: string, forkId: string, index: number) => void;
  /** Adds a whole conversation, as made by copying one (see lib/chat branchToNewChat). */
  insert: (conversation: Conversation) => void;
}

/** Reply content with streamed text, thinking or calls still being written added; new lists, never changed in place. */
export function withText(content: ContentPart[], text: string): ContentPart[] {
  const last = content[content.length - 1];
  return last?.type === 'text'
    ? [...content.slice(0, -1), { ...last, text: last.text + text }]
    : [...content, { type: 'text', text, at: Date.now() }];
}

export function withReasoning(content: ContentPart[], text: string): ContentPart[] {
  const last = content[content.length - 1];
  return last?.type === 'thought' && last.ms == null
    ? [...content.slice(0, -1), { ...last, text: last.text + text }]
    : [...content, { type: 'thought', text }];
}

export function withDrafts(content: ContentPart[], drafts: ToolPart[]): ContentPart[] {
  const byId = new Map(drafts.map((d) => [d.id, d]));
  const next = content.map((p) => {
    const draft = p.type === 'tool' && isDraft(p) && byId.get(p.id);
    if (!draft) return p;
    byId.delete(draft.id);
    return draft;
  });
  return [...next, ...byId.values()];
}

/** Every message in the chat, the versions hidden behind its forks included. */
export function allMessages(c: Pick<Conversation, 'messages' | 'forks'>): Message[] {
  return [...c.messages, ...Object.values(c.forks ?? {}).flatMap((f) => f.versions.flat())];
}

/** The attachment files messages use: images, files, and images tools returned. */
export function imagesOf(messages: Pick<Message, 'content'>[]) {
  return messages.flatMap((m) =>
    m.content.flatMap((p) =>
      p.type === 'tool'
        ? (p.images ?? []).map((img) => img.file)
        : (p.type === 'image' || p.type === 'file') && p.file
          ? [p.file]
          : []
    )
  );
}

/**
 * Chats whose last reply was still being written when the app was closed, found as the chats load.
 * Declared before the store: storage is read synchronously, so loading runs as the store is made.
 */
const cutOffAtLaunch = new Set<string>();

/** The chats with a reply the app was closed in the middle of, once: later calls get none. */
export function takeCutOffReplies(): string[] {
  const ids = [...cutOffAtLaunch];
  cutOffAtLaunch.clear();
  return ids;
}

/**
 * What a chat keeps in its own file, read the first time it's used (see lib/storage): every other
 * field is in the chat list, read at launch. Code reading these off an unloaded chat gets them all
 * the same, read from disk there and then.
 */
const HEAVY = ['messages', 'forks', 'notes', 'compressions', 'observed', 'memoryBase', 'skillBase'] as const;

/**
 * A reply, tool call or background job that was running when the app was killed can never finish.
 * Settles a message so, or returns it as it is.
 */
function settleMessage(m: Message, local: boolean, cutText = 'Interrupted when the app closed'): Message {
  const lost = m.content.some((p) => p.type === 'tool' && p.background?.status === 'running');
  // A background subagent can be left asking on a reply that had already finished.
  const cut = local && (m.status === 'streaming' || approvalsIn(m.content).length > 0);
  if (!lost && !cut) return m;
  const content = lost
    ? m.content.map((p) =>
        p.type === 'tool' && p.background?.status === 'running' ? { ...p, background: { ...p.background, status: 'lost' as const } } : p
      )
    : m.content;
  return cut ? { ...m, status: 'done', content: interruptContent(content), interrupted: cutText } : { ...m, content };
}

/** The list with its messages settled, or the very same list when none needed it. */
function settleList(list: Message[], local: boolean, cutText?: string): Message[] {
  let out = list;
  for (let i = 0; i < list.length; i++) {
    const m = settleMessage(list[i], local, cutText);
    if (m === list[i]) continue;
    if (out === list) out = list.slice();
    out[i] = m;
  }
  return out;
}

const GOES_ON_THERE = 'Clanker closed on this device. The reply goes on where the project’s folder is, and shows here once that computer is reached.';

/** Settles a chat as read from disk, in place (see settleMessage); a remote reply carries on remotely. */
function settleChat(c: Conversation) {
  const local = (c.backendId ?? 'local') === 'local';
  // Closing the app here didn't stop one written on another device.
  c.messages = settleList(c.messages, local, c.snapshot !== undefined ? GOES_ON_THERE : undefined);
  if (!c.forks) return;
  let forks = c.forks;
  for (const [key, f] of Object.entries(c.forks)) {
    let versions = f.versions;
    for (let v = 0; v < f.versions.length; v++) {
      const settled = settleList(f.versions[v], local);
      if (settled === f.versions[v]) continue;
      if (versions === f.versions) versions = f.versions.slice();
      versions[v] = settled;
    }
    if (versions === f.versions) continue;
    if (forks === c.forks) forks = { ...c.forks };
    forks[key] = { ...f, versions };
  }
  c.forks = forks;
}

/**
 * A chat read from its file on first use (see lib/storage). `_version` is the store version the
 * file was written at: migrations of what the file keeps would go here. There are none yet; those
 * so far only changed listed fields, which `migrate` does for every chat at launch.
 */
function reviveChat(c: Conversation, _version: number | undefined) {
  if (!Array.isArray(c.messages)) c.messages = [];
  settleChat(c);
}

/** The list with message `messageId` patched, or null when it isn't there. Looks from the end, where replies stream. */
function patchIn(list: Message[], messageId: string, fn: (m: Message) => Partial<Message>): Message[] | null {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].id !== messageId) continue;
    const next = list.slice();
    next[i] = { ...list[i], ...fn(list[i]) };
    return next;
  }
  return null;
}

export const useChats = create<ChatsState>()(
  persist(
    (set, get) => {
      const patchConversation = (id: string, fn: (c: Conversation) => Partial<Conversation>) =>
        set((s) => {
          const c = s.conversations[id];
          if (!c) return s;
          // A chat not loaded yet stays so through changes to what the chat list shows of it
          // (title, pin, archive); any other change reads it first (see lib/storage restub).
          const next = isStub(c) ? restub(c, fn(c)) : { ...c, ...fn(c) };
          return { conversations: { ...s.conversations, [id]: next } };
        });

      // A message in a version off screen still takes updates, as from a background job finishing.
      const patchMessage = (id: string, messageId: string, fn: (m: Message) => Partial<Message>) =>
        patchConversation(id, (c) => {
          const messages = patchIn(c.messages, messageId, fn);
          if (messages) return { messages };
          for (const [key, f] of Object.entries(c.forks ?? {})) {
            for (let v = 0; v < f.versions.length; v++) {
              const version = patchIn(f.versions[v], messageId, fn);
              if (!version) continue;
              const versions = f.versions.slice();
              versions[v] = version;
              return { forks: { ...c.forks, [key]: { ...f, versions } } };
            }
          }
          return {};
        });

      return {
        conversations: {},
        create: (endpointId, model, opts) => {
          const id = uid();
          const now = Date.now();
          set((s) => ({
            conversations: {
              ...s.conversations,
              [id]: {
                id,
                title: 'New chat',
                titled: false,
                createdAt: now,
                updatedAt: now,
                endpointId,
                model,
                backendId: opts?.backendId ?? 'local',
                ...(opts?.remote ? { remote: opts.remote } : {}),
                messages: [],
                ...(opts?.memory === false ? { memory: false as const } : {}),
                ...(opts?.projectId ? { projectId: opts.projectId } : {}),
                ...(opts?.scheduleId ? { scheduleId: opts.scheduleId } : {}),
                ...(opts?.task ? { task: opts.task } : {}),
                ...(opts?.agent ? { agent: opts.agent } : {}),
                ...(opts?.orchestratorId ? { orchestratorId: opts.orchestratorId } : {}),
                // A new chat can start in a permission mode picked before it existed (the Opening screen).
                ...(opts?.mode && opts.mode !== 'accept' ? { mode: opts.mode } : {}),
              },
            },
          }));
          return id;
        },
        remove: (id) => {
          const c = get().conversations[id];
          if (!c) return;
          try { removeRemoteCache(id); } catch {}
          imagesOf([...allMessages(c), ...(c.queue ?? []).map((q) => ({ content: q.attachments }))]).forEach(deleteAttachment);
          if (!c.projectId && !c.workspace) {
            try {
              chatWorkspace(id).remove();
            } catch {
              // The files stay behind; Settings → Agent → Workspace files can still delete them.
            }
          }
          set((s) => {
            const { [id]: _, ...rest } = s.conversations;
            return { conversations: rest };
          });
        },
        rename: (id, title, titled = true) => patchConversation(id, () => ({ title, titled })),
        markReplyUnread: (id) => {
          if (chatInFront(id)) return;
          const c = get().conversations[id];
          if (c && !c.unread) patchConversation(id, () => ({ unread: true }));
        },
        markRead: (id) => {
          if (get().conversations[id]?.unread) patchConversation(id, () => ({ unread: undefined }));
        },
        setModel: (id, endpointId, model, orchestratorId) => patchConversation(id, (c) =>
          c.backendId && c.backendId !== 'local' ? {} : { endpointId, model, orchestratorId: orchestratorId ?? undefined }),
        setRemoteModel: (id, model) => patchConversation(id, (c) =>
          c.backendId && c.backendId !== 'local' ? { model } : {}),
        setRemote: (id, patch) => patchConversation(id, (c) => ({ remote: { ...c.remote!, ...patch } })),
        setPinned: (id, pinned) => patchConversation(id, () => ({ pinnedAt: pinned ? Date.now() : undefined })),
        setSync: (id, sync) => patchConversation(id, () => ({ sync })),
        setRunsOn: (id, runsOn) => patchConversation(id, () => ({ runsOn })),
        setArchived: (id, archived) =>
          patchConversation(id, (c) => ({
            archivedAt: archived ? Date.now() : undefined,
            pinnedAt: archived ? undefined : c.pinnedAt,
          })),
        moveTo: (id, projectId) =>
          patchConversation(id, () => ({ projectId, workspace: undefined, observed: undefined, memoryBase: undefined })),
        addMessage: (id, message) => {
          const messageId = uid();
          const now = Date.now();
          patchConversation(id, (c) => ({
            updatedAt: now,
            messages: [...c.messages, { ...message, id: messageId, createdAt: now }],
          }));
          return messageId;
        },
        updateMessage: (id, messageId, patch) => patchMessage(id, messageId, () => patch),
        appendText: (id, messageId, text) => patchMessage(id, messageId, (m) => ({ content: withText(m.content, text) })),
        appendReasoning: (id, messageId, text) =>
          patchMessage(id, messageId, (m) => ({ content: withReasoning(m.content, text) })),
        appendStream: (id, messageId, { reasoning, text, drafts }) => {
          if (!reasoning && !text && !drafts?.length) return;
          patchMessage(id, messageId, (m) => {
            let content = m.content;
            if (reasoning) content = withReasoning(content, reasoning);
            if (text) content = withText(content, text);
            if (drafts?.length) content = withDrafts(content, drafts);
            return { content };
          });
        },
        finishThought: (id, messageId, ms) =>
          patchMessage(id, messageId, (m) => {
            const index = m.content.findLastIndex((p) => p.type === 'thought');
            if (index < 0) return {};
            return { content: m.content.map((p, i) => (i === index ? { ...p, ms } : p)) };
          }),
        patchTool: (id, messageId, toolId, patch) =>
          patchMessage(id, messageId, (m) => ({
            content: m.content.map((p) => (p.type === 'tool' && p.id === toolId ? { ...p, ...patch } : p)),
          })),
        putDrafts: (id, messageId, drafts) => patchMessage(id, messageId, (m) => ({ content: withDrafts(m.content, drafts) })),
        settleDrafts: (id, messageId, parts) =>
          patchMessage(id, messageId, (m) => {
            const first = m.content.findIndex(isDraft);
            if (first < 0) return { content: [...m.content, ...parts] };
            const before = m.content.slice(0, first);
            const after = m.content.slice(first).filter((p) => !isDraft(p));
            return { content: [...before, ...parts, ...after] };
          }),
        setCompressions: (id, compressions) => patchConversation(id, () => ({ compressions })),
        setNote: (id, key, note) => patchConversation(id, (c) => ({ notes: { ...c.notes, [key]: note } })),
        setQueue: (id, queue) => patchConversation(id, () => ({ queue: queue.length ? queue : undefined })),
        setMemoryBase: (id, memoryBase) => patchConversation(id, () => ({ memoryBase })),
        setSkillBase: (id, skillBase) => patchConversation(id, () => ({ skillBase })),
        setGoal: (id, goal) => patchConversation(id, () => ({ goal })),
        setMode: (id, mode) => patchConversation(id, () => ({ mode })),
        grantTool: (id, key) => patchConversation(id, (c) => ((c.grants ?? []).includes(key) ? {} : { grants: [...(c.grants ?? []), key] })),
        // Ending study mode remembers it was ended, so the model leaves it off until the user turns it on.
  setStudy: (id, study) => patchConversation(id, () => ({ study, studyOff: study ? undefined : true })),
        setTodos: (id, todos) => patchConversation(id, () => ({ todos: todos?.length ? todos : undefined })),
        observe: (id, entries) =>
          patchConversation(id, (c) => {
            const observed = { ...c.observed };
            for (const [path, sig] of Object.entries(entries)) {
              if (sig == null) delete observed[path];
              else observed[path] = sig;
            }
            return { observed };
          }),
        truncateFrom: (id, messageId) =>
          patchConversation(id, (c) => {
            const index = c.messages.findIndex((m) => m.id === messageId);
            if (index < 0) return {};
            // Images in the dropped messages are kept: regenerate only drops assistant replies.
            return { messages: c.messages.slice(0, index) };
          }),
        branch: (id, messageId, message, opts) => {
          const newId = uid();
          const now = Date.now();
          patchConversation(id, (c) => {
            const index = c.messages.findIndex((m) => m.id === messageId);
            if (index < 0) return {};
            const head = c.messages[index];
            const before = c.messages.slice(0, index);
            const added = { ...message, id: newId, createdAt: now };
            if (opts?.replace) {
              return { updatedAt: now, messages: [...before, head.fork ? { ...added, fork: head.fork } : added] };
            }
            const forkId = head.fork ?? uid();
            const fork = c.forks?.[forkId] ?? { versions: [[]], current: 0 };
            const old = c.messages.slice(index).map((m, i) => (i === 0 ? { ...m, fork: forkId } : m));
            const versions = [...fork.versions.map((v, i) => (i === fork.current ? old : v)), []];
            return {
              updatedAt: now,
              messages: [...before, { ...added, fork: forkId }],
              forks: { ...c.forks, [forkId]: { versions, current: versions.length - 1 } },
            };
          });
          return newId;
        },
        switchVersion: (id, forkId, to) =>
          patchConversation(id, (c) => {
            const fork = c.forks?.[forkId];
            const index = c.messages.findIndex((m) => m.fork === forkId);
            if (!fork || index < 0 || to === fork.current || !fork.versions[to]?.length) return {};
            const versions = fork.versions.map((v, i) => (i === fork.current ? c.messages.slice(index) : i === to ? [] : v));
            return {
              messages: [...c.messages.slice(0, index), ...fork.versions[to]],
              forks: { ...c.forks, [forkId]: { versions, current: to } },
            };
          }),
        insert: (conversation) =>
          set((s) => ({ conversations: { ...s.conversations, [conversation.id]: conversation } })),
      };
    },
    {
      name: 'chats',
      // A file per chat, so saving while a reply streams writes that chat rather than every one,
      // and launching reads only the chat list: each chat's file is read when first used.
      storage: splitJsonFileStorage('conversations', {
        heavy: HEAVY,
        summarize: (c: Conversation) => summarize(c.messages),
        outdated: oversizedSummary,
        revive: reviveChat,
        // While a reply streams, a save writes just that reply.
        tail: { field: 'messages', live: (m: Message) => m.status === 'streaming' },
      }),
      partialize: (s) => ({ conversations: s.conversations }),
      version: 3,
      // v0 chats all worked in one shared workspace; they keep it, while new chats get their own.
      migrate: (persisted, version) => {
        const state = persisted as Pick<ChatsState, 'conversations'>;
        if (version < 1) for (const c of Object.values(state?.conversations ?? {})) c.workspace = 'shared';
        if (version < 2) for (const c of Object.values(state?.conversations ?? {})) c.backendId = 'local';
        // v2 chats kept plan mode in `plan`; it became one field with the other permission modes.
        if (version < 3)
          for (const c of Object.values(state?.conversations ?? {})) {
            const legacy = c as Conversation & { plan?: unknown };
            if (legacy.plan) c.mode = 'plan';
            delete legacy.plan;
          }
        return state;
      },
      // A reply, tool call or background job that was running when the app was killed can never finish,
      // and messages meant to steer it wait in the queue like any other.
      merge: (persisted, current) => {
        const conversations = (persisted as Pick<ChatsState, 'conversations'>)?.conversations ?? {};
        for (const c of Object.values(conversations)) {
          c.backendId ??= 'local';
          // A chat file saved before permission modes: plan mode lived in `plan`.
          const legacy = c as Conversation & { plan?: unknown };
          if (legacy.plan) {
            c.mode ??= 'plan';
            delete legacy.plan;
          }
          if (c.queue?.some((q) => 'steer' in q)) c.queue = c.queue.map(({ steer: _, ...q }) => q);
          // A reply cut off at the end of the chat is picked up again once the app is up, unless it
          // was already being picked up: the reply itself may be what keeps getting the app killed.
          if (isStub(c)) {
            // Not read yet: the chat list says so, and the chat is settled once read (reviveChat).
            if (stubSummary<ChatSummary>(c)?.r && c.backendId === 'local') cutOffAtLaunch.add(c.id);
            continue;
          }
          const last = c.messages[c.messages.length - 1];
          if (last?.role === 'assistant' && last.status === 'streaming' && c.backendId === 'local' && !last.autoResumed) {
            cutOffAtLaunch.add(c.id);
          }
          settleChat(c);
        }
        return { ...current, conversations };
      },
    }
  )
);

tellOwner('chat', useChats.getState(), CHAT_ACTIONS);
mirror('chats', useChats, { wire: chatWire(HEAVY, isWorking) });

export { interruptContent };

export function messageText(message: Pick<Message, 'content'>) {
  return message.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
}

// ---- reading chats without loading them ---------------------------------------------------------

/**
 * The chat list's summary of a chat whose file hasn't been read (see lib/chatIndex), or undefined
 * once it has: then its messages cost nothing to use. Code over every chat goes by this, so it
 * doesn't read every chat file.
 */
export function unloadedSummary(c: object): ChatSummary | undefined {
  return isStub(c) && !stubLoaded(c) ? (stubSummary<ChatSummary>(c) ?? { n: 0 }) : undefined;
}

/** How many messages the chat has, without loading it. */
export function messageCount(c: Pick<Conversation, 'messages'>): number {
  return unloadedSummary(c)?.n ?? c.messages.length;
}

/** The first line of the last message the user sent, without loading the chat. */
export function chatPreview(c: Pick<Conversation, 'messages'>): string {
  const s = unloadedSummary(c);
  return s ? (s.p ?? '') : previewOf(c.messages);
}

/**
 * Whether a reply is being written in the chat. Only its last message can be (a steered reply ends
 * before the next starts). A built-in reply a chat not loaded yet was writing was cut off when the
 * app closed (it's settled as the chat is read); a remote one goes on. In the web version the
 * summary is the desktop app's current one.
 */
export function isWorking(c: Pick<Conversation, 'messages' | 'backendId'>) {
  const s = unloadedSummary(c);
  if (s) return !!s.w && (isWebClient() || (c.backendId ?? 'local') !== 'local');
  return c.messages[c.messages.length - 1]?.status === 'streaming';
}

/** What the reply being written in the chat waits on the user for, if anything (see isWorking, waitingOn). */
export function chatWaiting(c: Pick<Conversation, 'messages' | 'backendId'>): Waiting | undefined {
  if (!isWorking(c)) return undefined;
  const s = unloadedSummary(c);
  return s ? s.q : waitingOn(c.messages);
}

// Reading chats in the background takes turns with the UI: this long at a time.
const HYDRATE_SLICE_MS = 8;

const later: (fn: () => void) => () => void =
  typeof requestIdleCallback === 'function'
    ? (fn) => {
        const handle = requestIdleCallback(fn, { timeout: 250 });
        return () => cancelIdleCallback(handle);
      }
    : (fn) => {
        const handle = setTimeout(fn, 0);
        return () => clearTimeout(handle);
      };

/**
 * Reads every chat not loaded yet, a few at a time while the app is idle, for features that look
 * through all of them (search). `onProgress` runs after each batch, so results can come in as
 * chats do, and `onDone` once all are read. The chats stay in memory until the returned function
 * is called, which also stops it.
 */
export function hydrateChats({ onProgress, onDone }: { onProgress?: () => void; onDone?: () => void } = {}): () => void {
  let cancel: (() => void) | null = null;
  const release = holdLoaded('chats');
  const step = () => {
    const started = Date.now();
    let read = false;
    let more = false;
    for (const c of Object.values(useChats.getState().conversations)) {
      if (!isStub(c) || stubLoaded(c)) continue;
      if (read && Date.now() - started > HYDRATE_SLICE_MS) {
        more = true;
        break;
      }
      loadStub(c);
      read = true;
    }
    if (read) onProgress?.();
    if (more) cancel = later(step);
    else {
      cancel = null;
      onDone?.();
    }
  };
  cancel = later(step);
  return () => {
    cancel?.();
    cancel = null;
    release();
  };
}

/** Runs `look` with every chat read (see hydrateChats), for code that looks through all their messages. */
export async function withAllChats<T>(look: () => T): Promise<T> {
  let stop = () => {};
  try {
    await new Promise<void>((resolve) => (stop = hydrateChats({ onDone: resolve })));
    return look();
  } finally {
    stop();
  }
}

// Zustand reads the snapshot several times per render. Cache by immutable input,
// and don't inspect unrelated message counts for a single project's list.
function chatListSelector(projectId?: string) {
  let previous: Record<string, Conversation> | undefined;
  let result: unknown[] = [];
  return ({ conversations }: { conversations: Record<string, Conversation> }) => {
    if (previous === conversations) return result;
    // Compare in order rather than using useShallow, which builds two Maps of all ten
    // fields of every chat on every token. Reuse the signature until a field changes.
    let i = 0;
    let next: unknown[] | undefined;
    const field = (value: unknown) => {
      if (!next && !Object.is(result[i], value)) next = result.slice(0, i);
      next?.push(value);
      i++;
    };
    for (const c of Object.values(conversations)) {
      if (projectId && c.projectId !== projectId) continue;
      field(c.id);
      field(c.title);
      field(c.updatedAt);
      field(c.pinnedAt);
      field(c.archivedAt);
      field(c.projectId);
      field(c.unread);
      field(c.sync?.off);
      field(messageCount(c));
      // Waiting can change without a new message or timestamp.
      field(isWorking(c) ? chatWaiting(c) ?? 'working' : undefined);
    }
    if (next) result = next;
    else if (i !== result.length) result = result.slice(0, i);
    previous = conversations;
    return result;
  };
}

/**
 * Every conversation, for lists of chats. It changes when a chat comes or goes or what lists show
 * of it does (title, times, pins, project, syncing, message count, whether it's working), not with every
 * token a reply streams.
 */
export function useChatList(projectId?: string): Record<string, Conversation> {
  const select = useMemo(() => chatListSelector(projectId), [projectId]);
  const signature = useChats(select);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => useChats.getState().conversations, [signature, projectId]);
}
