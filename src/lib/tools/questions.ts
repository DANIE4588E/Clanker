/**
 * The questions of an ask_user call, cut out of its own input. Its own file because the answers are
 * read back elsewhere (lib/credentials), which must not pull in the whole tool loop for that.
 */

export type QuestionOption = { label: string; description?: string };

export type Question = { question: string; header?: string; options: QuestionOption[]; multiSelect: boolean };

export const MAX_QUESTIONS = 4;
export const MAX_OPTIONS = 6;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The questions of an ask_user call, as far as they parse. Works on calls still being written. */
export function questionsOf(input: Record<string, unknown>): Question[] {
  // Models now and then flatten a single question into the top level.
  const list: any[] = Array.isArray(input.questions) ? input.questions : text(input.question) ? [input] : [];
  return list.slice(0, MAX_QUESTIONS).flatMap((q): Question[] => {
    if (!q || typeof q !== 'object' || !text(q.question)) return [];
    const options: QuestionOption[] = (Array.isArray(q.options) ? q.options : [])
      .flatMap((o: any): QuestionOption[] => {
        const label = typeof o === 'string' ? o.trim() : text(o?.label);
        const description = typeof o === 'string' ? '' : text(o?.description);
        return label ? [{ label, ...(description ? { description } : {}) }] : [];
      })
      .slice(0, MAX_OPTIONS);
    const header = text(q.header);
    return [{ question: text(q.question), ...(header ? { header } : {}), options, multiSelect: !!q.multi_select && options.length > 1 }];
  });
}

export const IN_WORDS = 'The user replied in their own words:\n\n';
export const ANSWERED = 'The user answered:\n\n';
export const NO_ANSWER = '(no answer)';

/** How a report opens one question's answer: with its number when there are several. */
export const answerHeading = (questions: { question: string }[], i: number) =>
  `${questions.length > 1 ? `${i + 1}. ` : ''}${questions[i].question}\nAnswer: `;

/** What the user said to an ask_user call: an answer to each question, or one message to them all. */
export type Given = { answers: string[] } | { words: string };

/**
 * Reads the user's answers back from an ask_user call's report (report() in ./ask). The exact shape
 * it makes is required: it must start with one of its two openings, and each answer starts just
 * after the question's own heading. Anything else (skipped, rewritten or truncated) is null. Blank
 * lines inside an answer stay part of it, since the cut is at the next heading.
 */
export function answersOf(output: string | undefined, input: Record<string, unknown> | undefined): Given | null {
  if (output?.startsWith(IN_WORDS)) return { words: output.slice(IN_WORDS.length) };
  if (!output?.startsWith(ANSWERED)) return null;
  const questions = questionsOf(input ?? {});
  if (!questions.length) return null;
  let rest = output.slice(ANSWERED.length);
  const answers: string[] = [];
  for (let i = 0; i < questions.length; i++) {
    const head = answerHeading(questions, i);
    // Every question's own line has to be there in order, or the report isn't one we can cut answers
    // out of: taking the remainder instead would hand back the model's later questions as answers.
    if (!rest.startsWith(head)) return null;
    rest = rest.slice(head.length);
    if (i + 1 === questions.length) {
      answers.push(rest);
      break;
    }
    const end = rest.indexOf(`\n\n${answerHeading(questions, i + 1)}`);
    if (end < 0) return null;
    answers.push(rest.slice(0, end));
    rest = rest.slice(end + 2);
  }
  return { answers };
}
