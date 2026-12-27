import { messageText, useChats, withDrafts, withReasoning, withText } from '@/store/chats';
import { engineSync } from '@/platform/link';
import { localToolsOn } from '@/store/localModels';
import { resolveBudget, resolveEffort, resolveTaskModel, useSettings } from '@/store/settings';
import { useSideChats, type SideMessage } from '@/store/sideChats';
import { untilAborted } from './abort';
import { deleteAttachment, readAttachmentBase64 } from './attachments';
import { resolveUploads, stillUploading, uploaded, uploadOf } from './uploads';
import { ANSWER_NOW, draftInput, withRequest } from './chat';
import { interruptContent, isDraft } from './chatIndex';
import { SIDE_TOOLS } from './commands';
import { buildWire, historyUnits, unitsOf } from './context';
import { CALL_CUT_OFF, cutOff, OUTPUT_CUT_OFF, WINDOW_FULL } from './contextSize';
import { CLOSE_THINKING, continueThinking, THINKING_RETRIES, ThinkingWatch } from './cutThinking';
import { resolveMentions } from './mentions';
import { getAdapter, type AttachmentPart, type ContentPart, type Endpoint, type StreamResult, type ToolCallDraft, type ToolPart, type WireMessage } from './providers';
import { modelMediaInputs, optionsForModel } from './providers/modelOptions';
import { painted } from './paint';
import { isRemoteChat } from './remote/chat';
import { replyStats, stepStats } from './stats';
import { apiKeys, uid } from './storage';
import { availableTools, executeTool } from './tools';
import { systemPrompt } from './tools/prompt';
import { currentView } from './view';
import { useWorkbench } from '@/store/workbench';
import { setBtwHooks } from './btwBridge';

/**
 * A side chat asks the chat's model (or the side chat's own, when one is picked) about the chat
 * without adding to it: the request is the one the chat's next reply would send (system prompt,
 * tools, history), so on the chat's model it reads from the prompt cache, followed by the side chat's own questions and answers. An answer can look things up in
 * steps of its own, with the tools that only read (SIDE_TOOLS). Nothing is written to the chat.
 * The desktop app's page runs it for the web version too (engineSync, see platform/link).
 */

const sideRequest = (tools: string[]) =>
  '[Side chat: the user is asking about this conversation from a panel beside it. This exchange is not part of the ' +
  'conversation and nothing in it carries over. ' +
  (tools.length
    ? `Answer from the conversation above, looking up what it doesn't cover. Only these tools work here: ${tools.join(', ')}.]`
    : 'Make no tool calls; answer from the conversation above.]');

const controllers = new Map<string, AbortController>();
/** Running answers' "answer now" hooks, by chat (see answerSideNow). */
const wrapUps = new Map<string, () => void>();
const FLUSH_MS = 40;

/** The chat's history followed by the side thread's; the side chat's first question says what it is. */
function joined(history: WireMessage[], side: WireMessage[], request: string): WireMessage[] {
  let out = history;
  let first = true;
  for (const m of side) {
    if (m.role !== 'user') {
      out = [...out, m];
      continue;
    }
    // Joined to a user turn or tool results already last, as APIs want turns to alternate.
    const text = first ? `${request}\n\n${m.text}` : m.text;
    first = false;
    if (!m.images.length && !m.files?.length) {
      out = withRequest(out, text);
      continue;
    }
    const last = out[out.length - 1];
    // Tool results have no place for attachments, so there the question is a turn of its own.
    out =
      last?.role === 'user'
        ? [
            ...out.slice(0, -1),
            { ...last, text: `${last.text}\n\n${text}`, images: [...last.images, ...m.images], files: [...(last.files ?? []), ...(m.files ?? [])] },
          ]
        : [...out, { ...m, text }];
  }
  return out;
}

/** The content with the thinking some models write inline, finished or still open, made thoughts. */
function withInlineThoughts(content: ContentPart[]): ContentPart[] {
  if (!content.some((p) => p.type === 'text' && p.text.includes('<think>'))) return content;
  return content.flatMap((p): ContentPart[] => {
    if (p.type !== 'text') return [p];
    // Split on the tags' contents, every other piece is a thought.
    return p.text.split(/<think>([\s\S]*?)(?:<\/think>|$)/).flatMap((text, i): ContentPart[] => {
      if (!text.trim()) return [];
      return [i % 2 ? { type: 'thought', text: text.trim() } : { ...p, text: text.replace(/^\s+/, '') }];
    });
  });
}

