import type { AgentEventKind } from './core';

/** What each kind of event is called in the text a run starts with (see wokeText in ./prompt). */
export const TASK: Record<AgentEventKind, string> = {
  check: 'Check-in',
  manual: 'Check-in on request',
  brief: 'Morning brief',
  followup: 'Follow-up',
  clanker: 'In Clanker',
  message: 'WhatsApp',
  answer: 'Answer from the user',
};

export type WokePart = { kind: AgentEventKind; text: string };

const BARE: AgentEventKind[] = ['check', 'manual', 'brief'];
const KINDS = Object.keys(TASK) as AgentEventKind[];

/** Reads wokeText back into what it was made of. Text that isn't one of its own gives nothing. */
export function wokeParts(text: string): WokePart[] {
  const parts: WokePart[] = [];
  for (const line of text.split('\n')) {
    const kind = KINDS.find((k) => (BARE.includes(k) ? line === TASK[k] : line.startsWith(`${TASK[k]}: `)));
    if (kind) parts.push({ kind, text: BARE.includes(kind) ? '' : line.slice(TASK[kind].length + 2) });
    else if (parts.length) parts[parts.length - 1].text += `\n${line}`;
  }
  return parts.map((p) => ({ ...p, text: p.text.trim() }));
}

/** WhatsApp writes who is mentioned as a bare number, which tells nobody anything. */
const unnumbered = (text: string) => text.replace(/@\d{7,}\s*/g, '');

/**
 * The line above what the agent did or said: what it's called, what it's about, and the rest for
 * those who ask. A follow-up's text is the agent's note to itself, so it's only in the rest.
 */
export function wokeHeading(text: string): { kind: AgentEventKind; label: string; about?: string; detail?: string } {
  const all = wokeParts(text);
  // A check-in that came along with something else says nothing more.
  const told = all.filter((p) => p.kind !== 'check');
  const parts = told.length ? told : all.slice(0, 1);
  const [first] = parts;
  if (!first) {
    // Said by the app itself, as when the chat is set up.
    const own = text.trim();
    return own && own.length <= 40 && !own.includes('\n') ? { kind: 'check', label: own } : { kind: 'check', label: 'Background run', detail: own || undefined };
  }
  const top = first.text.split('\n')[0];
  const about = first.kind === 'followup' ? '' : first.kind === 'message' ? top.replace(/ \(group\)$/, '') : unnumbered(top);
  const more = parts.length > 1 ? `+${parts.length - 1} more` : '';
  // All of a single one that the line already shows needs no opening.
  const whole = parts.length === 1 && !first.text.includes('\n') && first.kind !== 'followup' && first.text.length <= 40;
  const detail = parts.length === 1 && first.kind === 'message'
    ? first.text.split('\n').slice(1).join('\n')
    : parts.length === 1
      ? first.text
      : parts.map((p) => (p.text ? `${TASK[p.kind]}: ${p.text}` : TASK[p.kind])).join('\n\n');
  return {
    kind: first.kind,
    label: first.kind === 'answer' ? 'Your answer' : TASK[first.kind],
    about: [about, more].filter(Boolean).join(' ') || undefined,
    detail: whole ? undefined : unnumbered(detail).trim() || undefined,
  };
}
