import { useChats } from '@/store/chats';
import { noHold } from './devices/timers';
import type { ToolOutcome } from './tools';
import { observeWrites } from './tools/observe';
import { workspaceFilesChanged } from './workspace';

/**
 * Background jobs: scripts and shell commands the model started with `background: true`, and shell
 * commands that took too long to wait for (see runOrMove). They outlive the reply that started them
 * (not an app restart), and the model collects their results with job_output. Each job also updates
 * the tool row that started it.
 *
 * While a reply is being written, its context note says how the jobs stand. Once it's over, the chat
 * is told when a job ends and, now and then, that one is still running (see takeJobNews).
 */

export type JobStatus = 'running' | 'done' | 'error' | 'killed';

/** What a running command wrote last, and how long ago. */
export type JobPeek = { stdout: string; stderr: string; quietMs: number };

export type Job = {
  id: string;
  conversationId: string;
  messageId: string;
  toolId: string;
  tool: string;
  label: string;
  status: JobStatus;
  startedAt: number;
  finishedAt?: number;
  outcome?: ToolOutcome;
  /** Whether the model has read the result with job_output. */
  collected: boolean;
  /** When the job was first seen collected (see prune). */
  collectedAt?: number;
  controller: AbortController;
  done: Promise<void>;
  /** Called once when the job finishes; see waitForJob. */
  waiters: Set<() => void>;
  /** Looks at what it has written so far, where that's possible. */
  peek?: () => Promise<JobPeek | null>;
  /** What the last look found: the end of its output, and when it last wrote anything. */
  latest?: { text: string; wroteAt: number };
  /** How old it is when the chat is next told it's still running. */
  remindAt: number;
  /** Whether the chat knows it has gone quiet, or how it ended. */
  toldQuiet?: boolean;
  toldEnd?: boolean;
};

const MAX_RUNNING = 4;
const jobs = new Map<string, Job>();

// Collected jobs that finished this long ago drop out of the chat's job list (see jobsOf).
const STALE_MS = 30 * 60_000;

const MINUTE = 60_000;
/** A command silent for this long may be stuck; the chat is told once. */
const QUIET_MS = 5 * MINUTE;
const TICK_MS = 15_000;

/** When a job of this age is next worth a word: at 5, 10 and 20 minutes, then every 30. */
export function nextReminder(age: number) {
  const early = [5, 10, 20].find((m) => m * MINUTE > age);
  return early ? early * MINUTE : (20 + 30 * (Math.floor((age / MINUTE - 20) / 30) + 1)) * MINUTE;
}

/**
 * Forgets finished jobs, with their output, once the model has collected them and they have been
 * out of the job list for a while; until then job_output can still read them again.
 */
function prune() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.status === 'running' || !job.collected) continue;
    // job_output and job_kill mark a job collected; it's timed from when that's first seen here.
    job.collectedAt ??= now;
    if ((job.finishedAt ?? Infinity) < now - STALE_MS && job.collectedAt < now - STALE_MS) jobs.delete(id);
  }
}

function newId() {
  for (;;) {
    const id = `j${Math.random().toString(36).slice(2, 6)}`;
    if (!jobs.has(id)) return id;
  }
}

export function runningJobs() {
  prune();
  return [...jobs.values()].filter((j) => j.status === 'running').length;
}

type JobOptions = {
  conversationId: string;
  messageId: string;
  toolId: string;
  tool: string;
  label: string;
  run: (signal: AbortSignal, jobId: string) => Promise<ToolOutcome>;
  peek?: Job['peek'];
};

/**
 * Starts `run` detached and returns the job; throws when too many are running. `moved`: it was
 * running already (see runOrMove), so there's nothing to refuse.
 */