/**
 * The model to answer with: the side chat's own when one is picked (Settings' sideModel), else the
 * one picked for the chat, as its next reply would use (opening a chat picks its own).
 */
function modelFor(chatId: string): { endpoint: Endpoint; model: string } | null {
  const { endpoints, sideModel } = useSettings.getState();
  const own = resolveTaskModel(endpoints, sideModel);
  if (own) return own;
  const { active } = currentView();
  const chat = useChats.getState().conversations[chatId];
  const picked = active && endpoints.find((e) => e.id === active.endpointId);
  if (picked && active) return { endpoint: picked, model: active.model };
  const chats = chat && !isRemoteChat(chatId) ? endpoints.find((e) => e.id === chat.endpointId) : undefined;
  return chats && chat ? { endpoint: chats, model: chat.model } : null;
}

/** Asks `text` in `chatId`'s side chat and streams the answer into it. Attachments go as they are, not into the workspace. */
export const askSide = engineSync('askSide', (chatId: string, text: string, attachments: AttachmentPart[] = [], opts: { effort?: string } = {}) => {
  if (controllers.has(chatId) || !(text.trim() || attachments.length)) return;
  if (opts.effort) useSideChats.getState().setEffort(chatId, opts.effort);
  const question = (extra: Partial<ContentPart> = {}, parts = attachments) => ({
    content: text ? [...parts, { type: 'text', text, ...extra } as ContentPart] : parts,
  });
  const id = useSideChats.getState().add(chatId, { role: 'user', ...question(), status: 'done' });
  if (attachments.length && stillUploading(attachments)) {
    const arriving = resolveUploads(attachments);
    void answer(chatId, () =>
      arriving.then(({ attachments: parts, error }) => {
        const sides = useSideChats.getState();
        // Cleared meanwhile: what was uploading then wasn't deleted with it.
        if (!sides.chats[chatId]?.messages.some((m) => m.id === id)) {
          for (const p of parts) if (p.file && !attachments.includes(p)) deleteAttachment(p.file);
          return;
        }
        sides.update(chatId, id, question(mentionsIn(chatId, text, parts), parts));
        sides.save();
        if (error) throw new Error(`Could not attach: ${error}`);
      })
    );
    return;
  }
  // Looked up once the question shows, as going through the workspace can take a while.
  void answer(chatId, () => {
    const extra = mentionsIn(chatId, text, attachments);
    if (extra) useSideChats.getState().update(chatId, id, question(extra));
  });
});

/** Waits for the attachments of a thread's questions that are still uploading, if any are. */
function uploadsIn(chatId: string): Promise<void> | undefined {
  const parts = (useSideChats.getState().chats[chatId]?.messages ?? []).flatMap((m) => m.content.filter(uploadOf));
  return parts.length && stillUploading(parts) ? uploaded(parts) : undefined;
}

/** What a question's @mentions point at, to keep with its text; undefined when it has none. */
function mentionsIn(chatId: string, text: string, attachments: AttachmentPart[]) {
  let resolved: ReturnType<typeof resolveMentions> = { mentions: [], grants: [] };
  try {
    resolved = resolveMentions(chatId, text, attachments.flatMap((a) => (a.type === 'file' ? [a.name] : [])), false);
  } catch {
    // The question goes as typed.
  }
  const { context, mentions, grants, chats } = resolved;
  if (!context && !mentions.length && !grants.length) return undefined;
  return {
    ...(context ? { context } : {}),
    ...(mentions.length ? { mentions } : {}),
    ...(grants.length ? { grants } : {}),
    ...(chats?.length ? { chats } : {}),
  };
}

/** Carries a failed answer on from the response that failed; any other answer is asked for again. */
export const retrySide = engineSync('retrySide', (chatId: string) => {
  if (controllers.has(chatId)) return;
  const messages = useSideChats.getState().chats[chatId]?.messages ?? [];
  const last = messages[messages.length - 1];
  if (last?.role !== 'assistant') return;
  if (last.status === 'error') return void answer(chatId, undefined, last);
  useSideChats.getState().truncate(chatId, last.id);
  void answer(chatId);
});

export const stopSide = engineSync('stopSide', (chatId: string) => {
  controllers.get(chatId)?.abort();
});

