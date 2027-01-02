import { dueSlot, instantToWall, nextRun, wallToInstant, type When } from '../schedules/cron';

/**
 * The always-on agent's rules, apart from the app so the tests can run every case: what wakes it,
 * when it may run, and how its saved state changes. ./runner does the work, store/agent keeps it.
 *
 * It sleeps most of the time. What wakes it (a check-in, a follow-up it set itself, something that
 * happened in Clanker, the user's answer) goes into its inbox, and one worker takes what's waiting
 * as one run. A run ends with a message in the agent's chat, something for the user to approve, or
 * nothing at all.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type AgentEventKind = 'check' | 'manual' | 'brief' | 'followup' | 'clanker' | 'message' | 'answer';

export type AgentEvent = {
  id: string;
  kind: AgentEventKind;
  /** When it came in, or was due. */
  at: number;
  /** What happened, for the model and the list of runs. */
  text: string;
  /** An answer: the ask it answers. */
  askId?: string;
  /** A message: the WhatsApp chat it's in. */
  chat?: string;
  /** A message: said to the agent itself, rather than to the user. */
  talk?: true;
  /** The user asked for it, so active hours and the daily limit don't hold it back. */
  byUser?: true;
  /** Original owner messages, never the chat name, other participants or model arguments. */
  ownerWords?: string[];
  /** Private, single-use handoff from an owner-only WhatsApp turn. */
  ownerRequest?: true;
  handedOff?: true;
  /** A follow-up set by a run that had to ask: the run it wakes has to as well. */
  asks?: true;
  /** The run handling it now. */
  run?: string;
  /** Runs that failed with it. */
  attempts?: number;
  /** After a failure: not before then. */
  after?: number;
};

export type FollowUp = { id: string; at: number; text: string; createdAt: number; byUser?: true; asks?: true };

export type AskStatus = 'pending' | 'running' | 'done' | 'failed' | 'denied' | 'expired' | 'unsure';

/** Something a background run wants from the user: an action to allow, or a question. */
export type AgentAsk = {
  id: string;
  kind: 'approval' | 'question';
  at: number;
  runId: string;
  chatId: string;
  messageId?: string;
  /** An outside action requested over WhatsApp. Never resume the public run with its output. */
  requestedOn?: string;
  /** The saved call. Allowing it runs exactly this, once. */
  tool: string;
  input: Record<string, unknown>;
  title: string;
  reason?: string;
  status: AskStatus;
  answeredAt?: number;
  /** What came of it: the tool's output, or what the user said. */
  result?: string;
};

export type AgentRun = {
  id: string;
  at: number;
  endedAt?: number;
  status: 'running' | 'done' | 'error' | 'stopped';
  /** What woke it, in words. */
  woke: { kind: AgentEventKind; text: string }[];
  chatId?: string;
  deviceId: string;
  /** Counts toward the daily limit. */
  counted: boolean;
  /** It may act without the user's approval (see actsAlone). */
  free?: true;
  /** It did something that starting over could do twice. */
  acted?: true;
  error?: string;
  /** What it told the user, if anything. */
  message?: string;
  tokens?: number;
};

/** A message for the user that waits for the agent's chat to be free. */
export type Outgoing = { id: string; at: number; text: string; woke: string; model: string };

export type AgentConfig = {
  name: string;
  instructions: string;
  endpointId: string;
  model: string;
  /** The device it lives on. Only that one runs it. */
  runOn: string;
  paused: boolean;
  /** Hours between check-ins (0: none). */
  everyHours: number;
  /** Active hours, "HH:MM" in `timezone`. The same time twice means all day. */
  from: string;
  to: string;
  timezone: string;
  /** When the morning brief goes out, "HH:MM"; unset: there is none. */
  brief?: string;
  /** Background runs a day; 0 for no limit. */
  maxRuns: number;
  /** Rounds of tool calls a run. */
  maxSteps: number;
  /**
   * `whatsapp`: new messages wake it, and it answers them for the user or tells them. `talk`: people can talk
   * to it in WhatsApp chats (on unless turned off, see talks). Both are set in the WhatsApp plugin's permissions.
   */
  watch: { apps: boolean; clanker: boolean; whatsapp?: boolean; talk?: boolean };
};

