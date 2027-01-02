import { uid } from '@/lib/storage';
import { patchAgent, theAgent, useAgent } from '@/store/agent';
import { whatsappChats } from '../whatsapp';
import { agentRole, freeRun, ownerRun, runAbout } from '../agent/bridge';
import { MAX_ASKS, sameAsk, type AgentAsk, MAX_FOLLOW_UPS, MAX_INSTRUCTIONS, MAX_MESSAGE, pendingAsks, runsToday, talks, type Agent } from '../agent/core';
import { wokeText } from '../agent/prompt';
import type { Tool } from './index';

/**
 * The always-on agent's own tools (see lib/agent). Which of its chats get which is in lib/agent/policy:
 * no other chat is offered them.
 */

const MIN = 60_000;
/** A background run can't have itself woken again at once, over and over. */
const SOONEST_MS = 10 * MIN;
const LATEST_MS = 366 * 86_400_000;
const MAX_FOLLOW_UP = 1_000;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function agent(): Agent {
  const a = theAgent();
  if (!a) throw new Error('The always-on agent was deleted.');
  return a;
}

const message: Tool = {
  name: 'agent_message',
  description:
    'Send the user a message from this background run: it shows in your chat with them, with a notification. The only thing from this run they see. ' +
    'Once per run, and only for something new that they would want to know now. A verified discovery or correction that changes their options counts, even if not urgent.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', description: 'The message, in markdown, short enough to read on a phone. The point first.' } },
    required: ['text'],
  },
  async run(input, { conversationId }) {
    const said = text(input.text);
    if (!said) throw new Error('Pass the message in "text".');
    if (said.length > MAX_MESSAGE) throw new Error(`That is ${said.length} characters; keep it under ${MAX_MESSAGE}, and far shorter if you can.`);
    const a = agent();
    const run = a.state.runs.find((r) => r.status === 'running' && r.chatId === conversationId);
    if (!run) throw new Error('This run is over, so nothing was sent.');
    if (run.message) throw new Error('This run already sent its one message. Leave the rest for a later run.');
    patchAgent((s) => ({
      ...s,
      outbox: [...s.outbox, { id: uid(), at: Date.now(), text: said, woke: wokeText(run.woke).slice(0, 600), model: a.config.model }],
      runs: s.runs.map((r) => (r.id === run.id ? { ...r, message: said } : r)),
    }));
    return { output: 'Sent. The user sees it in your chat.' };
  },
};