// /btw opens this panel and asks through it (see lib/btwBridge and lib/chat).
setBtwHooks({
  ask: (chatId, question) => askSide(chatId, question),
  open: () => {
    useWorkbench.getState().openTab({ kind: 'side' });
  },
});

/** Has the running answer stop looking things up and answer from what it has (see answerNow in lib/chat). */
export const answerSideNow = engineSync('answerSideNow', (chatId: string) => {
  wrapUps.get(chatId)?.();
});

/** Starts the side chat over. */
export const clearSide = engineSync('clearSide', (chatId: string) => {
  stopSide(chatId);
  useSideChats.getState().clear(chatId);
});

/**
 * Answers the side chat's last question. `complete` finishes that question first, once it's on
 * screen. `failed` is an answer that ran into an error, to carry on with in place.
 */
async function answer(chatId: string, complete?: () => void | Promise<void>, failed?: SideMessage) {
  const sides = useSideChats.getState();
  const picked = modelFor(chatId);
  const replyId = failed?.id ?? sides.add(chatId, { role: 'assistant', content: [], status: 'streaming', model: picked?.model });
  const update = (patch: Partial<SideMessage>) => useSideChats.getState().update(chatId, replyId, patch);

  // The answer so far, shown a few times a second as it streams. Calls the model is still writing
  // are kept by stream index, with the id their part has in the answer.
  let content: ContentPart[] = failed ? failed.content.slice(0, failed.failedAt) : [];
  // Where the response being asked for begins, until it has arrived (see Message.failedAt).
  let failedAt: number | undefined;
  const drafts = new Map<number, { draft: ToolCallDraft; partId: string }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const show = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (drafts.size) {
      content = withDrafts(
        content,
        [...drafts.values()].map(({ draft, partId }) => ({ type: 'tool', id: partId, name: draft.name, input: draftInput(draft.args), status: 'writing' }))
      );
    }
    update({ content: withInlineThoughts(content) });
  };
  const showSoon = () => {
    timer ??= setTimeout(show, FLUSH_MS);
  };
  const finish = (patch: Partial<SideMessage>) => {
    if (timer) clearTimeout(timer);
    timer = null;
    update({ content: interruptContent(withInlineThoughts(content)), answerNow: undefined, ...patch });
    useSideChats.getState().save();
  };

  if (failed) update({ content, status: 'streaming', error: undefined, failedAt: undefined, model: picked?.model });

  const chat = useChats.getState().conversations[chatId];
  if (!chat) return finish({ status: 'error', error: 'This chat no longer exists.' });
  if (!picked) return finish({ status: 'error', error: 'Add an endpoint in Settings to ask about this chat.' });
  const { endpoint, model } = picked;

  const controller = new AbortController();
  controllers.set(chatId, controller);
  // "Answer now" cuts the step under way short with its own signal (Stop aborts it too); one last
  // response then answers from what there is.
  let wrapUp = false;
  let stepController = new AbortController();
  controller.signal.addEventListener('abort', () => stepController.abort());
  wrapUps.set(chatId, () => {
    if (wrapUp || controller.signal.aborted) return;
    wrapUp = true;
    update({ answerNow: true });
    stepController.abort();
  });

  // The stretch of thinking under way, timed until something else follows it.
  let thinkingSince = 0;
  const thoughtDone = () => {
    if (!thinkingSince) return;
    const ms = Date.now() - thinkingSince;
    thinkingSince = 0;
    const at = content.findLastIndex((p) => p.type === 'thought');
    content = content.map((p, i) => (i === at ? { ...p, ms } : p));
  };

  try {
    // The question and its answer go on screen before the work below holds the JS thread.
    await painted();
    const uploading = complete?.() ?? uploadsIn(chatId);
    if (uploading) await untilAborted(uploading, controller.signal);
    // Earlier answers that failed are left out; the questions they leave unanswered stay.
    const thread = (useSideChats.getState().chats[chatId]?.messages ?? []).filter((m) => m.role === 'user' || m.status === 'done');
    const settings = useSettings.getState();
    const apiKey = (await apiKeys.get(endpoint.id)) ?? undefined;
    const remote = isRemoteChat(chatId);
    // What the chat's next reply would offer, so the request shares its cached prefix; a remote
    // chat's tools are on the computer running it, so it gets none.
    const toolsOn = !remote && settings.tools && (endpoint.type !== 'local' || localToolsOn(model));
    const offered = toolsOn ? availableTools(chatId) : [];
    const withTools = offered.length > 0;
    const request = sideRequest(offered.flatMap((t) => (SIDE_TOOLS.includes(t.name) ? [t.name] : [])));
    const system = remote ? undefined : systemPrompt(chatId, withTools);
    const effort = resolveEffort(settings, { endpointId: endpoint.id, model });
    // A level picked for this side thread wins over the model's setting, so a /btw question can
    // think harder or cheaper without changing the chat's own reasoning effort.
    const pickedEffort = useSideChats.getState().chats[chatId]?.effort;
    const effortLevel = pickedEffort && effort?.levels.includes(pickedEffort) ? pickedEffort : effort?.level;
    const budget = resolveBudget(endpoint, model);
    const base64Cache = new Map<string, string | null>();
    const readBase64 = async (file: string) => {
      if (!base64Cache.has(file)) base64Cache.set(file, await readAttachmentBase64(file).catch(() => null));
      return base64Cache.get(file)!;
    };
    const wire = { endpointType: endpoint.type, mediaInputs: modelMediaInputs(endpoint, optionsForModel(endpoint, model)), withTools, readBase64 };
    // The chat as it stood when asked, for every step of the answer.
    const history = await buildWire(historyUnits(chat), chat.compressions ?? [], {
      ...wire,
      tagged: withTools,
      notes: withTools ? chat.notes : undefined,
    });

    // Other chats' files its questions mentioned, and chats, for it alone to read.
    const asked = thread.flatMap((m) => m.content.flatMap((p) => (p.type === 'text' ? [p] : [])));
    const grants = asked.flatMap((p) => p.grants ?? []);
    const chats = asked.flatMap((p) => p.chats ?? []);

    let steps: NonNullable<SideMessage['steps']> = failed?.steps ?? [];
    let answered = false;
    let interrupted: string | undefined;
    // After a response cut off mid-thinking (see lib/cutThinking).
    let carried: string | undefined;
    let cutThoughts = 0;
    for (let step = 1; ; step++) {
      const final = wrapUp;
      stepController = new AbortController();
      if (controller.signal.aborted) throw new Error('Stopped');
      const signal = stepController.signal;
      const before = content.length;
      failedAt = before;
      const reply: SideMessage = { id: replyId, role: 'assistant', content: withInlineThoughts(content), createdAt: 0, status: 'streaming' };
      const asked = joined(history, await buildWire(unitsOf([...thread, reply]), [], { ...wire, tagged: false }), request);
      const messages = carried ? withRequest(asked, carried) : asked;
      const taken = new Set(content.flatMap((p) => (p.type === 'tool' ? [p.id] : [])));
      let firstChunkAt = 0;
      let chars = 0;
      const watch = new ThinkingWatch();
      const chunk = (n: number) => {
        firstChunkAt ||= Date.now();
        chars += n;
        showSoon();
      };
      let result: StreamResult | undefined;
      try {
        // Raced against the step's signal, so Stop and Answer now don't wait on a slow provider.
        result = await untilAborted(getAdapter(endpoint.type).stream({
          endpoint,
          apiKey,
          model,
          // Answering now shouldn't mean a long think first.
          effort: (final || cutThoughts > 1) && effort ? effort.levels[0] : effortLevel,
          system,
          tools: withTools ? offered : undefined,
          cacheKey: chatId,
          messages: final ? withRequest(messages, ANSWER_NOW) : messages,
          signal,
          onToken: (token) => {
            if (signal.aborted) return;
            watch.onToken(token);
            thoughtDone();
            content = withText(content, token);
            chunk(token.length);
          },
          onReasoning: (token) => {
            if (signal.aborted) return;
            watch.onReasoning(token);
            thinkingSince ||= Date.now();
            content = withReasoning(content, token);
            chunk(token.length);
          },
          onToolDraft: (draft) => {
            if (signal.aborted) return;
            thoughtDone();
            const partId = drafts.get(draft.index)?.partId ?? (taken.has(draft.id) ? `${draft.id}_${uid()}` : draft.id);
            drafts.set(draft.index, { draft, partId });
            chunk(0);
          },
        }), signal);
      } catch (e) {
        // Cut short to answer now; the answer follows as the next response.
        if (final || !wrapUp || controller.signal.aborted) throw e;
      }
      if (controller.signal.aborted) throw new Error('Stopped');
      failedAt = undefined;
      thoughtDone();
      // A finished call keeps its draft's id, so its row stays as it was (opened or not).
      const drafted = new Map([...drafts.values()].map((d) => [d.draft.id, d.partId]));
      drafts.clear();
      content = content.filter((p) => !isDraft(p));
      if (!result) {
        // The step's thoughts stay; text the answer will replace goes.
        content = content.filter((p, i) => i < before || p.type !== 'text');
        show();
        continue;
      }

      const toolChars = result.toolCalls.reduce((n, c) => n + c.name.length + JSON.stringify(c.input).length, 0);
      const stats = stepStats(result.usage, chars + toolChars, firstChunkAt ? Date.now() - firstChunkAt : 0);
      if (stats) {
        steps = [...steps, stats];
        update({ steps, stats: replyStats(steps) });
      }
      // The side chat sends the chat's history as it stands, so there's no making room by compressing.
      const cut = cutOff(result, endpoint, model);
      if (cut === 'context') {
        interrupted = WINDOW_FULL;
        break;
      }
      if (cut === 'output' && !result.toolCalls.length) {
        const thoughts = watch.unfinished();
        if (thoughts != null && !final && cutThoughts < THINKING_RETRIES) {
          if (watch.inline) content = withText(content, CLOSE_THINKING);
          carried = continueThinking(thoughts);
          cutThoughts++;
          show();
          continue;
        }
        answered = true;
        interrupted = OUTPUT_CUT_OFF;
        break;
      }
      carried = undefined;
      cutThoughts = 0;
      if (final || !withTools || !result.toolCalls.length) {
        answered = !!messageText({ content: withInlineThoughts(content.slice(before)) }).trim();
        if (final && !answered) interrupted = 'Stopped without an answer';
        break;
      }
      const { maxSteps } = useSettings.getState();
      if (maxSteps && step >= maxSteps) {
        interrupted = `Stopped after ${maxSteps} rounds of tool calls`;
        break;
      }

      const stepId = uid();
      const { toolCalls, thinking, reasoningField } = result;
      const calls = toolCalls.map((c, i): ToolPart => ({
        type: 'tool',
        id: drafted.get(c.id) ?? (taken.has(c.id) ? `${c.id}_${uid()}` : c.id),
        name: c.name,
        input: c.input,
        status: 'running',
        step: stepId,
        ...(c.signature ? { signature: c.signature } : {}),
        ...(i === 0 && thinking ? { thinking } : {}),
        ...(i === 0 && reasoningField ? { reasoningField } : {}),
      }));
      content = [...content, ...calls];
      show();
      const settle = (call: ToolPart, patch: Partial<ToolPart>) => {
        content = content.map((p) => (p.type === 'tool' && p.id === call.id ? { ...p, ...patch } : p));
        show();
      };
      for (const call of calls) {
        if (signal.aborted) {
          settle(call, { status: 'error', output: 'Not run: the user asked for an answer now.' });
          continue;
        }
        if (cut === 'output' && '_raw' in call.input) {
          settle(call, { status: 'error', output: CALL_CUT_OFF });
          continue;
        }
        const started = Date.now();
        const outcome = await executeTool(call, { signal, conversationId: chatId, messageId: replyId, step: stepId, budget, side: { grants, chats } });
        settle(call, {
          status: outcome.isError ? 'error' : 'done',
          output: outcome.output,
          durationMs: Date.now() - started,
          ...(outcome.images?.length ? { images: outcome.images } : {}),
          ...(outcome.sources?.length ? { sources: outcome.sources } : {}),
        });
        if (controller.signal.aborted) throw new Error('Stopped');
      }
    }
    finish(
      answered || interrupted
        ? { status: 'done', interrupted }
        : { status: 'error', error: 'The model didn’t answer. Try again, or with another model.' }
    );
  } catch (e) {
    thoughtDone();
    if (controller.signal.aborted) finish({ status: 'done', interrupted: 'Stopped by user' });
    else finish({ status: 'error', error: e instanceof Error ? e.message : String(e), failedAt });
  } finally {
    controllers.delete(chatId);
    wrapUps.delete(chatId);
  }
}
