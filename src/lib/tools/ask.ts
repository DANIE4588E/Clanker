import { whereCallRuns } from '@/lib/devices/runs';
import { engineSync } from '@/platform/link';
import { useChats } from '@/store/chats';
import { notifyQuestion, notifyWorkflow } from '../notifications';
import type { Tool } from './index';
import { ANSWERED, answerHeading, IN_WORDS, MAX_OPTIONS, MAX_QUESTIONS, NO_ANSWER, questionsOf, type Question } from './questions';

// The questions and their parsing live in ./questions, so reading an answer back (lib/credentials)
// doesn't need the tool loop. Re-exported: callers import them from here.
export type { Question, QuestionOption } from './questions';
export { questionsOf } from './questions';

type Reply = { answers: string[] } | { skipped: true } | { words: string };

// Calls waiting for the user, by call id. The reply is paused on them; nothing survives a restart,
// where the store marks the call interrupted like any other that was running.
// `workflow`: asked by a workflow step's agent, so a message typed in the chat isn't its answer.
const waiting = new Map<string, { conversationId: string; workflow: boolean; answer: (reply: Reply) => void }>();
// Replies to calls that show already but haven't started: earlier calls of their step still run.
const early = new Map<string, Reply>();

/** What the model is told. Read back by answersOf (./questions), so the two must agree. */
function report(questions: Question[], reply: Reply) {
  if ('skipped' in reply) return 'The user skipped the question without answering. Go on with your best judgment, and say what you assumed.';
  if ('words' in reply) return `${IN_WORDS}${reply.words}`;
  const lines = questions.map((_, i) => `${answerHeading(questions, i)}${reply.answers[i]?.trim() || NO_ANSWER}`);
  return `${ANSWERED}${lines.join('\n\n')}`;
}

/** Whether the turn running in the chat was started by a schedule: its latest user message is the schedule's prompt. */
function scheduledTurn(conversationId: string) {
  const messages = useChats.getState().conversations[conversationId]?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && m.auto !== 'goal' && m.auto !== 'agents' && m.auto !== 'jobs') return m.auto === 'schedule';
  }
  return false;
}

export const askUser: Tool = {
  name: 'ask_user',
  description:
    'Ask the user one or more questions and wait for their answers: to clarify a request that could reasonably mean different things, or to let them make a decision that is theirs to make. ' +
    'Each question can offer options to pick from; the user can always answer in their own words instead. Returns their answers.',
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        description: `1-${MAX_QUESTIONS} questions, asked together.`,
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'The complete question.' },
            header: { type: 'string', description: 'A label of a word or two shown above the question, e.g. "Format".' },
            options: {
              type: 'array',
              description: `Up to ${MAX_OPTIONS} choices. Leave out for an open question.`,
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'The choice, in a few words.' },
                  description: { type: 'string', description: 'What choosing it means, when the label alone does not say.' },
                },
                required: ['label'],
              },
            },
            multi_select: { type: 'boolean', description: 'Let the user pick several options. Default false.' },
          },
          required: ['question'],
        },
      },
    },
    required: ['questions'],
  },
  async run(input, { conversationId, callId, signal, agent }) {
    const questions = questionsOf(input);
    if (!questions.length) throw new Error('Pass at least one question in "questions", each with its "question" text.');
    const given = early.get(callId);
    early.delete(callId);
    if (given) return { output: report(questions, given) };
    if (signal.aborted) throw new Error('Stopped before the user answered.');
    // A schedule's run goes on without them.
    const workflow = agent?.asks;
    if (!workflow && scheduledTurn(conversationId)) {
      return {
        output:
          'The user is away: this turn was started by a schedule, so no one can answer now. Go on with your best judgment, and say in your final report what you assumed and what they should decide.',
      };
    }
    if (workflow) void notifyWorkflow(workflow.runId, `${workflow.workflow} has a question`, questions[0].question);
    else void notifyQuestion(conversationId, questions[0].question);
    const reply = await new Promise<Reply>((resolve, reject) => {
      const onAbort = () => {
        waiting.delete(callId);
        reject(new Error('Stopped before the user answered.'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      waiting.set(callId, {
        conversationId,
        workflow: !!workflow,
        answer: (reply) => {
          signal.removeEventListener('abort', onAbort);
          waiting.delete(callId);
          resolve(reply);
        },
      });
    });
    return { output: report(questions, reply) };
  },
};

function reply(callId: string, r: Reply) {
  const call = waiting.get(callId);
  if (call) call.answer(r);
  else early.set(callId, r);
}

/** Answers the call's questions, one answer each (empty for none). */
export const answerQuestions = engineSync(
  'answerQuestions',
  whereCallRuns('answerQuestions', (callId: string, answers: string[]) => reply(callId, { answers }))
);

export const skipQuestions = engineSync('skipQuestions', whereCallRuns('skipQuestions', (callId: string) => reply(callId, { skipped: true })));

/**
 * Answers the chat's waiting call with a message the user typed in the composer rather than in
 * the question card. False when the chat has no call waiting.
 */
export function answerInWords(conversationId: string, words: string) {
  for (const call of waiting.values()) {
    if (call.conversationId !== conversationId || call.workflow) continue;
    call.answer({ words });
    return true;
  }
  return false;
}
