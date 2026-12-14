import { useChats } from '@/store/chats';
import { localToolsOn } from '@/store/localModels';
import { resolveEffort, useSettings } from '@/store/settings';
import { useSideChats, type SideMessage } from '@/store/sideChats';
import { readAttachmentBase64 } from './attachments';
import { buildWire, historyUnits } from './context';
import { getAdapter, type Endpoint, type WireMessage } from './providers';
import { modelMediaInputs, optionsForModel } from './providers/modelOptions';
import { isRemoteChat } from './remote/chat';
import { apiKeys } from './storage';
import { availableTools } from './tools';
import { systemPrompt } from './tools/prompt';

/**
 * A side chat asks the chat's model about the chat without adding to it: the request is the one
 * the chat's next reply would send (system prompt, tools, history), so it reads from the prompt
 * cache, followed by the side chat's own questions and answers. Nothing is written to the chat.
 */

const SIDE_REQUEST =
  '[Side chat: the user is asking about this conversation from a panel beside it. This exchange is not part of the ' +
  'conversation and nothing in it carries over. Make no tool calls; answer from the conversation above.]';

const controllers = new Map<string, AbortController>();
const FLUSH_MS = 40;

/** Whether `chatId`'s side chat is writing a reply. */
export const sideBusy = (chatId: string) => controllers.has(chatId);

/** The history with a user turn added: joined to a user turn or tool results already last, as APIs want turns to alternate. */
function withUser(messages: WireMessage[], text: string): WireMessage[] {
  const last = messages[messages.length - 1];
  const rest = messages.slice(0, -1);
  if (last?.role === 'tool' && last.results?.length) {
    const results = [...last.results];
    const r = results[results.length - 1];
    results[results.length - 1] = { ...r, output: `${r.output}\n\n${text}` };
    return [...rest, { ...last, results }];
  }
  if (last?.role === 'user') return [...rest, { ...last, text: `${last.text}\n\n${text}` }];
  return [...messages, { role: 'user', text, images: [] }];
}

/** The chat's history followed by the side thread; the side chat's first question says what it is. */
function sideWire(history: WireMessage[], thread: SideMessage[]): WireMessage[] {
  let out = history;
  let first = true;
  for (const m of thread) {
    if (m.role === 'user') {
      out = withUser(out, first ? `${SIDE_REQUEST}\n\n${m.text}` : m.text);
      first = false;
    } else if (m.text.trim()) {
      out = [...out, { role: 'assistant', text: visibleText(m.text), images: [] }];
    }
  }
  return out;
}

/** A reply's text without the thinking some models write inline, finished or still open. */
export function visibleText(text: string) {
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/^\s+/, '');
}

/** The model to answer with: the chat's own, as its replies use; a remote chat's, or a missing one, the one picked. */
function modelFor(chatId: string): { endpoint: Endpoint; model: string } | null {
  const { endpoints, active } = useSettings.getState();
  const chat = useChats.getState().conversations[chatId];
  const own = chat && !isRemoteChat(chatId) ? endpoints.find((e) => e.id === chat.endpointId) : undefined;
  if (own && chat) return { endpoint: own, model: chat.model };
  const picked = active && endpoints.find((e) => e.id === active.endpointId);
  return picked && active ? { endpoint: picked, model: active.model } : null;
}

/** Asks `text` in `chatId`'s side chat and streams the answer into it. */
export function askSide(chatId: string, text: string) {
  if (controllers.has(chatId) || !text.trim()) return;
  useSideChats.getState().add(chatId, { role: 'user', text, status: 'done' });
  void answer(chatId);
}

/** Asks the last question again, in place of the answer that failed or was stopped. */
export function retrySide(chatId: string) {
  if (controllers.has(chatId)) return;
  const messages = useSideChats.getState().chats[chatId]?.messages ?? [];
  const last = messages[messages.length - 1];
  if (last?.role !== 'assistant') return;
  useSideChats.getState().truncate(chatId, last.id);
  void answer(chatId);
}

