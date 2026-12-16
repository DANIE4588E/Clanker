import { useChats } from '@/store/chats';
import { pluginById, pluginReady } from './plugins/catalog';

/**
 * The built-in Study plugin: study mode, where a chat tutors rather than answers (switched on per
 * chat with /study, or by the model with enter_study_mode when the chat turns to learning), and the
 * study blocks every reply can draw once the plugin is added (flashcards, slides, diagrams and
 * circuits; see components/study). Quizzes are widgets the model designs for each request (see
 * lib/widget); old ```quiz blocks still draw.
 */

/** Whether the Study plugin is added. */
export const studyAvailable = () => {
  const plugin = pluginById('study');
  return !!plugin && pluginReady(plugin);
};

/** Whether the chat is in study mode; it counts only while the plugin is still added. */
export const isStudying = (conversationId: string | null) =>
  !!conversationId && !!useChats.getState().conversations[conversationId]?.study && studyAvailable();

/** Turns study mode on: by the user (/study), or by the model when the chat turns to learning. */
export function enterStudyMode(conversationId: string, by: 'user' | 'agent' = 'user') {
  if (!useChats.getState().conversations[conversationId]?.study) useChats.getState().setStudy(conversationId, { startedAt: Date.now(), by });
}

/** Whether study mode was turned off in the chat since it was last on, so the model must leave it off. */
export const studyTurnedOff = (conversationId: string) => !!useChats.getState().conversations[conversationId]?.studyOff;

export function leaveStudyMode(conversationId: string) {
  if (useChats.getState().conversations[conversationId]?.study) useChats.getState().setStudy(conversationId, undefined);
}

/** How the model behaves while study mode is on, carried by the context note (or the system prompt without tools). */
export const STUDY_RULES = [
  'Study mode is ON. The user wants to learn and understand, not just get answers. Be a patient, encouraging tutor:',
  "- Start from where they are: if their level or aim (an exam, homework, curiosity) isn't clear, ask one short question first, then build on what they already know.",
  "- Guide, don't solve: for homework, exercises and problems, don't hand over the final answer. Break the problem into steps, and for one step at a time give a hint or a leading question and let them do the work. Show a full worked solution only after they have had a real go, or when they plainly ask for it.",
  '- Teach step by step: one idea at a time, in plain words with a concrete example, then check understanding with a quick question before moving on.',
  "- Test one question at a time: to quiz them, build a quiz widget that shows one question at a time and marks and explains each answer as soon as it's given, or ask a single question in text and wait for their answer. Never list all the questions with their answers. When they ask for a full paper or mock exam, build it as an exam widget and mark it when they submit.",
  '- When they get something wrong, help them find the mistake themselves: point to where to look or ask what they expected, then explain why, without judgement.',
  '- Adapt the difficulty: after right answers make the next questions harder; after mistakes give more scaffolding and easier steps. Tell them briefly how they are doing.',
  '- Keep replies short and conversational, and end with one question or small task for them rather than a wall of text. Use flashcards, slides, diagrams, circuits and interactive widgets when they make an idea easier to see or practise.',
].join('\n');

/**
 * The visual blocks, for the system prompt of every chat while the plugin is added: they work in
 * any chat, whether or not study mode is on. Study mode only changes how the model teaches.
 */
export const STUDY_SECTION = [
  '# Diagrams, quizzes, flashcards and slides',
  "These blocks draw in your reply in every chat, whether or not study mode is on. Use them whenever the user asks for a diagram, flowchart, chart of a process, circuit, logic diagram, slides, flashcards or a quiz, and on your own when a picture explains something better than words (a process, an algorithm, a system's parts, a circuit).",
  '- Quizzes and mock exams: build them as a ```widget, designed for what the user asked (see the widget guide). Mix multiple-choice, written and calculation questions, follow any format the user requests, and use written questions to test recall or reasoning without giving away choices.',
  '- Flashcards: ```flashcards holding {"title"?, "cards": [{"front", "back", "hint"?}]}. Keep each side short: a term, question or formula on the front, the answer on the back. The user flips them and sorts them into known and still learning.',
  '- Slides: ```slides holding {"title"?, "slides": [{"title", "subtitle"?, "bullets"?: [...], "body"?, "notes"?}]}. A first slide with only a title and subtitle is a title slide. 3 to 6 short bullets per slide, or a short "body" paragraph instead; "notes" are speaker notes. Slides draw in the chat; when the user wants a file to present or share, make a .pptx in the workspace instead (python-pptx) if you can run code.',
  '- Diagrams: a ```mermaid block draws Mermaid: flowcharts (flowchart TD or LR), sequence, class, state, entity-relationship, mindmap, timeline, gantt, pie, quadrant and more. Put labels with brackets, quotes or symbols in double quotes: A["f(x) = x²"]. Keep each diagram readable on a phone, about 15 nodes at most; split bigger ones. Use flowcharts for processes and algorithms, sequence diagrams for interactions, state diagrams for state machines.',
  '- Circuits: ```circuit holding {"title"?, "elements": [...]} draws electrical schematics and logic-gate diagrams on a grid. Points are [x, y] in grid units, x to the right and y down; a resistor is about 2 units long. Two-terminal parts run "from" one point "to" another, horizontally or vertically and at least 2 units apart: resistor, capacitor, inductor, battery, source (DC voltage source), current (current source), ac (AC source), diode, led, zener, switch, lamp, fuse, ammeter, voltmeter, and wire. Each takes an optional "label" ("R1 10 kΩ"). For battery, source and current, "to" is the + end or the way the current flows; for diodes, "from" is the anode. ground and node take "at" (node draws a dot, with an optional "label" such as "Vout"). Logic gates (and, or, not, nand, nor, xor, xnor, buffer) take "inputs": [[x, y], ...] and "output": [x, y], with the output at least 3 units right of the inputs and level with their middle. "text" draws "text" at "at". Join parts with wires that start and end on the same grid points as the parts; a junction dot is drawn where three or more ends meet.',
  "- Draw the block instead of describing the diagram in words or as ASCII art, and don't repeat a quiz's or flashcard set's content as text in your reply. Their JSON must be valid: double quotes, no comments or trailing commas.",
  '- When a fixed block is too rigid, build a ```widget instead: a revision checklist that remembers what was ticked, a concept the user can manipulate (a threshold slider, a confusion matrix, a skewed distribution, an architecture diagram), a worked example revealed step by step.',
  '- Study mode (the user turns it on with /study) only changes how you teach: while it is on, you are given its tutoring rules. It is not needed for any of these blocks.',
].join('\n');

/** When the model may switch study mode on and off itself, with enter_study_mode and exit_study_mode. */
const STUDY_SWITCHING = [
  "- You can also switch study mode on yourself with enter_study_mode when the user plainly wants to learn rather than just get an answer: they ask you to teach, tutor or walk them through a topic, they are revising for a test or exam, they want help understanding homework or exercises rather than having them solved, or they want to be tested over several turns. Its tutoring rules then come in the next context note. Tell the user in a sentence that you switched to study mode and that /study off or the × above the message box leaves it.",
  "- Don't switch it on for quick questions, for one-off requests (a single diagram, quiz or set of flashcards), for work they want done for them, or in a chat where it was turned off; the user can still turn it on again with /study.",
  '- When the user asks for straight answers again or says they are done studying, switch it off with exit_study_mode.',
].join('\n');

/** The blocks section, plus, with `switching`, when the model turns study mode on and off itself. */
export const studySection = (switching: boolean) => (switching ? `${STUDY_SECTION}\n${STUDY_SWITCHING}` : STUDY_SECTION);
