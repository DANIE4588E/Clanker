import { patchAgent, theAgent } from '@/store/agent';
import { useChats } from '@/store/chats';
import { pluginOfTool, pluginTools } from '../plugins/catalog';
import { flushJsonStorage, uid } from '../storage';
import { questionsOf } from '../tools/questions';
import { MAX_ASKS, pendingAsks, sameAsk, talks, type AgentAsk } from './core';
import { grantKey, needsUser, offered, type AgentRole } from './policy';

/**
 * Where the rest of the app meets the always-on agent: which chats are its, which tools they get,
 * and what happens to a call that needs the user. Free of the tool loop and the runner, which
 * import it.
 */

/** The chat's part in the always-on agent: its chat with the user, or one of its background runs. */
export function agentRole(conversationId: string | null | undefined): AgentRole | undefined {
  return conversationId ? useChats.getState().conversations[conversationId]?.agent?.role : undefined;
}

/** The WhatsApp chat a background run is about, when messages there woke it. */
export const runAbout = (conversationId: string | null | undefined): string | undefined =>
  conversationId ? useChats.getState().conversations[conversationId]?.agent?.about : undefined;

/** Whether that run is one where the agent itself was spoken to. */
export const runTalks = (conversationId: string | null | undefined): boolean =>
  !!conversationId && !!useChats.getState().conversations[conversationId]?.agent?.talk;

/** Whether the user still has it answer in a run about messages. */
export function mayReply(conversationId: string | null | undefined): boolean {
  const config = theAgent()?.config;
  return !!config && !!runAbout(conversationId) && (runTalks(conversationId) ? talks(config) : !!config.watch.whatsapp);
}

/** Whether the chat gets the tool, as far as the always-on agent goes. */
export function agentToolOffered(name: string, conversationId: string | null | undefined): boolean {
  const role = agentRole(conversationId);
  const messages = !!runAbout(conversationId);
  if (!offered(name, role, messages)) return false;
  if (messages) return name !== 'whatsapp_reply' || mayReply(conversationId);
  return role !== 'run' || theAgent()?.config.watch.apps !== false || !pluginOfTool(name);
}

const appWrites = (name: string) => {
  const plugin = pluginOfTool(name);
  if (!plugin) return undefined;
  const tool = pluginTools(plugin).find((t) => t.name === name);
  // The catalog only marks the ones that write. One it doesn't list any more counts as writing.
  return tool ? !!tool.write : true;
};

/** Tools for schedules, workflows and the board, which go by the chat they're called in. */
const OF_THE_CHAT = /^(schedule|workflow|board)_/;

export type AgentCall = { id: string; name: string; input: Record<string, unknown> };

/** Why the user has to allow the call in the agent's chat, and the word "always allow" goes by; null when they needn't. */
export function threadAsk(call: AgentCall, elsewhere: boolean): { reason: string; key: string } | null {
  const reason = needsUser(call.name, call.input, { appWrites: appWrites(call.name), elsewhere }, 'thread');
  return reason ? { reason, key: elsewhere ? `${call.name} on devices` : grantKey(call.name) } : null;
}

/** Only a fresh, isolated private run can use the owner's WhatsApp authorization. */
export function ownerRun(chat: string | null | undefined) {
  const a = theAgent();
  if (!a || !chat || a.config.paused || runAbout(chat) || agentRole(chat) !== 'run') return false;
  const run = a.state.runs.find((r) => r.chatId === chat && r.status === 'running' && r.deviceId === a.config.runOn);
  if (!run) return false;
  const events = a.state.inbox.filter((e) => e.run === run.id);
  return events.length === 1 && events[0].kind === 'answer' && !!events[0].ownerRequest && !events[0].askId;
}

/** The run under way in this chat. One that is only starting has no chat noted yet; there is one at a time. */
const runIn = (chat: string | null | undefined) =>
  chat && agentRole(chat) === 'run' ? theAgent()?.state.runs.find((r) => r.status === 'running' && (r.chatId ?? chat) === chat) : undefined;

/** Whether the run in this chat acts without the user's approval (see actsAlone in ./core). */
export const freeRun = (chat: string | null | undefined): boolean => !runAbout(chat) && !!runIn(chat)?.free;