/** What the agent has going on. Only the device it lives on changes it. */
export type AgentState = {
  threadId?: string;
  inbox: AgentEvent[];
  followUps: FollowUp[];
  asks: AgentAsk[];
  runs: AgentRun[];
  outbox: Outgoing[];
  lastCheck?: number;
  lastBrief?: number;
  /** Last successful discovery pass, independent of the short run history. */
  discovery?: { at: number; next: number };
  /** What was already wrong or in review in Clanker at the last look; unset: nothing looked at yet. */
  seen?: string[];
  /** How far it has heard WhatsApp messages (see noteMessages); unset: not listening yet. */
  heard?: number;
  /** Chats taken in further than `heard`, which waits for the slowest: the last message of each. */
  took?: Record<string, number>;
  /** The same as `heard` for what is said to the agent itself (see noteSpoken). */
  spoken?: number;
  /** Why it can't work now, for the user. */
  problem?: string;
  /** The last things it sent, so other devices can announce them. */
  said?: Said[];
  /** Its latest message: what devices on versions before `said` announce. */
  told?: { id: string; at: number; text: string };
};

/** Something it sent: a message to the user, or one to someone else on their behalf. */
export type Said = {
  id: string;
  at: number;
  text: string;
  /** For the notification, when it isn't a message to the user. */
  title?: string;
  /** The chat to open for it; unset: the agent's own. */
  chatId?: string;
};

export type Agent = {
  id: string;
  createdAt: number;
  config: AgentConfig;
  configAt: number;
  state: AgentState;
  stateAt: number;
};

export const CHECK_HOURS = [1, 2, 3, 4, 6, 12, 24] as const;
export const AGENT_DEFAULTS = {
  name: 'Clanker',
  instructions: '',
  paused: false,
  everyHours: 3,
  from: '08:00',
  to: '22:00',
  maxRuns: 0,
  maxSteps: 40,
  watch: { apps: true, clanker: true, whatsapp: true, talk: true },
} as const satisfies Partial<AgentConfig>;

export const MAX_INSTRUCTIONS = 8_000;
export const MAX_MESSAGE = 8_000;
export const MAX_FOLLOW_UPS = 20;
export const MAX_ASKS = 20;
export const MAX_ATTEMPTS = 2;
export const RETRY_MS = 5 * MIN;
export const ASK_EXPIRES_MS = 7 * DAY;
/** Clanker's events wait for things to settle, so several come as one run. */
export const SETTLE_MS = 2 * MIN;
/** People write in bursts, so messages wait for a short pause, but not for long. */
export const QUIET_MS = 8_000;
export const BURST_MS = 45_000;
/** Where the user wrote in the last few minutes, they're likely to answer themselves: they get longer. */
export const TALKING_MS = 5 * MIN;
export const TALKING_QUIET_MS = MIN;
export const TALKING_BURST_MS = 3 * MIN;
/** Someone talking to the agent itself is waiting for it, so it only makes sure they finished. */
export const TALK_QUIET_MS = 2_000;
export const TALK_BURST_MS = 10_000;
/** Older messages aren't answered any more (AUTO_MAX_AGE_MS in desktop/whatsapp/src/store.rs). */
const STALE_MS = 12 * HOUR;
export const KEEP_RUNS = 40;
export const KEEP_ASKS = 40;
const KEEP_SAID = 20;
const MAX_RESULT = 6_000;

/** Whether people can talk to it on WhatsApp. An agent from before there was a choice has none saved. */
export const talks = (c: Pick<AgentConfig, 'watch'>) => c.watch.talk !== false;

export const emptyState = (): AgentState => ({ inbox: [], followUps: [], asks: [], runs: [], outbox: [] });

/** Notes what was sent, for the other devices to announce. */
export const noteSaid = (s: AgentState, ...said: Said[]): AgentState => ({
  ...s,
  said: [...(s.said ?? []), ...said.map((x) => ({ ...x, text: x.text.slice(0, 400) }))].slice(-KEEP_SAID),
});

// ---- When ----------------------------------------------------------------------------------------

/** Minutes after midnight of "HH:MM", or null. */
export function minutesOf(time: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  const at = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? at : null;
}

/** How long the active hours last, in minutes. */
function activeSpan(c: Pick<AgentConfig, 'from' | 'to'>) {
  const span = ((minutesOf(c.to) ?? 0) - (minutesOf(c.from) ?? 0) + 1440) % 1440;
  return span || 1440;
}

