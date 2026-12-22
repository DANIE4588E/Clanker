import { messageText, useChats } from '@/store/chats';
import { answersOf } from './tools/questions';

/**
 * Passwords and one-time codes the agent types on the user's behalf, in the browser tab or on the
 * desktop. The rule they support: type what the user handed over, never something guessed, and keep
 * the value out of what is shown back to the chat.
 */

/** Whether `ch` is part of a word, so a match has to stand on its own. */
const wordly = (ch: string) => (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');

/** Whether `want` appears in `hay` on its own, rather than inside a longer run of letters or digits. */
function appears(hay: string, want: string) {
  let at = hay.indexOf(want);
  while (at >= 0) {
    const before = at === 0 ? '' : hay[at - 1];
    const after = at + want.length >= hay.length ? '' : hay[at + want.length];
    if (!wordly(before) && !wordly(after)) return true;
    at = hay.indexOf(want, at + 1);
  }
  return false;
}

/**
 * The user's own words from an ask_user call's report — only their words, never the question the
 * model wrote, or a guess it slipped into one is taken as something it was given. A report not in
 * the exact shape the app writes counts as nothing (see answersOf).
 */
function answered(output: string, input: Record<string, unknown> | undefined): string {
  const given = answersOf(output, input);
  if (!given) return '';
  return 'words' in given ? given.words : given.answers.join('\n');
}

/** The texts the user themselves wrote in this chat: their messages, and the answers to questions. */
function userWords(conversationId: string | null | undefined): string[] {
  const chat = conversationId ? useChats.getState().conversations[conversationId] : undefined;
  if (!chat) return [];
  const out: string[] = [];
  for (const m of chat.messages) {
    // Only what the user typed counts. The app also sends user messages whose text came from a model
    // or from itself: a goal nudge, subagent reports, a board card an agent wrote, a swarm brief. A
    // schedule's prompt is the user's own instruction, kept for it, so that one counts.
    if (m.role === 'user') {
      if (!m.auto || m.auto === 'schedule') out.push(messageText(m));
    }
    else
      for (const p of m.content) {
        if (p.type === 'tool' && p.name === 'ask_user' && typeof p.output === 'string') out.push(answered(p.output, p.input));
      }
  }
  return out;
}

/**
 * Whether the user wrote `text` themselves in this chat — in one of their messages, or as an answer
 * to a question. False when there is no chat to read (a session with no chat), or the text isn't
 * there: only what the user gave passes, never the page's own text or the model's replies.
 */
export function givenByUser(conversationId: string | null | undefined, text: string): boolean {
  const want = text.trim();
  if (!want) return true;
  return userWords(conversationId).some((hay) => appears(hay, want));
}

/**
 * Whether `ch` is part of a code the user gave — for the sites that split a one-time code into one
 * box per character, where the agent types a single character at a time. A code is a run of 4-8
 * letters or digits holding at least one digit, which is what those sites ask for.
 */
export function givenCodeChar(conversationId: string | null | undefined, ch: string): boolean {
  if (!ch) return false;
  return userWords(conversationId).some((hay) =>
    hay
      .split(/[^A-Za-z0-9]/)
      .some((run) => run.length >= 4 && run.length <= 8 && run.length > ch.length && /[0-9]/.test(run) && run.includes(ch))
  );
}

/** What to tell the model when it tried to type a secret the user never handed over. */
export const NOT_GIVEN =
  'The user never gave that text in this chat. Ask them for the password or code, or to fill the field in themselves — and don’t guess one.';