export function startJob(opts: JobOptions, moved?: { controller: AbortController; startedAt: number }) {
  if (!moved && runningJobs() >= MAX_RUNNING) {
    throw new Error(`${MAX_RUNNING} background jobs are already running. Wait for one with job_output, or stop one with job_kill.`);
  }
  const controller = moved?.controller ?? new AbortController();
  const id = newId();
  const job: Job = {
    id,
    conversationId: opts.conversationId,
    messageId: opts.messageId,
    toolId: opts.toolId,
    tool: opts.tool,
    label: opts.label,
    status: 'running',
    startedAt: moved?.startedAt ?? Date.now(),
    collected: false,
    controller,
    done: Promise.resolve(),
    waiters: new Set(),
    peek: opts.peek,
    remindAt: nextReminder(0),
  };
  jobs.set(id, job);
  useChats.getState().patchTool(opts.conversationId, opts.messageId, opts.toolId, { background: { job: id, status: 'running' } });
  job.done = opts
    .run(controller.signal, id)
    .catch((e): ToolOutcome => ({ output: e instanceof Error ? e.message : String(e), isError: true }))
    .then((outcome) => {
      job.outcome = outcome;
      job.finishedAt = Date.now();
      if (job.status === 'running') job.status = outcome.isError ? 'error' : 'done';
      if (!outcome.isError) observeWrites(job.conversationId, job.tool, outcome.files);
      // Scripts and commands write files.
      workspaceFilesChanged();
      useChats.getState().patchTool(job.conversationId, job.messageId, job.toolId, {
        background: { job: id, status: job.status, output: outcome.output },
        ...(outcome.files?.length ? { files: outcome.files } : {}),
      });
    })
    .finally(() => {
      const waiters = [...job.waiters];
      job.waiters.clear();
      for (const wake of waiters) wake();
      announce(job.conversationId);
    });
  watch();
  return job;
}

/**
 * Runs a command and waits for it, but no longer than `ms`: one still going then becomes a
 * background job, untouched, and the caller goes on. `signal` stops it only until then; afterwards
 * it's stopped like any job.
 */
export async function runOrMove(opts: JobOptions, ms: number, signal: AbortSignal): Promise<{ outcome: ToolOutcome } | { job: Job }> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop);
  const startedAt = Date.now();
  const running = opts.run(controller.signal, '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([running, new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)))]);
    // Being stopped, it's waited for to its end.
    if (outcome || signal.aborted) return { outcome: outcome ?? (await running) };
    const job = startJob({ ...opts, run: () => running }, { controller, startedAt });
    await look(job);
    return { job };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

// ---- Keeping an eye on them ------------------------------------------------------------------

/** Looks at what a running job has written so far; a look that fails leaves what the last one found. */
export async function look(job: Job) {
  if (job.status !== 'running' || !job.peek) return;
  const peek = await job.peek().catch(() => null);
  if (!peek) return;
  const { stdout, stderr } = peek;
  job.latest = {
    text: [stdout.trim(), stderr.trim() && `[stderr]\n${stderr.trim()}`].filter(Boolean).join('\n\n'),
    wroteAt: Date.now() - peek.quietMs,
  };
  // It wrote again since. (Told a little early, as in markTold, it's still the same silence.)
  if (peek.quietMs < QUIET_MS - MINUTE) job.toldQuiet = false;
}

const isQuiet = (job: Job, now: number) => !!job.latest && now - job.latest.wroteAt >= QUIET_MS;

/** Whether there's something about the job the chat hasn't been told. */
function hasNews(job: Job, now: number) {
  if (job.status === 'running') return now - job.startedAt >= job.remindAt || (isQuiet(job, now) && !job.toldQuiet);
  // One that was stopped was stopped by the model or the user.
  return job.status !== 'killed' && !job.collected && !job.toldEnd;
}

/** The model has been told how these jobs stand, in the context note or a message. */
export function markTold(told: Job[]) {
  const now = Date.now();
  for (const job of told) {
    job.remindAt = nextReminder(now - job.startedAt);
    // Nearly there counts: the 5-minute reminder says how long it has been silent, and needs no second one.
    if (isQuiet(job, now + MINUTE)) job.toldQuiet = true;
    if (job.status !== 'running') job.toldEnd = true;
  }
}

let listener: (conversationId: string) => void = () => {};
/** Set by lib/chat: called when a chat has news of a job. It stays news until it's taken or told. */
export const onJobNews = (fn: typeof listener) => void (listener = fn);

function announce(conversationId: string) {
  const now = Date.now();
  if ([...jobs.values()].some((j) => j.conversationId === conversationId && hasNews(j, now))) listener(conversationId);
}

let ticking: ReturnType<typeof setInterval> | null = null;

/** Looks in on the jobs while any is running, or has ended without its chat knowing. */
function watch() {
  ticking ??= noHold(setInterval(() => void tick(), TICK_MS));
}

async function tick() {
  const now = Date.now();
  const open = [...jobs.values()].filter((j) => j.status === 'running' || hasNews(j, now));
  if (!open.length) {
    if (ticking) clearInterval(ticking);
    ticking = null;
    return;
  }
  await Promise.all(open.map(look));
  for (const id of new Set(open.map((j) => j.conversationId))) announce(id);
}

export const hasRunningJobs = (conversationId: string) =>
  [...jobs.values()].some((j) => j.conversationId === conversationId && j.status === 'running');

const NEWS_CHARS = 4000;
const lastOf = (text: string) => (text.length > NEWS_CHARS ? `…${text.slice(-NEWS_CHARS)}` : text);
/** In a fence longer than any in the text. */
function fenced(text: string) {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${fence}\n${text.replace(/\r\n/g, '\n')}\n${fence}`;
}

/**
 * The message that tells a chat whose reply is over what became of its jobs, or null when there's
 * nothing new. `current` says whether a job's reply is still part of the chat.
 */
export function takeJobNews(conversationId: string, current: (messageId: string) => boolean = () => true): string | null {
  const now = Date.now();
  const news = [...jobs.values()].filter((j) => j.conversationId === conversationId && current(j.messageId) && hasNews(j, now));
  if (!news.length) return null;
  const parts = news.map((job) => {
    const output = job.outcome?.output ?? job.latest?.text ?? '';
    // Read whole here, there's nothing left to collect.
    if (job.outcome && output.length <= NEWS_CHARS) job.collected = true;
    const cut = output.length > NEWS_CHARS;
    const heading = job.outcome ? (cut ? `The end of its output (job_output has it all):` : 'Its output:') : 'Its latest output:';
    return `## ${describeJob(job)}\n\n${output ? `${heading}\n\n${fenced(lastOf(output))}` : job.outcome || job.latest ? 'No output.' : 'Its output shows once it ends.'}`;
  });
  markTold(news);
  return [
    '[Background job update. The app sends this, not the user.]',
    ...parts,
    news.some((j) => j.status !== 'running')
      ? 'Carry on with what was waiting for this. If nothing was, say briefly how it ended.'
      : 'It is still running, so nothing may need doing. If its output shows it is stuck, stop it with job_kill; otherwise say so in one short line and end your turn. You are told when it ends.',
  ].join('\n\n');
}

