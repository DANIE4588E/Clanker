import { hostComputerUi } from '@/lib/computer/host';
import type { OrbActivity, OrbAsk, OrbCommand, OrbUi } from '@/lib/computer/types';
import { useAsks } from '@/store/asks';
import { useComputerSession } from '@/store/computer';

/**
 * What the orb shows (components/ComputerOrb), worked out in the page that drives the session and
 * published through the host, since the orb is a window of its own. The session store gives the
 * phase and caption; the live and voice drivers add what only they know (the user talking, the
 * model speaking or working, the microphone muted) through `orbSignal`.
 */

export type OrbSignals = {
  connecting: boolean;
  hearing: boolean;
  /** Writing down what the user said (voice). */
  thinking: boolean;
  speaking: boolean;
  acting: boolean;
  muted: boolean;
  said: string;
  heard: string;
};

const DEFAULTS: OrbSignals = { connecting: false, hearing: false, thinking: false, speaking: false, acting: false, muted: false, said: '', heard: '' };

let signals: OrbSignals = { ...DEFAULTS };
let active = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSent = '';
let unsubscribe: (() => void)[] = [];

const TITLES: Record<OrbActivity, string> = {
  starting: 'Connecting…',
  listening: 'Listening',
  hearing: 'Hearing you',
  thinking: 'Got it…',
  speaking: 'Speaking',
  acting: 'Working',
  working: 'Using the computer',
  waiting: 'Needs your OK',
  paused: 'Paused — you have control',
  muted: 'Microphone off',
};

function computerAsk(): OrbAsk | null {
  const ask = useAsks.getState().asks.find((a) => a.source === 'computer');
  if (!ask) return null;
  return { id: ask.id, title: ask.title, message: ask.message, choices: (ask.choices ?? []).map((c) => ({ label: c.label, value: c.value })) };
}

function compute(): OrbUi {
  const session = useComputerSession.getState();
  const ask = computerAsk();
  let activity: OrbActivity;
  if (ask || session.phase === 'awaiting_user') activity = 'waiting';
  else if (session.phase === 'paused_takeover') activity = 'paused';
  else if (session.phase === 'starting' || signals.connecting) activity = 'starting';
  else if (session.driver === 'shell') activity = 'working';
  else if (signals.thinking) activity = 'thinking';
  else if (signals.acting) activity = 'acting';
  else if (signals.speaking) activity = 'speaking';
  else if (signals.muted) activity = 'muted';
  else if (signals.hearing) activity = 'hearing';
  else activity = 'listening';
  return {
    driver: session.driver,
    activity,
    title: TITLES[activity],
    said: signals.said,
    heard: signals.heard,
    muted: signals.muted,
    ask,
  };
}

function schedule() {
  if (!active || timer) return;
  timer = setTimeout(flush, 80);
}

function flush() {
  timer = null;
  if (!active) return;
  const ui = compute();
  const key = JSON.stringify(ui);
  if (key === lastSent) return;
  lastSent = key;
  void hostComputerUi(ui).catch(() => {
    // Sent again with the next change; the orb keeps its last picture meanwhile.
    lastSent = '';
  });
}

/** Starts publishing for a new session (after the host is armed, which clears the last one's). */
export function startOrb() {
  stopOrb();
  active = true;
  signals = { ...DEFAULTS };
  lastSent = '';
  unsubscribe = [useComputerSession.subscribe(schedule), useAsks.subscribe(schedule)];
  schedule();
}

export function stopOrb() {
  active = false;
  if (timer) clearTimeout(timer);
  timer = null;
  unsubscribe.forEach((u) => u());
  unsubscribe = [];
}

/** Live mode's part of the picture. Only changes are published. */
export function orbSignal(patch: Partial<OrbSignals>) {
  let changed = false;
  for (const key of Object.keys(patch) as (keyof OrbSignals)[]) {
    if (patch[key] !== undefined && signals[key] !== patch[key]) changed = true;
  }
  if (!changed) return;
  signals = { ...signals, ...patch };
  schedule();
}

/** Whether the user muted the microphone from the orb (live mode stops sending audio). */
export const orbMuted = () => signals.muted;

/** A command the orb sent through the host. */
export function handleOrbCommand(command: Partial<OrbCommand> & { cmd?: string }) {
  if (command.cmd === 'mute') {
    orbSignal({ muted: !!command.value, hearing: false });
  } else if (command.cmd === 'answer' && typeof command.id === 'string' && typeof command.value === 'string') {
    if (useAsks.getState().asks.some((a) => a.id === command.id)) useAsks.getState().answer(command.id, command.value);
  }
}
