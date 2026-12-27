import { useEffect, useMemo, useState } from 'react';
import { useChats, type Conversation } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { desktopConfig } from '@/platform/desktop';
import { estimateInstructions } from './instructionEstimate';
import { useMemory } from '@/store/memory';
import { resolveBudget, useSettings } from '@/store/settings';
import { useTokenRatios } from '@/store/tokenRatios';
import { useUI } from '@/store/ui';
import { useBackends } from '@/store/backends';
import { useRun } from './devices/runs';
import { compressionTimes, historyUnits, tokensOf, visibleTokens } from './context';
import { rolePrompt, roleTools } from './orchestration';
import { realTokens, seedMeasure } from './contextSize';
import { availableTools } from './tools';
import { systemPrompt } from './tools/prompt';

/** Estimated tokens the next request would send, by part, against the model's budget. */
export type ContextUsage = {
  system: number;
  tools: number;
  messages: number;
  budget: number;
  /** How many times the chat's history was compressed; unset where a remote backend manages it. */
  compressed?: number;
  remote?: boolean;
  estimated?: boolean;
};

const STREAM_REFRESH_MS = 1000;

/**
 * The conversation, kept current when a message is added or a reply ends but refreshed at most
 * once a second while a reply streams in: counting the whole history's tokens on every streamed
 * token (and re-rendering the screen with it) took frames from everything else.
 */
export function useThrottledConversation(id: string | null) {
  const read = () => (id ? useChats.getState().conversations[id] : undefined);
  const [conversation, setConversation] = useState<Conversation | undefined>(read);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      setConversation(read());
    };
    refresh();
    if (!id) return;
    const shape = (c?: Conversation) => `${c?.messages.length}:${c?.messages.at(-1)?.status}`;
    const unsubscribe = useChats.subscribe((s, prev) => {
      const c = s.conversations[id];
      const before = prev.conversations[id];
      if (c === before) return;
      if (shape(c) !== shape(before)) refresh();
      else timer ??= setTimeout(refresh, STREAM_REFRESH_MS);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return conversation?.id === id ? conversation : undefined;
}

/** What each chat's meter last said, shown until it's been worked out again. */
const lastShown = new Map<string, ContextUsage>();
const SHOWN_MAX = 50;

/**
 * Context usage of a chat (or the new-chat state) with the selected model, or null when `enabled`
 * is off or no model is selected. It counts the chat's whole history, the prompt and every tool, so
 * it waits for the app to be idle after a chat opens, and does nothing while the screen isn't
 * `active`.
 */
export function useContextUsage(conversationId: string | null, enabled: boolean, active = true): ContextUsage | null {
  const key = conversationId ?? '';
  const wanted = enabled && active;
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!wanted) return;
    const idle = requestIdleCallback(() => setSettled(key), { timeout: 1000 });
    return () => {
      cancelIdleCallback(idle);
      setSettled(null);
    };
  }, [key, wanted]);
  const ready = wanted && settled === key;
  const usage = useCountedUsage(conversationId, ready);
  useEffect(() => {
    if (!ready || !usage) return;
    lastShown.delete(key);
    lastShown.set(key, usage);
    if (lastShown.size > SHOWN_MAX) lastShown.delete(lastShown.keys().next().value!);
  });
  return ready ? usage : enabled ? (lastShown.get(key) ?? null) : null;
}