export function inActiveHours(c: Pick<AgentConfig, 'from' | 'to' | 'timezone'>, now: number) {
  const wall = Math.floor(instantToWall(now, c.timezone) / MIN) % 1440;
  return (wall - (minutesOf(c.from) ?? 0) + 1440) % 1440 <= activeSpan(c);
}

/** The check-in times as a schedule: from the start of the active hours, every so often; null without any. */
export function checkTimes(c: Pick<AgentConfig, 'from' | 'to' | 'everyHours'>): When | null {
  if (!c.everyHours) return null;
  const start = minutesOf(c.from) ?? 0;
  const span = activeSpan(c);
  const hours = new Set<number>();
  for (let t = 0; t <= span && t < 1440; t += c.everyHours * 60) hours.add(Math.floor((start + t) / 60) % 24);
  return { cron: `${start % 60} ${[...hours].sort((a, b) => a - b).join(',')} * * *` };
}

const briefTime = (c: Pick<AgentConfig, 'brief'>): When | null => {
  const at = c.brief ? minutesOf(c.brief) : null;
  return at === null ? null : { cron: `${at % 60} ${Math.floor(at / 60)} * * *` };
};

/** When the current day began in the agent's time zone. */
export function dayStart(timezone: string, now: number) {
  return wallToInstant(Math.floor(instantToWall(now, timezone) / DAY) * DAY, timezone);
}

export const runsToday = (a: Pick<Agent, 'config' | 'state'>, now: number) => {
  const since = dayStart(a.config.timezone, now);
  return a.state.runs.filter((r) => r.counted && r.at >= since).length;
};

/** When it next looks by itself: a check-in, the brief or a follow-up. Null while paused or with nothing set. */
export function nextWake(a: Pick<Agent, 'config' | 'state'>, now: number): number | null {
  if (a.config.paused) return null;
  const times = [checkTimes(a.config), briefTime(a.config)].flatMap((w) => (w ? [nextRun(w, a.config.timezone, now)] : []));
  const all = [...times, ...a.state.followUps.map((f) => Math.max(f.at, now))].filter((t): t is number => t !== null);
  return all.length ? Math.min(...all) : null;
}

// ---- Inbox ---------------------------------------------------------------------------------------

const RESULT_CUT = '\n… (cut)';
export const clipResult = (text: string) => (text.length > MAX_RESULT ? text.slice(0, MAX_RESULT) + RESULT_CUT : text);

/** Puts what has come due into the inbox and drops what's out of date. The same object when nothing changed. */
export function collectDue(a: Agent, now: number, id: () => string): AgentState {
  const { config: c } = a;
  let s = a.state;
  const waiting = (kind: AgentEventKind) => s.inbox.some((e) => e.kind === kind && !e.run);

  if (s.asks.some((q) => q.status === 'pending' && now - q.at >= ASK_EXPIRES_MS)) {
    s = { ...s, asks: s.asks.map((q) => (q.status === 'pending' && now - q.at >= ASK_EXPIRES_MS ? { ...q, status: 'expired', answeredAt: now } : q)) };
  }
  if (c.paused) return s;

  const due = s.followUps.filter((f) => f.at <= now);
  if (due.length) {
    s = {
      ...s,
      followUps: s.followUps.filter((f) => f.at > now),
      inbox: [...s.inbox, ...due.map((f): AgentEvent => ({ id: id(), kind: 'followup', at: f.at, text: f.text, ...(f.byUser ? { byUser: true } : {}), ...(f.asks ? { asks: true } : {}) }))],
    };
  }

  const brief = briefTime(c);
  // One more than a few hours late is no morning brief any more.
  const briefSlot = brief && dueSlot(brief, c.timezone, Math.max(s.lastBrief ?? 0, a.createdAt), now, 4 * HOUR);
  if (briefSlot) {
    s = { ...s, lastBrief: briefSlot, ...(waiting('brief') ? {} : { inbox: [...s.inbox, { id: id(), kind: 'brief', at: briefSlot, text: 'Morning brief' }] }) };
  }

  const check = checkTimes(c);
  if (check && inActiveHours(c, now)) {
    // After waking late, a check-in that comes soon after the one it caught up is left out.
    const since = Math.max(a.createdAt, s.lastCheck ? s.lastCheck + (c.everyHours * HOUR) / 2 : 0);
    const slot = dueSlot(check, c.timezone, since, now, DAY);
    if (slot) s = { ...s, lastCheck: now, ...(waiting('check') ? {} : { inbox: [...s.inbox, { id: id(), kind: 'check', at: now, text: 'Check-in' }] }) };
  }
  return s;
}

