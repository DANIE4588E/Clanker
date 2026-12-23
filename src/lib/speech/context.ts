import { projectOf } from '@/lib/projects';
import { skillsFor } from '@/lib/skills';
import { currentMemories } from '@/lib/memory';
import { messageText, useChats } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { formatSpeechPrompt, technicalTerms } from './text';

export type SpeechContextOptions = {
  conversationId?: string | null;
  /** What is already typed in the composer: the best hint for what comes next. */
  draft?: string;
  /** Extra word list (the user's custom vocabulary); defaults to the setting. */
  vocabulary?: string[];
  /** Cap on the composed prompt. */
  maxChars?: number;
};

/**
 * Terms worth recognising for this dictation: the user's word list, the project, the chat's
 * skills and memories, recent user messages and the draft. Pure given the stores' current state.
 */
export function collectSpeechTerms(opts: SpeechContextOptions): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    for (const piece of raw.split(/[,\n;]+/)) {
      const t = piece.trim().replace(/^[^\w@#]+|[^\w@#]+$/g, '');
      if (t.length < 2 || t.length > 48) continue;
      const key = t.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      terms.push(t);
    }
  };

  const vocabulary = opts.vocabulary ?? useSettings.getState().voice.vocabulary;
  for (const v of vocabulary) add(v);

  const project = projectOf(opts.conversationId);
  if (project?.name) add(project.name);
  for (const skill of skillsFor(opts.conversationId)) add(skill.name);

  // The latest ones: there can be hundreds, and the draft and recent messages need room after them.
  for (const memory of currentMemories(opts.conversationId).slice(-60)) {
    for (const t of technicalTerms(memory.text, 6)) add(t);
  }

  const conv = opts.conversationId ? useChats.getState().conversations[opts.conversationId] : undefined;
  const messages = conv?.messages ?? [];
  let taken = 0;
  for (let i = messages.length - 1; i >= 0 && taken < 2; i--) {
    if (messages[i].role !== 'user') continue;
    for (const t of technicalTerms(messageText(messages[i]), 14)) add(t);
    taken++;
  }

  for (const t of technicalTerms(opts.draft ?? '', 30)) add(t);
  return terms.slice(0, 90);
}

/** The vocabulary prompt for engines that accept one (Whisper, and the optional polish pass). */
export function buildSpeechPrompt(opts: SpeechContextOptions): string {
  if (!useSettings.getState().voice.bias) return '';
  return formatSpeechPrompt(collectSpeechTerms(opts), opts.maxChars ?? 600);
}