export function stopSide(chatId: string) {
  controllers.get(chatId)?.abort();
}

/** Starts the side chat over. */
export function clearSide(chatId: string) {
  stopSide(chatId);
  useSideChats.getState().clear(chatId);
}

async function answer(chatId: string) {
  const sides = useSideChats.getState();
  // Earlier answers that failed are left out; the questions they leave unanswered stay.
  const thread = (sides.chats[chatId]?.messages ?? []).filter((m) => m.role === 'user' || (m.status === 'done' && m.text.trim()));
  const picked = modelFor(chatId);
  const replyId = sides.add(chatId, { role: 'assistant', text: '', status: 'streaming', model: picked?.model });
  const finish = (patch: Partial<SideMessage>) => {
    useSideChats.getState().update(chatId, replyId, patch);
    useSideChats.getState().save();
  };
  const chat = useChats.getState().conversations[chatId];
  if (!chat) return finish({ status: 'error', error: 'This chat no longer exists.' });
  if (!picked) return finish({ status: 'error', error: 'Add an endpoint in Settings to ask about this chat.' });
  const { endpoint, model } = picked;

  const controller = new AbortController();
  controllers.set(chatId, controller);
  let text = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    useSideChats.getState().update(chatId, replyId, { text });
  };
  try {
    const settings = useSettings.getState();
    const apiKey = (await apiKeys.get(endpoint.id)) ?? undefined;
    const remote = isRemoteChat(chatId);
    // What the chat's next reply would offer, so the request shares its cached prefix; a remote
    // chat's tools are on the computer running it, so it gets none.
    const toolsOn = !remote && settings.tools && (endpoint.type !== 'local' || localToolsOn(model));
    const offered = toolsOn ? availableTools(chatId) : [];
    const effort = resolveEffort(settings, { endpointId: endpoint.id, model });
    const base64Cache = new Map<string, string | null>();
    const readBase64 = async (file: string) => {
      if (!base64Cache.has(file)) base64Cache.set(file, await readAttachmentBase64(file).catch(() => null));
      return base64Cache.get(file)!;
    };

    const ask = async (withTools: boolean) => {
      const current = useChats.getState().conversations[chatId];
      if (!current) throw new Error('This chat no longer exists.');
      const history = await buildWire(historyUnits(current), current.compressions ?? [], {
        endpointType: endpoint.type,
        mediaInputs: modelMediaInputs(endpoint, optionsForModel(endpoint, model)),
        withTools,
        tagged: withTools,
        notes: withTools ? current.notes : undefined,
        readBase64,
      });
      return getAdapter(endpoint.type).stream({
        endpoint,
        apiKey,
        model,
        effort: effort?.level,
        system: remote ? undefined : systemPrompt(chatId, withTools),
        // Offered so the history's tool calls are accepted; any the model makes are ignored.
        tools: withTools ? offered : undefined,
        messages: sideWire(history, thread),
        signal: controller.signal,
        onToken: (token) => {
          text += token;
          timer ??= setTimeout(flush, FLUSH_MS);
        },
      });
    };

    const withTools = offered.length > 0;
    const result = await ask(withTools);
    flush();
    // A model that reached for a tool instead of answering is asked again with none on offer.
    if (withTools && result.toolCalls.length && !visibleText(text).trim() && !controller.signal.aborted) {
      text = '';
      await ask(false);
      flush();
    }
    finish(
      visibleText(text).trim()
        ? { status: 'done', text }
        : { status: 'error', text, error: 'The model didn’t answer. Try again, or with another model.' }
    );
  } catch (e) {
    flush();
    if (controller.signal.aborted) finish({ status: 'done', text, interrupted: 'Stopped' });
    else finish({ status: 'error', text, error: e instanceof Error ? e.message : String(e) });
  } finally {
    if (timer) clearTimeout(timer);
    controllers.delete(chatId);
  }
}