/** What Clanker itself has to report, by a key that stays the same while it's the case. */
export type Happening = { key: string; text: string };

/** Notes new happenings. The first look only learns what's there, so turning this on isn't a flood of old news. */
export function noteHappenings(s: AgentState, found: Happening[] | null, now: number, id: () => string): AgentState {
  if (!found) return s.seen ? { ...s, seen: undefined } : s;
  const keys = found.map((h) => h.key);
  if (s.seen && s.seen.length === keys.length && keys.every((k) => s.seen!.includes(k))) return s;
  const fresh = s.seen ? found.filter((h) => !s.seen!.includes(h.key)) : [];
  return {
    ...s,
    seen: keys,
    ...(fresh.length ? { inbox: [...s.inbox, ...fresh.map((h): AgentEvent => ({ id: id(), kind: 'clanker', at: now, text: h.text }))] } : {}),
  };
}

export type HeardMessage = { seq: number; chat: string; chatName: string; group: boolean; senderName: string; fromMe?: boolean; byClanker?: boolean; at: number; text: string };
/** `userAt`: when the user last wrote in each chat. */
export type Heard = { seq: number; messages: HeardMessage[]; userAt?: Record<string, number> };

const clip = (t: string) => (t.length > 1000 ? `${t.slice(0, 1000)}…` : t);

/** An event for one chat's new messages. */
const messageEvent = (chat: string, list: HeardMessage[], now: number, id: () => string): AgentEvent => ({
  id: id(),
  kind: 'message',
  at: now,
  chat,
  text: `${list[0].chatName}${list[0].group ? ' (group)' : ''}\n${list.slice(-20).map((m) => `${m.fromMe ? 'The user' : m.senderName}: ${clip(m.text)}`).join('\n')}`,
});

function byChat(messages: HeardMessage[]) {
  const chats = new Map<string, HeardMessage[]>();
  for (const m of messages) chats.set(m.chat, [...(chats.get(m.chat) ?? []), m]);
  return chats;
}

/** Takes in what was said to the agent itself, by the user or anyone else: an event for each chat. */
export function noteSpoken(s: AgentState, heard: Heard, now: number, id: () => string): AgentState {
  if (s.spoken === undefined || heard.seq < s.spoken) return { ...s, spoken: heard.seq };
  if (!heard.messages.length) return s;
  const times = heard.messages.map((m) => m.at);
  if (Math.max(...times) + TALK_QUIET_MS > now && Math.min(...times) + TALK_BURST_MS > now) return s;
  const fresh = byChat(heard.messages.filter((m) => m.at + STALE_MS > now));
  return {
    ...s,
    spoken: heard.seq,
    inbox: [
      ...s.inbox,
      ...[...fresh].map(([chat, list]): AgentEvent => ({
        ...messageEvent(chat, list, now, id), talk: true,
        ...(list.some((m) => m.fromMe) ? { byUser: true } : {}),
        ...(list.every((m) => m.fromMe === true && m.byClanker === false && m.text.trim() && m.text.length <= 4000)
          ? { ownerWords: list.map((m) => m.text.split('\n[Link preview:')[0]) } : {}),
      })),
    ],
  };
}

/** Takes in the messages nobody answered yet: an event for each chat, once its messages have stopped coming. */
export function noteMessages(s: AgentState, heard: Heard, now: number, id: () => string): AgentState {
  // The first look, or after linking anew: only what comes from here on.
  if (s.heard === undefined || heard.seq < s.heard) return { ...s, heard: heard.seq, took: undefined };
  if (!heard.messages.length) return s;
  const chats = byChat(heard.messages.filter((m) => m.seq > (s.took?.[m.chat] ?? 0)));
  const ready = new Map<string, HeardMessage[]>();
  let waiting = Infinity;
  for (const [chat, list] of chats) {
    const talking = (heard.userAt?.[chat] ?? 0) + TALKING_MS > list[0].at;
    const last = Math.max(...list.map((m) => m.at));
    const first = Math.min(...list.map((m) => m.at));
    const paused = last + (talking ? TALKING_QUIET_MS : QUIET_MS) <= now || first + (talking ? TALKING_BURST_MS : BURST_MS) <= now;
    if (paused) ready.set(chat, list);
    else waiting = Math.min(waiting, list[0].seq);
  }
  if (!ready.size && waiting < Infinity) return s;
  // One chat that waits doesn't hold up the others, nor are those taken in twice.
  const took = { ...s.took };
  for (const [chat, list] of ready) took[chat] = list[list.length - 1].seq;
  const fresh = [...ready].map(([chat, list]) => [chat, list.filter((m) => m.at + STALE_MS > now)] as const).filter(([, list]) => list.length);
  return {
    ...s,
    heard: waiting < Infinity ? waiting - 1 : heard.seq,
    took: waiting < Infinity ? took : undefined,
    inbox: [...s.inbox, ...fresh.map(([chat, list]) => messageEvent(chat, list, now, id))],
  };
}

