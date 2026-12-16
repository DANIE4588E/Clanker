import { enterStudyMode, isStudying, leaveStudyMode, studyAvailable, studyTurnedOff } from '../study';
import type { Tool } from './index';

/**
 * Study mode's switches for the model (see lib/study): on when the chat turns to learning, off when
 * the user wants straight answers again. Offered only while the Study plugin is added. Once study
 * mode was turned off in a chat, only the user turns it back on (with /study).
 */

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const notAdded = () => new Error('Study mode comes with the Study plugin, which is not added.');

export const enterStudyModeTool: Tool = {
  name: 'enter_study_mode',
  description:
    "Switch this chat into study mode, where you tutor rather than hand over answers: guide step by step with hints and questions, test one question at a time and adapt to how the user is doing. The rules come in the next context note. " +
    'Use it on your own when the user plainly wants to learn: they ask to be taught or tutored, are revising for a test or exam, want to understand homework or exercises rather than have them solved, or want to be tested over several turns. ' +
    'Not for quick questions, one-off diagrams, quizzes or flashcards, or work they want done. The user sees that study mode is on and can leave it. Fails in a chat where it was turned off: only the user turns it back on, with /study.',
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: 'Why the chat suits study mode, in a few words, e.g. "revising cell biology for an exam".' },
    },
  },
  async run(input, { conversationId }) {
    if (!studyAvailable()) throw notAdded();
    if (isStudying(conversationId)) return { output: 'Study mode is already on in this chat: keep tutoring by its rules.' };
    if (studyTurnedOff(conversationId)) {
      throw new Error(
        'Study mode was turned off in this chat, so it stays off unless the user turns it on again with /study. Answer normally; you can mention /study if they want tutoring.'
      );
    }
    enterStudyMode(conversationId, 'agent');
    const reason = text(input.reason);
    return {
      output:
        `Study mode is on${reason ? ` (${reason})` : ''}. Its tutoring rules come in the next context note: follow them from this reply on. ` +
        'Tell the user in a sentence that you switched to study mode and that /study off or the × above the message box leaves it.',
    };
  },
};

export const exitStudyModeTool: Tool = {
  name: 'exit_study_mode',
  description:
    'Switch study mode off in this chat, when the user asks for straight answers again or says they are done studying. It then stays off unless the user turns it on again with /study. Fails when study mode is not on.',
  parameters: {
    type: 'object',
    properties: {
      reason: { type: 'string', description: 'Why, in a few words.' },
    },
  },
  async run(_input, { conversationId }) {
    if (!studyAvailable()) throw notAdded();
    if (!isStudying(conversationId)) throw new Error('Study mode is not on in this chat.');
    leaveStudyMode(conversationId);
    return { output: 'Study mode is off: answer normally again.' };
  },
};

export const STUDY_TOOLS: Tool[] = [enterStudyModeTool, exitStudyModeTool];
