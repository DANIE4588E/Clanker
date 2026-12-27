import { messageText, useChats, withReasoning, withText, type Message } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { useSwarms } from '@/store/swarms';
import { untilAborted } from '../abort';
import { readAttachmentBase64 } from '../attachments';
import { withRequest } from '../chat';
import { buildWire, CHARS_PER_TOKEN, tokensOf, unitsOf } from '../context';
import { compressionLimits, cutOff, OUTPUT_CUT_OFF } from '../contextSize';
import { CLOSE_THINKING, continueThinking, THINKING_RETRIES, ThinkingWatch } from '../cutThinking';
import { getAdapter, ProviderError, type ContentPart, type Endpoint, type StreamResult, type ToolSpec, type ToolPart } from '../providers';
import { modelMediaInputs, optionsForModel } from '../providers/modelOptions';
import { workspaceFor } from '../projects';
import { apiKeys, uid } from '../storage';
import { availableTools, executeTool } from '../tools';
import { subagentSystemPrompt } from '../tools/prompt';
import { SWARM_TOOL_NAMES, swarmBoardSpec } from '../tools/swarm';
import {
  buildPlannerPrompt,
  buildPlannerSystem,
  buildVerifierPrompt,
  buildVerifierSystem,
  buildWorkerPrompt,
  buildWorkerSystem,
  clipText,
  pathInScope,
  roleModelFor,
  writePathsOf,
  ZERO_STATS,
  type SwarmRole,
  type SwarmRun,
} from './core';
import { orchestrateSwarm, type SwarmModelPort, type SwarmStorePort, type SwarmTaskOutcome, type TokenCounts } from './orchestrator';

/**
 * Real model and tool execution for /megaswarm. Each role gets the smallest context that can do
 * its job: the lead plans from the goal and a short chat digest with no tools, workers get their
 * task plus only their dependencies' reports, and the lead verifies with inspection and shell tools.
 * Workers never see the chat transcript or each other's tool loops, which is where a swarm saves
 * most of its tokens compared with broadcasting every step.
 */

const ELIDED = '[Output elided to save context. Run the tool again if you need it.]';

/** Whether a provider rejected the request because the prompt is longer than its window. */
function isOverflow(e: unknown) {
  if (!(e instanceof Error)) return false;
  if (e instanceof ProviderError && e.status && ![400, 413, 422, 500].includes(e.status)) return false;
  return /context.{0,20}(length|window|limit|size)|too long|too many tokens|maximum.{0,30}(tokens|length)|token limit|exceeds?.{0,40}(context|tokens)|input length/i.test(e.message);
}

/** Only the tools a swarm role should have: workspace tools, no delegation, no board, no user. */
function swarmTools(conversationId: string, role: 'worker' | 'verifier'): ToolSpec[] {
  const settings = useSettings.getState();
  const excluded = new Set([
    'spawn_agent',
    'message_agent',
    'board_view',
    'board_add',
    'board_update',
    'board_delete',
    'board_start',
    'present_files',
    'ask_user',
    ...SWARM_TOOL_NAMES,
  ]);
  if (role === 'verifier') {
    // Verification inspects and runs checks; it never edits source files itself.
    for (const name of ['write_file', 'edit_file', 'move_path', 'delete_path', 'transfer_file']) excluded.add(name);
  }
  const base = availableTools(conversationId, { agentDepth: Math.max(1, settings.subagentMaxDepth) });
  const tools = base.filter((t) => !excluded.has(t.name));
  if (role === 'worker') tools.push(swarmBoardSpec);
  return tools;
}

const sizeOf = (content: ContentPart[]) => {
  let n = 0;
  for (const p of content) {
    if (p.type === 'text' || p.type === 'thought') n += p.text.length;
    else if (p.type === 'tool') n += JSON.stringify(p.input).length + (p.output?.length ?? 0) + (p.images?.length ?? 0) * 3000;
  }
  return n / CHARS_PER_TOKEN;
};