export type Batch = {
  events: AgentEvent[];
  counted: boolean;
  /** The run chat to go on in, when it's the answer to what a run asked. */
  chatId?: string;
  /** The WhatsApp chat it's about, when messages there woke it. */
  about?: string;
  /** They were said to the agent itself. */
  talk?: true;
};

/** What the next run takes on, or null when nothing may run now. */
export function nextBatch(a: Agent, now: number): Batch | null {
  const { config: c, state: s } = a;
  if (c.paused || s.inbox.some((e) => e.run)) return null;
  const free = s.inbox.filter((e) => !e.after || e.after <= now);

  // The user is likely waiting on these, so they go first, in the chat that asked.
  const owner = free.find((e) => e.kind === 'answer' && e.ownerRequest);
  if (owner) return { events: [owner], counted: false };
  const answer = free.find((e) => e.kind === 'answer');
  if (answer) {
    const chatOf = (e: AgentEvent) => s.asks.find((q) => q.id === e.askId)?.chatId;
    const chatId = chatOf(answer);
    return { events: free.filter((e) => e.kind === 'answer' && chatOf(e) === chatId), counted: false, ...(chatId ? { chatId } : {}) };
  }

  const active = inActiveHours(c, now);
  const under = !atLimit(a, now);
  const clanker = free.filter((e) => e.kind === 'clanker');
  const settled = clanker.every((e) => e.at + SETTLE_MS <= now);
  const ready = free.filter((e) => {
    if (e.byUser || e.kind === 'manual') return true;
    if (!under) return false;
    // The brief has a time of its own, which may be before the active hours.
    if (e.kind === 'brief') return true;
    // Active hours are for what it does unasked. Here someone is talking to it.
    if (e.talk) return true;
    return active && (e.kind !== 'clanker' || settled);
  });
  if (!ready.length) return null;
  // Someone is waiting, and what they wrote stays apart from everything else: a run for each chat.
  const message = ready.find((e) => e.talk && e.chat) ?? ready.find((e) => e.kind === 'message' && e.chat);
  if (message) {
    const events = ready.filter((e) => e.kind === 'message' && e.chat === message.chat);
    return { events, counted: !events.some((e) => e.byUser), about: message.chat, ...(message.talk ? { talk: true } : {}) };
  }
  return { events: ready, counted: !ready.some((e) => e.byUser || e.kind === 'manual') };
}

export const atLimit = (a: Agent, now: number) => a.config.maxRuns > 0 && runsToday(a, now) >= a.config.maxRuns;

// ---- Runs ----------------------------------------------------------------------------------------

/** What wakes it by its own schedule, rather than by what someone else wrote. */
const OWN_WAKES = new Set<AgentEventKind>(['check', 'manual', 'brief', 'followup', 'clanker']);

/**
 * Whether a run on these acts without asking: its check-ins and the like, and the user's answers to
 * what such a run asked. What others asked for over WhatsApp never does, nor what follows from it.
 */
export const actsAlone = (s: AgentState, events: AgentEvent[]) =>
  events.length > 0 &&
  events.every((e) => {
    if (OWN_WAKES.has(e.kind)) return !e.asks;
    const ask = e.kind === 'answer' && e.askId ? s.asks.find((q) => q.id === e.askId) : undefined;
    return !!ask && !ask.requestedOn && !!s.runs.find((r) => r.id === ask.runId)?.free;
  });