/** What works on the chat it's called in. From a background run that is the agent's own chat, as the run's is soon gone. */
export const chatFor = (name: string, conversationId: string): string => {
  const thread = OF_THE_CHAT.test(name) ? useChats.getState().conversations[conversationId]?.agent?.thread : undefined;
  return thread && useChats.getState().conversations[thread] ? thread : conversationId;
};

const SAVED =
  'Not run yet: saved for the user, who may answer much later. You can’t wait for it here. Don’t try it again or another way. ' +
  'Finish what doesn’t depend on it, then end the run; you are woken with the answer.';

/**
 * A call in a background run. Check-ins and the like just act. In other runs, one that needs the user is
 * saved with its exact arguments, and the run goes on without it. A question always is. Undefined lets the call run.
 */
export function deferCall(
  call: AgentCall,
  ctx: { conversationId: string; messageId?: string; elsewhere: boolean; title: string }
): { output: string; isError?: true } | undefined {
  // The user turned this on, and the host only lets it answer what woke the run.
  if (call.name === 'whatsapp_reply' && runAbout(ctx.conversationId)) return undefined;
  const questions = call.name === 'ask_user' ? questionsOf(call.input) : null;
  // One without a question gets the tool's own error.
  if (questions && !questions.length) return undefined;
  const reason = questions ? undefined : needsUser(call.name, call.input, { appWrites: appWrites(call.name), elsewhere: ctx.elsewhere }, 'run');
  if (!questions && !reason) return undefined;

  const a = theAgent();
  const run = a?.state.runs.find((r) => r.status === 'running' && r.chatId === ctx.conversationId);
  if (!a || !run) return { output: 'Not run: this needs the user, and the run it belongs to is over.', isError: true };
  if (!questions && ownerRun(ctx.conversationId) && agentToolOffered(call.name, ctx.conversationId)) return undefined;
  if (sameAsk(a.state, call.name, call.input)) return { output: 'Already waiting for the user from before. Don’t ask again; you are woken with the answer.' };
  if (!questions && freeRun(ctx.conversationId) && agentToolOffered(call.name, ctx.conversationId)) {
    if (!run.acted) {
      // On disk before it runs: cut short after this, the run isn't started over (see finishRun).
      patchAgent((s) => ({ ...s, runs: s.runs.map((r) => (r.id === run.id ? { ...r, acted: true } : r)) }));
      flushJsonStorage();
    }
    return undefined;
  }
  if (pendingAsks(a.state).length >= MAX_ASKS) {
    return { output: `Not saved: ${MAX_ASKS} things already wait for the user. Leave this for a later run.`, isError: true };
  }
  const ask: AgentAsk = {
    id: uid(),
    kind: questions ? 'question' : 'approval',
    at: Date.now(),
    runId: run.id,
    chatId: ctx.conversationId,
    ...(ctx.messageId ? { messageId: ctx.messageId } : {}),
    tool: call.name,
    input: call.input,
    title: questions ? questions[0].question : ctx.title,
    ...(reason ? { reason } : {}),
    status: 'pending',
  };
  patchAgent((s) => ({ ...s, asks: [...s.asks, ask] }));
  return { output: SAVED };
}

// ---- From other devices ---------------------------------------------------------------------------

/** What the user can have the agent do from any device; the one it lives on carries it out. */
export type AgentAction =
  | { type: 'check' }
  | { type: 'stop' }
  | { type: 'allow'; id: string }
  | { type: 'deny'; id: string; words?: string }
  | { type: 'answer'; id: string; answers: string[] }
  | { type: 'cancel'; id: string };

/** What a device has to announce in `features` for the agent to live on it. */
export const AGENT_FEATURE = 'agent';

let actHere: ((action: AgentAction) => void) | null = null;
/** Set by ./runner, which this can't import. */
export const setActHere = (fn: (action: AgentAction) => void) => void (actHere = fn);

export const agentHandlers = {
  /** Needs full access here (see devices/rpc): allowing an action runs it with this device's sign-ins. */
  'agent.act': (body: AgentAction) => {
    if (!actHere) throw new Error('The agent hasn’t started on this device yet. Try again in a moment.');
    actHere(body);
    return { ok: true };
  },
};