function trimContent(content: ContentPart[], trigger: number, target: number): ContentPart[] {
  if (sizeOf(content) <= trigger) return content;
  const next = [...content];
  const tools = next.flatMap((p, i) => (p.type === 'tool' && p.output && p.output !== ELIDED ? [i] : []));
  for (const i of tools.slice(0, -1)) {
    if (sizeOf(next) <= target) break;
    const p = next[i] as ToolPart;
    next[i] = { ...p, output: ELIDED, images: undefined };
  }
  return next;
}

function reportOf(content: ContentPart[]): string {
  return messageText({ content })
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/<note>[\s\S]*?<\/note>/g, '')
    .trim();
}

/** Rough character count of one request, used only when a provider reports no usage. */
const promptChars = (system: string, tools: ToolSpec[], messages: unknown) =>
  system.length + (tools.length ? JSON.stringify(tools).length : 0) + JSON.stringify(messages).length;

function tokensOfStep(result: StreamResult, chars: number, estimatedInput: number): TokenCounts {
  return {
    calls: 1,
    input: result.usage?.input ?? Math.ceil(estimatedInput / CHARS_PER_TOKEN),
    output: result.usage?.output ?? Math.ceil(chars / CHARS_PER_TOKEN),
    cached: result.usage?.cached ?? 0,
  };
}

function addTokens(total: TokenCounts, part: TokenCounts | undefined) {
  if (!part) return;
  total.calls += part.calls;
  total.input += part.input;
  total.output += part.output;
  total.cached += part.cached;
}

type ModelPick = { endpoint: Endpoint; model: string; effort?: string };

/** The model and reasoning level one role's calls go to. */
function pickModel(run: SwarmRun, role: SwarmRole): ModelPick {
  const settings = useSettings.getState();
  const spec = roleModelFor(run, role);
  // A provider deleted since the run started falls back to the run's own endpoint.
  const endpoint =
    settings.endpoints.find((e) => e.id === spec.endpointId) ?? settings.endpoints.find((e) => e.id === run.endpointId);
  if (!endpoint) throw new Error(`The model provider for this swarm (${spec.endpointId}) is no longer set up.`);
  const model =
    endpoint.id === spec.endpointId || !endpoint.models?.length || endpoint.models.includes(spec.model)
      ? spec.model
      : endpoint.models[0];
  const levels = endpoint.efforts?.[model];
  // A level the chosen model never advertised is dropped rather than sent and rejected.
  let effort: string | undefined = spec.effort && levels?.includes(spec.effort) ? spec.effort : undefined;
  if (!effort) {
    // Fall back to the model's own configured effort, or its lowest level when it has no setting.
    const fromSettings = settings.efforts[`${endpoint.id}/${model}`];
    effort = fromSettings && levels?.includes(fromSettings) ? fromSettings : levels?.[0];
  }
  return { endpoint, model, effort };
}

type LoopOptions = {
  run: SwarmRun;
  endpoint: Endpoint;
  model: string;
  effort?: string;
  system: string;
  prompt: string;
  tools: ToolSpec[];
  signal: AbortSignal;
  /** Workspace write scope for workers; null leaves writes unrestricted (verifier never writes). */
  scope: string[] | null;
  agentId: string;
  taskId?: string;
  /** Key for read-before-write tracking; fresh per task so ownership doesn't leak between tasks. */
  observerId: string;
  cacheKey: string;
  maxSteps: number;
};

type LoopResult = {
  text: string;
  files: string[];
  tokens: TokenCounts;
  interrupted?: string;
  blockedReason?: string;
};