/** Rotate research within existing check-ins, not on every hourly poll or WhatsApp wake. */
export function discoveryFocus(s: AgentState, events: AgentEvent[], now: number) {
  if (!events.some((e) => e.kind === 'check' || e.kind === 'manual') ||
      events.some((e) => e.asks || e.ownerRequest || e.kind === 'answer' || e.kind === 'message')) return;
  if (!events.some((e) => e.kind === 'manual') && s.discovery && now - s.discovery.at < 6 * HOUR) return;
  return s.discovery?.next ?? 0;
}

export function beginRun(s: AgentState, batch: Batch, run: Pick<AgentRun, 'id' | 'at' | 'deviceId'>): AgentState {
  const ids = new Set(batch.events.map((e) => e.id));
  return {
    ...s,
    problem: undefined,
    ...(batch.events.some((e) => e.kind === 'check' || e.kind === 'manual') ? { lastCheck: run.at } : {}),
    inbox: s.inbox.map((e) => (ids.has(e.id) ? { ...e, run: run.id } : e)),
    runs: [
      { ...run, status: 'running', counted: batch.counted, ...(actsAlone(s, batch.events) ? { free: true as const } : {}), woke: batch.events.map((e) => ({ kind: e.kind, text: e.text.slice(0, 300) })) },
      ...s.runs,
    ],
  };
}

export type RunEnd = { error?: string; stopped?: 'user' | 'paused'; note?: string; tokens?: number };

/**
 * Ends a run. What it was handling is done with, unless it failed or was paused: then it starts
 * over, but not once it changed something outside its own folder, which could happen twice. After
 * failing twice it's given up on too; `lost` is what the user should hear about.
 */
export function finishRun(s: AgentState, runId: string, end: RunEnd, now: number): { state: AgentState; lost: AgentEvent[] } {
  const lost: AgentEvent[] = [];
  const again = !!end.error || end.stopped === 'paused';
  const acted = !!s.runs.find((r) => r.id === runId)?.acted;
  const inbox = s.inbox.flatMap((e): AgentEvent[] => {
    if (e.run !== runId) return [e];
    // Never replay a handoff or an action whose side effects may have started.
    if (!again || e.handedOff || e.ownerRequest) return [];
    const { run: _r, ...rest } = e;
    if (acted) {
      if (e.kind !== 'check' && e.kind !== 'clanker') lost.push(rest);
      return [];
    }
    if (!end.error) return [rest];
    const attempts = (e.attempts ?? 0) + 1;
    if (attempts < MAX_ATTEMPTS) return [{ ...rest, attempts, after: now + RETRY_MS }];
    // Another check-in comes by itself.
    if (e.kind !== 'check' && e.kind !== 'clanker') lost.push({ ...rest, attempts });
    return [];
  });
  const status = end.error ? 'error' : end.stopped ? 'stopped' : 'done';
  const run = s.runs.find((r) => r.id === runId);
  const focus = status === 'done' && run ? discoveryFocus(s, s.inbox.filter((e) => e.run === runId), run.at) : undefined;
  return {
    lost,
    state: {
      ...s,
      inbox,
      ...(focus !== undefined && run ? { discovery: { at: run.at, next: focus + 1 } } : {}),
      ...(end.error ? { problem: end.error } : {}),
      runs: s.runs.map((r) =>
        r.id === runId
          ? {
              ...r,
              status,
              endedAt: now,
              ...(end.error || end.note ? { error: end.error ?? end.note } : {}),
              ...(end.tokens ? { tokens: end.tokens } : {}),
            }
          : r
      ),
    },
  };
}

/** What closing the app cut short: runs start over, and an action that may have run isn't tried again. */
export function recover(s: AgentState, now: number, id: () => string): { state: AgentState; lost: AgentEvent[] } {
  let state = s;
  const lost: AgentEvent[] = [];
  for (const r of s.runs) {
    if (r.status !== 'running') continue;
    const ended = finishRun(state, r.id, { error: 'Clanker closed before the run finished.' }, now);
    // Not something for the user to fix.
    state = { ...ended.state, problem: undefined };
    lost.push(...ended.lost);
  }
  for (const q of s.asks) if (q.status === 'running') state = settleAsk(state, q.id, { status: 'unsure' }, now, id);
  return { state, lost };
}

