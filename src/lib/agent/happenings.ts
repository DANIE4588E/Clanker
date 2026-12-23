import { useBoards } from '@/store/boards';
import { useChats } from '@/store/chats';
import { useSchedules } from '@/store/schedules';
import { useFlowHistory } from '@/store/workflows';
import type { Happening } from './core';

/**
 * What in Clanker the always-on agent hears about: schedules and workflows that failed, and cards
 * that reached Review. What it did itself is left out, or it would keep waking itself up.
 */

const clip = (text: string, max = 300) => (text.length > max ? `${text.slice(0, max)}…` : text);

const isAgents = (chatId: string | undefined) => !!chatId && !!useChats.getState().conversations[chatId]?.agent;

export function happenings(): Happening[] {
  const found: Happening[] = [];
  for (const s of Object.values(useSchedules.getState().schedules)) {
    const r = s.lastRun;
    if (r?.status !== 'error' || isAgents(r.chatId)) continue;
    // A schedule's workflow says for itself that it failed, when it ran here.
    if (r.runId && useFlowHistory.getState().runs[r.runId]) continue;
    found.push({ key: `s:${s.id}:${r.slot}`, text: `The schedule “${s.title}” failed: ${clip(r.error ?? 'no reason given')}` });
  }
  for (const r of Object.values(useFlowHistory.getState().runs)) {
    if ((r.status !== 'error' && r.status !== 'interrupted') || r.parent || isAgents(r.chatId)) continue;
    found.push({ key: `w:${r.id}`, text: `The workflow “${r.workflow.name}” ${r.status === 'error' ? 'failed' : 'was cut off'} (run ${r.id}): ${clip(r.error ?? 'no reason given')}` });
  }
  for (const [key, board] of Object.entries(useBoards.getState().boards)) {
    if (key.startsWith('chat:') && isAgents(key.slice('chat:'.length))) continue;
    for (const t of Object.values(board.tasks)) {
      if (t.column !== 'review' || isAgents(t.chatId)) continue;
      found.push({ key: `c:${key}:${t.id}`, text: `The task “${t.title}” is ready for review.${t.result ? ` Result: ${clip(t.result)}` : ''}` });
    }
  }
  return found;
}