/** Same rough estimates the agent loop compresses by. */
function useCountedUsage(conversationId: string | null, enabled: boolean): ContextUsage | null {
  const { run, endpoints, active } = useRun(conversationId);
  const conversation = useThrottledConversation(enabled ? conversationId : null);
  const streaming = conversation?.messages.find((m) => m.status === 'streaming');
  const role = !run ? streaming?.orchestration?.role : undefined;
  const pair = useSettings((s) => role && s.orchestrators.find((p) => p.id === conversation?.orchestratorId));
  const endpoint = endpoints.find((e) => e.id === (pair && role ? pair[role].endpointId : active?.endpointId));
  const model = role ? streaming?.orchestration?.model : active?.model;
  const withTools = useSettings((s) => s.tools);
  const disabledTools = useSettings((s) => s.disabledTools);
  const memory = useSettings((s) => s.memory);
  const customInstructions = useSettings((s) => s.customInstructions);
  const memories = useMemory((s) => s.memories);
  const newChatMemoryOff = useUI((s) => s.newChatMemoryOff);
  const selectedBackend = useBackends((s) => s.selected);
  const backendId = useChats((s) => conversationId ? s.conversations[conversationId]?.backendId ?? 'local' : selectedBackend);
  const remote = !run && backendId !== 'local';
  const budget = endpoint && model ? resolveBudget(endpoint, model) : null;

  const replyId = streaming?.id;
  const count = conversation?.messages.length ?? 0;
  // Never stat a linked folder during render. Start with the rest of the prompt and add
  // its instruction section once the desktop host answers. Sending still reads fresh files.
  const newProject = useUI((s) => s.newChatProjectId);
  const projectId = conversationId ? conversation?.projectId : newProject;
  const device = desktopConfig()?.deviceId;
  const folder = useProjects((s) => projectId && device ? s.projects[projectId]?.folders?.[device] : undefined);
  const [estimate, setEstimate] = useState<{ folder: string; section: string }>();
  const instructions = estimate?.folder === folder ? estimate?.section ?? '' : '';
  const shouldRead = enabled && !remote && !!budget && withTools;
  useEffect(() => {
    if (!shouldRead || !folder) return;
    const controller = new AbortController();
    const { signal } = controller;
    void estimateInstructions(folder, signal).then((section) => {
      if (!signal.aborted) setEstimate({ folder, section });
    });
    return () => controller.abort();
  }, [folder, shouldRead, conversationId, replyId, count]);
  // Refreshed when a message starts or a reply ends (the web and shell tools can come and go),
  // not on every streamed token.
  const overhead = useMemo(() => {
    if (!enabled || remote || !budget) return { system: 0, tools: 0 };
    const offered = withTools ? availableTools(conversationId) : [];
    const tools = role ? roleTools(offered, role) : offered;
    const allowed = role === 'planner' ? new Set(tools.map((t) => t.name)) : undefined;
    return {
      system: tokensOf(systemPrompt(conversationId, tools.length > 0, instructions, allowed) ?? '') + (role ? tokensOf(rolePrompt[role]) : 0),
      tools: tools.length ? tokensOf(JSON.stringify(tools)) : 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, remote, budget, withTools, disabledTools, memory, memories, newChatMemoryOff, customInstructions, conversationId, replyId, count, instructions, projectId, role]);

  const messages = useMemo(() => {
    if (!enabled || remote || !conversation) return 0;
    // A planner is sent the executor's work in brief (see lib/chat).
    const brief = role === 'planner' && endpoint && model ? JSON.stringify([endpoint.id, model]) : undefined;
    return visibleTokens(historyUnits(conversation, replyId), conversation.compressions ?? [], conversation.notes, brief);
  }, [enabled, remote, conversation, replyId, role, endpoint, model]);

  // Read against what the server counted for this chat's last request, as the agent loop does; the
  // difference shows as history.
  const ratio = useTokenRatios((s) => (model ? s.models[model] : undefined));
  const estimated = overhead.system + overhead.tools + messages;
  const real = useMemo(() => {
    if (!enabled || remote || !conversationId || !model || !conversation) return 0;
    const key = role === 'executor' ? conversationId + ':executor' : conversationId;
    seedMeasure(key, model, conversation.messages);
    return realTokens(key, model, estimated);
    // The ratio is what realTokens goes by for a model new to the chat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, remote, conversationId, model, conversation, role, estimated, ratio]);

  if (remote) {
    const context = conversation?.remote?.context;
    return enabled && context?.budget ? { system: 0, tools: 0, messages: context.used, budget: context.budget, estimated: context.estimated, remote: true } : null;
  }
  if (!enabled || !budget) return null;
  return { ...overhead, messages: Math.max(messages, real - overhead.system - overhead.tools), budget, compressed: compressionTimes(conversation?.compressions) };
}