/** Drops the oldest runs and answered asks. `dropped`: run chats nothing refers to any more. */
export function prune(s: AgentState): { state: AgentState; dropped: string[] } {
  const open = new Set(['pending', 'running']);
  const answered = s.asks.filter((q) => !open.has(q.status)).sort((a, b) => (b.answeredAt ?? b.at) - (a.answeredAt ?? a.at));
  const waiting = new Set(s.inbox.flatMap((e) => (e.askId ? [e.askId] : [])));
  const goes = new Set(answered.slice(KEEP_ASKS).filter((q) => !waiting.has(q.id)).map((q) => q.id));
  if (s.runs.length <= KEEP_RUNS && !goes.size) return { state: s, dropped: [] };
  const asks = goes.size ? s.asks.filter((q) => !goes.has(q.id)) : s.asks;
  const needed = new Set(asks.filter((q) => open.has(q.status) || waiting.has(q.id)).map((q) => q.chatId));
  const kept = s.runs.filter((r, i) => i < KEEP_RUNS || r.status === 'running');
  const used = new Set([...needed, ...kept.map((r) => r.chatId)]);
  const dropped = [...new Set(s.runs.flatMap((r) => (r.chatId && !used.has(r.chatId) ? [r.chatId] : [])))];
  return { state: { ...s, asks, runs: kept }, dropped };
}

// ---- Asks ----------------------------------------------------------------------------------------

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** An open ask for the very same call, so a run that asks again doesn't make a second one. */
export const sameAsk = (s: AgentState, tool: string, input: Record<string, unknown>) =>
  s.asks.find((q) => (q.status === 'pending' || q.status === 'running') && q.tool === tool && canonical(q.input) === canonical(input));

export const pendingAsks = (s: AgentState) => s.asks.filter((q) => q.status === 'pending');

const ANSWER: Partial<Record<AskStatus, (q: AgentAsk) => string>> = {
  done: (q) => (q.kind === 'question' ? `The user answered your question:\n${q.result}` : `The user approved this and it ran: ${q.title}\nResult:\n${q.result || '(no output)'}`),
  failed: (q) => `The user approved this, but it failed: ${q.title}\nError:\n${q.result}`,
  denied: (q) =>
    q.kind === 'question' ? `The user skipped your question: ${q.title}` : `The user declined this, so it did not run: ${q.title}${q.result ? `\nThey said: ${q.result}` : ''}`,
  unsure: (q) => `The user approved this, but Clanker closed while it ran, so it may or may not have happened: ${q.title}\nCheck by reading before you say or do anything about it. Don’t ask to run it again unless you confirmed it didn’t happen.`,
};

/** Records what came of an ask, and has the agent hear about it. */
export function settleAsk(s: AgentState, askId: string, to: { status: AskStatus; result?: string }, now: number, id: () => string): AgentState {
  const old = s.asks.find((q) => q.id === askId);
  if (!old) return s;
  const q: AgentAsk = { ...old, status: to.status, answeredAt: now, ...(to.result != null ? { result: clipResult(to.result) } : {}) };
  if (q.requestedOn) {
    // Private completion only: neither command output nor the owner's refusal goes back to the group.
    return { ...s, asks: s.asks.map((x) => (x.id === askId ? q : x)) };
  }
  const text = ANSWER[to.status]?.(q);
  return {
    ...s,
    asks: s.asks.map((x) => (x.id === askId ? q : x)),
    ...(text ? { inbox: [...s.inbox, { id: id(), kind: 'answer', at: now, text, askId }] } : {}),
  };
}

// ---- Two devices' copies ---------------------------------------------------------------------------

/** Settings from whichever changed last, and what's going on from the device that runs it: each by its own time. */
export function mergeAgents(a: Agent, b: Agent): Agent {
  const config = a.configAt >= b.configAt ? a : b;
  const state = a.stateAt >= b.stateAt ? a : b;
  if (config === state) return config;
  return { ...config, state: state.state, stateAt: state.stateAt };
}

/** A copy from another device, if it could be an agent. */
export function isAgent(v: any): v is Agent {
  const s = v?.state;
  const c = v?.config;
  return (
    typeof v?.id === 'string' &&
    [v.createdAt, v.configAt, v.stateAt].every(Number.isFinite) &&
    !!c && [c.name, c.instructions, c.endpointId, c.model, c.runOn, c.from, c.to, c.timezone].every((x) => typeof x === 'string') &&
    [c.everyHours, c.maxRuns, c.maxSteps].every(Number.isFinite) && !!c.watch && typeof c.watch === 'object' &&
    !!s && [s.inbox, s.followUps, s.asks, s.runs, s.outbox].every(Array.isArray)
  );
}