async function runLoop(opts: LoopOptions): Promise<LoopResult> {
  const { run, endpoint, model, effort, system, prompt, tools, signal } = opts;
  const settings = useSettings.getState();
  const apiKey = (await apiKeys.get(endpoint.id)) ?? undefined;
  const contextWindow = endpoint.contexts?.[model];
  const budget = endpoint.budgets?.[model] ?? Math.max(8000, contextWindow ?? 72_000);
  const limits = compressionLimits(endpoint, model, budget, settings.compression);
  const overhead = tokensOf(system) + (tools.length ? tokensOf(JSON.stringify(tools)) : 0) + tokensOf(prompt);
  const base64Cache = new Map<string, string | null>();
  const readBase64 = async (file: string) => {
    if (!base64Cache.has(file)) base64Cache.set(file, await readAttachmentBase64(file).catch(() => null));
    return base64Cache.get(file)!;
  };
  const wire = {
    endpointType: endpoint.type,
    mediaInputs: modelMediaInputs(endpoint, optionsForModel(endpoint, model)),
    withTools: tools.length > 0,
    tagged: false,
    readBase64,
  };

  const history = (): Message[] => [
    { id: `${opts.observerId}-brief`, role: 'user', content: [{ type: 'text', text: prompt }], createdAt: run.createdAt, status: 'done' },
    { id: `${opts.observerId}-reply`, role: 'assistant', content, createdAt: run.createdAt, status: 'streaming' },
  ];

  let content: ContentPart[] = [];
  const files = new Set<string>();
  const totals: TokenCounts = ZERO_STATS();
  let blockedReason: string | undefined;
  let interrupted: string | undefined;
  let reportFrom = 0;
  // After a response cut off mid-thinking (see lib/cutThinking).
  let carried: string | undefined;
  let cutThoughts = 0;

  for (let step = 1; step <= opts.maxSteps; step++) {
    if (signal.aborted) throw new Error('Stopped');
    content = trimContent(content, Math.max(500, limits.trigger - overhead), Math.max(300, limits.target - overhead));
    const before = content.length;
    const taken = new Set(content.flatMap((p) => (p.type === 'tool' ? [p.id] : [])));
    let chars = 0;
    let result: StreamResult | undefined;
    let windowFull = false;
    const asked = await buildWire(unitsOf(history()), [], wire);
    const messages = carried ? withRequest(asked, carried) : asked;
    const watch = new ThinkingWatch();
    const estimatedInput = promptChars(system, tools, messages);

    for (let attempt = 0; ; attempt++) {
      try {
        result = await untilAborted(
          getAdapter(endpoint.type).stream({
            endpoint,
            apiKey,
            model,
            effort: cutThoughts > 1 && effort ? (endpoint.efforts?.[model]?.[0] ?? effort) : effort,
            system,
            tools: tools.length ? tools : undefined,
            cacheKey: opts.cacheKey,
            messages,
            signal,
            onToken: (token) => {
              if (signal.aborted) return;
              watch.onToken(token);
              chars += token.length;
              content = withText(content, token);
            },
            onReasoning: (token) => {
              if (signal.aborted) return;
              watch.onReasoning(token);
              chars += token.length;
              content = withReasoning(content, token);
            },
          }),
          signal
        );
        break;
      } catch (e) {
        // Provider-side overflow without a reported truncation: drop more tool output and retry once.
        const retry = attempt < 2 && !signal.aborted && isOverflow(e) && sizeOf(content) > 100;
        if (!retry) throw e;
        content = trimContent(content, 0, sizeOf(content) / 2);
      }
    }
    if (signal.aborted) throw new Error('Stopped');
    if (!result) throw new Error('The model returned no response.');
    addTokens(totals, tokensOfStep(result, chars, estimatedInput));

    const cut = cutOff(result, endpoint, model);
    if (cut === 'context') {
      if (sizeOf(content) > 100) {
        content = trimContent(content, 0, sizeOf(content) / 2);
        continue;
      }
      windowFull = true;
    }
    const thoughts = cut === 'output' && !result.toolCalls.length ? watch.unfinished() : undefined;
    if (thoughts != null && cutThoughts < THINKING_RETRIES && step < opts.maxSteps) {
      if (watch.inline) content = withText(content, CLOSE_THINKING);
      carried = continueThinking(thoughts);
      cutThoughts++;
      continue;
    }
    carried = undefined;
    cutThoughts = 0;
    if (windowFull || (cut === 'output' && !result.toolCalls.length)) {
      interrupted = windowFull ? 'Context window full' : OUTPUT_CUT_OFF;
      reportFrom = before;
      break;
    }

    if (!result.toolCalls.length || !tools.length) {
      reportFrom = before;
      break;
    }
    if (step === opts.maxSteps) {
      interrupted = `Stopped after ${opts.maxSteps} rounds of tool calls`;
      reportFrom = before;
      break;
    }

    const stepId = uid();
    const { toolCalls, thinking, reasoningField } = result;
    const calls = toolCalls.map((c, i): ToolPart => ({
      type: 'tool',
      id: taken.has(c.id) ? `${c.id}_${uid()}` : c.id,
      name: c.name,
      input: c.input,
      status: 'running',
      step: stepId,
      ...(c.signature ? { signature: c.signature } : {}),
      ...(i === 0 && thinking ? { thinking } : {}),
      ...(i === 0 && reasoningField ? { reasoningField } : {}),
    }));
    content = [...content, ...calls];
    const settle = (call: ToolPart, patch: Partial<ToolPart>) => {
      content = content.map((p) => (p.type === 'tool' && p.id === call.id ? { ...p, ...patch } : p));
    };
    for (const call of calls) {
      if (signal.aborted) {
        settle(call, { status: 'error', output: 'Not run: stopped.' });
        continue;
      }
      // Scope guard: file tools may only touch the paths the task owns.
      const paths = writePathsOf(call.name, call.input);
      if (opts.scope !== null && paths && paths.some((p) => !pathInScope(p, opts.scope!))) {
        const outside = paths.filter((p) => !pathInScope(p, opts.scope!));
        settle(call, {
          status: 'error',
          output: `Not run: ${outside.join(', ')} is outside your task's write scope (${opts.scope.length ? opts.scope.join(', ') : 'read-only task'}). Only modify files in your scope; leave this for the task that owns it, or note it in your report.`,
        });
        continue;
      }
      if (call.name === 'swarm_board' && call.input.action === 'block' && typeof call.input.text === 'string') {
        blockedReason = clipText(call.input.text, 500);
      }
      const started = Date.now();
      const outcome = await executeTool(call, {
        signal,
        conversationId: run.conversationId,
        messageId: run.messageId ?? run.id,
        step: stepId,
        budget,
        agent: { id: opts.observerId, depth: 1 },
        swarm: { runId: run.id, agentId: opts.agentId, taskId: opts.taskId ?? '' },
        // A worker's calls aren't on screen to be allowed.
        unattended: true,
      });
      for (const f of outcome.files ?? []) files.add(f);
      settle(call, {
        status: outcome.isError ? 'error' : 'done',
        output: outcome.output,
        durationMs: Date.now() - started,
        ...(outcome.images?.length ? { images: outcome.images } : {}),
        ...(outcome.files?.length ? { files: outcome.files } : {}),
        ...(outcome.sources?.length ? { sources: outcome.sources } : {}),
      });
    }
  }

  const text = reportOf(content.slice(reportFrom)) || reportOf(content);
  return { text, files: [...files], tokens: totals, interrupted, blockedReason };
}