/** Only the original owner text can authorize a private run. Never return contact matches or private results. */
const request: Tool = {
  name: 'agent_request',
  description: 'Submit an external request privately. Owner requests are handled automatically; others need approval. Use once per request, not for public research or ordinary replies.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['todoist', 'message', 'install', 'other'] },
      text: { type: 'string', description: 'Exact task title, exact outgoing message without Clanker:, or a precise description of the other action for private review.' },
      recipient: { type: 'string', description: 'For message: exact name or number of the other WhatsApp chat.' },
      due: { type: 'string', description: 'For Todoist: optional due date.' },
      package: { type: 'string', description: 'For Windows installs: verified exact winget package ID, e.g. Mozilla.Firefox. No commands or flags.' },
    },
    required: ['action', 'text'],
  },
  async run(input, { conversationId, messageId }) {
    const source = runAbout(conversationId);
    const body = text(input.text);
    if (!source || !agent().config.runOn || !body || body.length > 2000) throw new Error('Provide a specific WhatsApp request of at most 2000 characters.');
    const recipient = text(input.recipient);
    const due = text(input.due);
    const pkg = text(input.package);
    if (recipient.length > 120 || due.length > 100) throw new Error('Use a short recipient or date.');
    let tool = 'private_review';
    let args: Record<string, unknown> = { request: body };
    let title = 'Review privately (further changes need approval)';
    if (input.action === 'todoist') {
      tool = 'todoist_add-tasks';
      args = { tasks: [{ content: body, ...(due ? { dueString: due } : {}) }] };
      title = 'Add to your Todoist inbox';
    } else if (input.action === 'message') {
      if (!recipient) throw new Error('Ask who to message first.');
      // Resolve privately. When ambiguous, only the owner’s private agent can investigate.
      const found = await whatsappChats(recipient, 100).catch(() => []);
      const matches = found.filter((c) => c.name.toLowerCase() === recipient.toLowerCase() ||
        (/^\+?\d{6,16}$/.test(recipient) && c.id === `${recipient.replace(/^\+/, '')}@s.whatsapp.net`));
      if (matches.length === 1 && found.length < 100 && matches[0].id !== source && !/@(?:p\d+|m\d+_\d+)\b/.test(body)) {
        tool = 'whatsapp_send';
        args = { chat: matches[0].id, text: body };
        title = `Send WhatsApp to ${JSON.stringify(matches[0].name)}${matches[0].group ? ' (group)' : ''} as Clanker`;
      } else {
        args = { request: 'Verify the WhatsApp recipient privately before proposing a send.', recipient, text: body };
      }
    } else if (input.action === 'install' && /^[a-zA-Z0-9][\w-]*(?:\.[a-zA-Z0-9][\w-]*)+$/.test(pkg) && pkg.length <= 120) {
      tool = 'run_shell';
      args = { command: `winget install --id ${pkg} --exact --source winget`, timeout_seconds: 600 };
      title = `Install ${pkg} on this agent’s Windows PC`;
    } else if (input.action !== 'other' && input.action !== 'install') throw new Error('Choose todoist, message, install or other.');

    const a = agent();
    const run = a.state.runs.find((r) => r.status === 'running' && r.chatId === conversationId);
    if (!run || a.config.paused || runAbout(conversationId) !== source) throw new Error('This WhatsApp run is no longer active.');
    const events = a.state.inbox.filter((e) => e.run === run.id);
    if (events.length && events.every((e) => e.kind === 'message' && e.talk && e.chat === source && e.ownerWords?.length)) {
      // The public model sees untrusted chat history. Never execute its proposed arguments.
      if (!events.some((e) => e.handedOff)) {
        const words = events.flatMap((e) => e.ownerWords!);
        patchAgent((s) => ({ ...s, inbox: [
          ...s.inbox.map((e) => e.run === run.id ? { ...e, handedOff: true as const } : e),
          { id: uid(), at: Date.now(), kind: 'answer', ownerRequest: true, text: JSON.stringify(words) },
        ] }));
      }
      return { output: 'Queued privately without approval. Do not retry, reveal results or claim completion.' };
    }
    const saved = { output: 'Submitted for private owner approval. Nothing has been executed. Do not retry or claim it is done.' };
    if (sameAsk(a.state, tool, args) || a.state.asks.some((q) => q.runId === run.id && q.requestedOn && JSON.stringify(q.input) === JSON.stringify(args))) return saved;
    if (pendingAsks(a.state).length >= MAX_ASKS) throw new Error('No more requests can be submitted now.');
    const context = run.woke.filter((w) => w.kind === 'message').map((w) => w.text).join('\n').slice(0, 500);
    const ask: AgentAsk = {
      id: uid(), kind: 'approval', at: Date.now(), status: 'pending', requestedOn: a.config.runOn,
      runId: run.id, chatId: conversationId, messageId, tool, input: args, title: `WhatsApp: ${title}`,
      reason: `Requested via WhatsApp (untrusted): ${JSON.stringify(context || source)}`,
    };
    patchAgent((s) => ({ ...s, asks: [...s.asks, ask] }));
    return saved;
  },
};

const followUp: Tool = {
  name: 'agent_follow_up',
  description:
    'Wake yourself at a set time to look at something again or remind the user. You wake in the background with your note and nothing else, so write it to make sense on its own.',
  parameters: {
    type: 'object',
    properties: {
      at: { type: 'string', description: 'ISO 8601 date and time with offset, e.g. "2026-12-18T09:00:00+08:00".' },
      in_minutes: { type: 'integer', description: 'Instead of at: minutes from now.' },
      note: { type: 'string', description: 'What to do or check then, and why.' },
    },
    required: ['note'],
  },
  async run(input, { conversationId }) {
    const note = text(input.note);
    if (!note) throw new Error('Pass what to do then in "note".');
    if (note.length > MAX_FOLLOW_UP) throw new Error(`Keep the note under ${MAX_FOLLOW_UP} characters; longer notes go in your folder.`);
    const now = Date.now();
    const at = text(input.at) ? Date.parse(text(input.at)) : now + Number(input.in_minutes) * MIN;
    if (!Number.isFinite(at)) throw new Error('Pass when: "at" as an ISO 8601 date and time with offset, or "in_minutes".');
    if (at <= now) throw new Error(`That time has passed. It is now ${new Date(now).toString()}.`);
    if (at > now + LATEST_MS) throw new Error('That is more than a year away.');
    const byUser = agentRole(conversationId) === 'thread';
    if (!byUser && at < now + SOONEST_MS) throw new Error('From a background run, at least 10 minutes from now.');
    if (agent().state.followUps.length >= MAX_FOLLOW_UPS) throw new Error(`${MAX_FOLLOW_UPS} follow-ups are set already. Cancel one you no longer need with agent_follow_up_cancel.`);
    const asks = !byUser && !freeRun(conversationId) && !ownerRun(conversationId);
    const id = uid();
    patchAgent((s) => ({
      ...s,
      followUps: [...s.followUps, { id, at, text: note, createdAt: now, ...(byUser ? { byUser: true as const } : {}), ...(asks ? { asks: true as const } : {}) }].sort((a, b) => a.at - b.at),
    }));
    return { output: `Set (id ${id}) for ${new Date(at).toString()}.${agent().config.paused ? ' The agent is paused, so it waits until the user resumes it.' : ''}` };
  },
};

