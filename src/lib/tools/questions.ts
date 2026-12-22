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