/** Recent chat turns for the planner, leaving out the swarm's own goal message and noise. */
function chatDigest(conversationId: string): string {
  const chat = useChats.getState().conversations[conversationId];
  const messages = (chat?.messages ?? []).filter((m) => m.status !== 'error');
  const last = messages[messages.length - 1];
  const trimmed = last?.role === 'user' ? messages.slice(0, -1) : messages;
  return trimmed
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${clipText(messageText(m), 420)}`)
    .join('\n\n');
}

async function workspaceList(conversationId: string): Promise<string> {
  try {
    const entries = await workspaceFor(conversationId).walkAsync('', 81);
    if (!entries.length) return '(empty workspace)';
    return entries.slice(0, 60).map((e) => e.path).join('\n') + (entries.length > 60 ? '\n… (use list_files for more)' : '');
  } catch {
    return '(no workspace)';
  }
}

/** Real ports for orchestrateSwarm: model calls, role prompts, workspace tools and the swarm store. */
function modelPort(): SwarmModelPort {
  return {
    async plan(run, signal) {
      const pick = pickModel(run, 'planner');
      const system = buildPlannerSystem(run);
      const prompt = buildPlannerPrompt(run, chatDigest(run.conversationId), await workspaceList(run.conversationId));
      const out = await runLoop({
        run,
        ...pick,
        system,
        prompt,
        tools: [],
        signal,
        scope: null,
        agentId: 'lead',
        observerId: `${run.id}:lead:plan`,
        cacheKey: `${run.id}:plan`,
        maxSteps: 1,
      });
      return { raw: out.text, tokens: out.tokens };
    },

    async work(run, task, agent, attempt, signal) {
      const pick = pickModel(run, 'worker');
      const settings = useSettings.getState();
      const system = `${buildWorkerSystem(run)}\n\n${subagentSystemPrompt(run.conversationId, Math.max(1, settings.subagentMaxDepth))}`;
      const prompt = buildWorkerPrompt(run, task, attempt);
      const out = await runLoop({
        run,
        ...pick,
        system,
        prompt,
        tools: settings.tools ? swarmTools(run.conversationId, 'worker') : [],
        signal,
        scope: task.scope,
        agentId: agent.id,
        taskId: task.id,
        observerId: `${run.id}:${task.id}:attempt${attempt}`,
        cacheKey: `${run.id}:worker`,
        maxSteps: settings.maxSteps ?? 14,
      });
      const written = [...out.files];
      const outOfScope = written.filter((p) => !pathInScope(p, task.scope));
      const files = written.filter((p) => pathInScope(p, task.scope));
      const blocked = !!out.blockedReason;
      const interruptedNote = out.interrupted ? `\n\n[${out.interrupted}.]` : '';
      const summary = out.text ? `${out.text}${interruptedNote}` : blocked ? `Blocked: ${out.blockedReason}` : '';
      return {
        ok: !blocked && !!summary,
        summary,
        files,
        outOfScope,
        ...(blocked ? { blockedReason: out.blockedReason } : {}),
        ...(!summary || blocked ? { error: blocked ? out.blockedReason : out.interrupted || 'The worker finished without reporting.' } : {}),
        tokens: out.tokens,
      } satisfies SwarmTaskOutcome;
    },

    async verify(run, round, signal) {
      const pick = pickModel(run, 'verifier');
      const settings = useSettings.getState();
      const system = `${buildVerifierSystem(run)}\n\n${subagentSystemPrompt(run.conversationId, Math.max(1, settings.subagentMaxDepth))}`;
      const prompt = buildVerifierPrompt(run, round);
      const out = await runLoop({
        run,
        ...pick,
        system,
        prompt,
        tools: settings.tools ? swarmTools(run.conversationId, 'verifier') : [],
        signal,
        scope: null,
        agentId: 'lead',
        observerId: `${run.id}:verify${round}`,
        cacheKey: `${run.id}:verify`,
        maxSteps: Math.min(settings.maxSteps ?? 8, 8),
      });
      return { raw: out.text, tokens: out.tokens };
    },
  };
}

/** Starts (or resumes) one swarm run and drives it to a final state in the store. */
export async function runSwarm(runId: string, signal: AbortSignal): Promise<SwarmRun> {
  const port: SwarmStorePort = {
    load: (id) => useSwarms.getState().runs[id],
    commit: (id, fn) => {
      const next = useSwarms.getState().update(id, fn);
      if (!next) throw new Error(`Swarm run ${id} no longer exists.`);
      return next;
    },
  };
  return orchestrateSwarm(runId, port, modelPort(), signal);
}