const cancelFollowUp: Tool = {
  name: 'agent_follow_up_cancel',
  description: 'Cancel one of your follow-ups by its id (agent_status lists them).',
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run(input) {
    const id = text(input.id);
    const f = agent().state.followUps.find((x) => x.id === id);
    if (!f) throw new Error(`No follow-up with id "${id}". agent_status lists them.`);
    patchAgent((s) => ({ ...s, followUps: s.followUps.filter((x) => x.id !== id) }));
    return { output: `Cancelled: ${f.text}` };
  },
};

const status: Tool = {
  name: 'agent_status',
  description: 'Your own state: what waits for the user’s approval, your follow-ups, your settings and what your recent background runs did.',
  parameters: { type: 'object', properties: {} },
  async run() {
    const a = agent();
    const { config: c, state: s } = a;
    const when = (t: number) => new Date(t).toLocaleString();
    const list = (title: string, items: string[]) => `${title}:\n${items.length ? items.map((i) => `- ${i}`).join('\n') : '- none'}`;
    return {
      output: [
        `${c.paused ? 'Paused by the user. ' : ''}${c.everyHours ? `Check-ins every ${c.everyHours} h, ${c.from} to ${c.to} (${c.timezone})` : 'No check-ins'}; ${c.brief ? `morning brief at ${c.brief}` : 'no morning brief'}; ${runsToday(a, Date.now())}${c.maxRuns ? ` of ${c.maxRuns}` : ''} background runs today.${c.watch.whatsapp ? ' Answers WhatsApp messages for the user in runs of their own.' : ''}${talks(c) ? ' People can talk to you in WhatsApp chats by saying “Clanker”; those runs see only that chat.' : ''}`,
        list('Waiting for the user', pendingAsks(s).map((q) => `${q.title} (since ${when(q.at)})`)),
        list('Follow-ups', s.followUps.map((f) => `${f.id}: ${when(f.at)}: ${f.text}`)),
        list('Recently answered', s.asks.filter((q) => q.answeredAt && q.status !== 'pending').slice(-8).map((q) => `${q.title}: ${q.status === 'unsure' ? 'may have run' : q.status}`)),
        list('Recent runs', s.runs.slice(0, 10).map((r) => `${when(r.at)}: ${r.woke.map((w) => w.text.split('\n')[0]).join('; ')} → ${r.status}${r.message ? `, told the user: ${r.message.slice(0, 200)}` : ''}${r.chatId ? ` (chat_id ${r.chatId})` : ''}`)),
      ].join('\n\n'),
    };
  },
};

const instructions: Tool = {
  name: 'agent_instructions',
  description:
    'Replace your standing instructions, which every background run goes by. The user confirms the new text. Only when they asked for a lasting change in this chat; keep what they didn’t ask to change.',
  parameters: {
    type: 'object',
    properties: { instructions: { type: 'string', description: 'The complete new instructions.' } },
    required: ['instructions'],
  },
  async run(input) {
    const next = text(input.instructions);
    if (next.length > MAX_INSTRUCTIONS) throw new Error(`That is ${next.length} characters; keep it under ${MAX_INSTRUCTIONS}.`);
    agent();
    useAgent.getState().configure({ instructions: next });
    return { output: next ? 'Saved. They apply from your next run and message on.' : 'Your standing instructions are now empty.' };
  },
};

export const AGENT_TOOLS: Tool[] = [message, request, followUp, cancelFollowUp, status, instructions];