export function getJob(id: string) {
  return jobs.get(id);
}

export function killJob(id: string) {
  const job = jobs.get(id);
  if (!job || job.status !== 'running') return false;
  job.status = 'killed';
  job.controller.abort();
  // Shown as stopped at once; its output, if any, follows once the process has gone.
  useChats.getState().patchTool(job.conversationId, job.messageId, job.toolId, { background: { job: id, status: 'killed' } });
  return true;
}

/** Kills every job still running in the chat (the user stopped its reply); returns how many. */
export function killChatJobs(conversationId: string) {
  let killed = 0;
  for (const job of jobs.values()) {
    if (job.conversationId === conversationId && killJob(job.id)) killed++;
  }
  return killed;
}

/** Resolves when the job finishes, or after `ms`, or when `signal` aborts. */
export function waitForJob(job: Job, ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    // Whichever comes first lets go of the others, so waits that time out don't pile up on a long job.
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      job.waiters.delete(stop);
      resolve();
    };
    const timer = setTimeout(stop, ms);
    signal.addEventListener('abort', stop);
    if (job.status !== 'running' && job.finishedAt != null) stop();
    else job.waiters.add(stop);
  });
}

function age(ms: number) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

export function describeJob(job: Job) {
  const now = Date.now();
  const state =
    job.status === 'running'
      ? `running for ${age(now - job.startedAt)}${job.latest && now - job.latest.wroteAt >= MINUTE ? `, no output for ${age(now - job.latest.wroteAt)}` : ''}`
      : `${job.status} after ${age((job.finishedAt ?? now) - job.startedAt)}, ${age(now - (job.finishedAt ?? now))} ago${job.collected ? '' : ', not collected yet'}`;
  return `${job.id} ${job.tool} "${job.label}": ${state}`;
}

/** Jobs started in a chat, newest first. Collected jobs that finished long ago are left out. */
export function jobsOf(conversationId: string) {
  prune();
  const stale = Date.now() - STALE_MS;
  return [...jobs.values()]
    .filter((j) => j.conversationId === conversationId && !(j.collected && (j.finishedAt ?? Infinity) < stale))
    .sort((a, b) => b.startedAt - a.startedAt);
}
