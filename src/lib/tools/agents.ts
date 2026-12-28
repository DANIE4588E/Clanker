import { friendlyModelName } from '@/lib/modelNames';
import { useChats } from '@/store/chats';
import { resolveTaskModel, useSettings, type ModelRef } from '@/store/settings';
import type { Endpoint, ToolSpec } from '../providers';
import type { Tool, ToolContext, ToolOutcome } from './index';

/**
 * The spawn_agent tool: the model hands a task to a subagent, which works on it with a fresh
 * context, its own tool loop and model, and reports back. The work itself is in lib/subagents,
 * which registers itself here, so this module stays free of the tool runner it depends on.
 */

export const SPAWN_AGENT = 'spawn_agent';
export const MESSAGE_AGENT = 'message_agent';

/**
 * Tools subagents don't get: they can't talk to the user, run the chat's plan, todos, goals or
 * study mode, manage the chat's history or memories, hand files to the user, start background
 * jobs, or work the phone, the computer or the chat's browser tab (several at once would fight
 * over them).
 */
export const SUBAGENT_EXCLUDED = [
  'ask_user',
  'exit_plan_mode',
  'todo_write',
  'goal_start',
  'goal_edit',
  'goal_delete',
  'goal_done',
  'enter_study_mode',
  'exit_study_mode',
  'compress',
  'decompress',
  'search_context',
  'retrieve_output',
  'context_status',
  'memory_save',
  'memory_update',
  'memory_forget',
  'skill_manage',
  'workflow_run',
  'workflow_stop',
  'workflow_create',
  'workflow_update',
  'schedule_create',
  'schedule_update',
  'schedule_delete',
  'board_delete',
  'board_start',
  'present_files',
  'job_output',
  'job_kill',
  'agent_request',
  'agent_message',
  'agent_follow_up',
  'agent_follow_up_cancel',
  'agent_status',
  'agent_instructions',
];

export const isSubagentExcluded = (name: string) =>
  SUBAGENT_EXCLUDED.includes(name) || name.startsWith('phone_') || name.startsWith('computer_') || name.startsWith('browser_');

export const SUBAGENT_REFUSAL =
  'Not run: subagents work on their own and can’t use this tool (asking the user, plans, todos, goals, study mode, history and memory changes, presenting files, background jobs and phone control stay with the chat’s agent). Do what you can and say in your report what the agent above should do.';

type Runner = (input: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome>;
let runner: Runner | null = null;
let messenger: Runner | null = null;
let lister: (conversationId: string) => string[] = () => [];

/** Called once by lib/subagents: starting subagents, messaging them, and listing a chat's working ones. */
export function setAgentRunner(run: Runner, message: Runner, list: (conversationId: string) => string[]) {
  runner = run;
  messenger = message;
  lister = list;
}

/** The chat's subagents still working in the background, one line each, for the context note. */
export const workingAgentLines = (conversationId: string) => lister(conversationId);

/** A model agents may pick, with the name they pick it by. */
export type AgentChoice = { key: string; ref: ModelRef; endpoint: Endpoint };

/**
 * The models agents may choose that still exist. Each goes by its model id; one offered by two
 * providers is told apart by the provider's name.
 */
export function agentChoices(): AgentChoice[] {
  const { endpoints, subagentModels } = useSettings.getState();
  const found = subagentModels.flatMap((ref) => {
    const hit = resolveTaskModel(endpoints, ref);
    return hit ? [{ ref, endpoint: hit.endpoint }] : [];
  });
  const count = new Map<string, number>();
  for (const c of found) count.set(c.ref.model, (count.get(c.ref.model) ?? 0) + 1);
  return found.map((c) => ({ ...c, key: (count.get(c.ref.model) ?? 0) > 1 ? `${c.endpoint.name}/${c.ref.model}` : c.ref.model }));
}

/** The model a subagent uses unless it picks one: the default set in Settings, else the chat's own. */
export function defaultAgentModel(conversationId: string): { endpoint: Endpoint; model: string } | null {
  const { endpoints, subagentModel } = useSettings.getState();
  const set = resolveTaskModel(endpoints, subagentModel);
  if (set) return set;
  const chat = useChats.getState().conversations[conversationId];
  const own = chat && endpoints.find((e) => e.id === chat.endpointId);
  return own && chat && own.models.includes(chat.model) ? { endpoint: own, model: chat.model } : null;
}

const DESCRIPTION_START =
  'Hand a task to a subagent: another agent with a fresh, empty context, your tools (minus asking the user, plans, todos, goals, history and memory changes, presenting files, background jobs and phone control) and the same workspace. You don’t see its steps, and it doesn’t see this chat.';
const DESCRIPTION_WHEN = [
  'By default, only start subagents when the user asked for them or agreed to them (a subagent: when its brief allows them); for a complex task where they would help, ask the user first. Custom or project instructions (AGENTS.md, CLAUDE.md) that say otherwise about subagents take precedence.',
  'Use subagents for work that splits into independent parts (researching several topics, going through many files, trying separate approaches) or that would flood your context with reading you only need the conclusion of. Do quick, small or tightly connected work yourself.',
].join(' ');
const DESCRIPTION_BRIEF =
  'The prompt is all a subagent knows: make it self-contained, with the goal, the relevant paths, names and constraints, what’s already known, and what the report should contain. Check what subagents report before relying on it.';

/** For the chat's own model: subagents work in the background and their reports come back as a message. */
const DESCRIPTION_BACKGROUND = [
  DESCRIPTION_START,
  'It starts in the background and this call returns at once with its id; its final report comes back to you in a message from the app when it finishes.',
  DESCRIPTION_WHEN,
  'Call spawn_agent several times in one response to start several at once (they run up to the parallelism limit). Don’t give parallel subagents the same files to change.',
  'Once you have delegated, usually end your response and let them work: you are woken with each report as it comes in, to review it while the others work on. Only carry on yourself with work that doesn’t overlap theirs, and don’t redo or check on what they are doing meanwhile.',
  DESCRIPTION_BRIEF,
].join(' ');

/** The tool as offered to an agent at `depth` (0: the chat's own model), or null when it can't start subagents. */
export function spawnAgentSpec(depth: number): ToolSpec | null {
  const { subagentMaxDepth, subagentParallelism } = useSettings.getState();
  // A parallelism limit of 0 turns subagents off.
  if (!(subagentParallelism > 0) || depth >= subagentMaxDepth) return null;
  const choices = agentChoices();
  const left = subagentMaxDepth - depth - 1;
  const nesting = left
    ? ` Subagents you start can start their own, ${left} more level${left === 1 ? '' : 's'} down.`
    : ' Subagents you start can’t start subagents of their own.';
  const properties: Record<string, unknown> = {
    description: { type: 'string', description: 'A short label for the task, 3–6 words, shown to the user (e.g. "Survey auth middleware").' },
    prompt: { type: 'string', description: 'The complete, self-contained brief for the subagent.' },
  };
  if (choices.length) {
    const names = choices.map((c) => `${c.key}${friendlyModelName(c.ref.model) && friendlyModelName(c.ref.model) !== c.ref.model ? ` (${friendlyModelName(c.ref.model)})` : ''}`);
    properties.model = {
      type: 'string',
      enum: choices.map((c) => c.key),
      description: `The model to run it on: ${names.join(', ')}. Leave it out for the default. Pick a smaller, faster model for simple lookups and a stronger one for hard reasoning.`,
    };
  }
  return {
    name: SPAWN_AGENT,
    description: DESCRIPTION_BACKGROUND + nesting,
    parameters: { type: 'object', properties, required: ['description', 'prompt'] },
  };
}

export const spawnAgent: Tool = {
  name: SPAWN_AGENT,
  description: DESCRIPTION_BACKGROUND,
  parameters: {
    type: 'object',
    properties: { description: { type: 'string' }, prompt: { type: 'string' }, model: { type: 'string' } },
    required: ['description', 'prompt'],
  },
  async run(input, ctx) {
    if (!runner) return { output: 'Subagents aren’t available here.', isError: true };
    return runner(input, ctx);
  },
};

export const messageAgent: Tool = {
  name: MESSAGE_AGENT,
  description: [
    'Reply to a question or send a needed correction to a direct child by id. Messages arrive between steps. If a decision belongs to the user, escalate before replying.',
    'Don’t micromanage: subagents work on their own and report when done, so don’t send status checks, encouragement, reminders of their brief or step-by-step directions.',
  ].join(' '),
  parameters: {
    type: 'object',
    properties: {
      agent: { type: 'string', description: 'The subagent’s id, as spawn_agent returned it.' },
      message: { type: 'string', description: 'What it needs to know or do differently, self-contained.' },
    },
    required: ['agent', 'message'],
  },
  async run(input, ctx) {
    if (!messenger) return { output: 'Subagents aren’t available here.', isError: true };
    return messenger(input, ctx);
  },
};

/** Leaf agents can still contact their parent. */
export const messageAgentSpec = (depth: number): ToolSpec | null =>
  depth > 0 || spawnAgentSpec(depth)
    ? {
        name: MESSAGE_AGENT,
        description: messageAgent.description + (depth ? ' To contact your own parent use agent="parent". Set wait=true for a blocker: you pause after this batch until your parent replies. Otherwise send only occasional useful milestones or replies and keep working.' : ''),
        parameters: depth ? {
          ...messageAgent.parameters,
          properties: {
            message: { type: 'string', description: 'A self-contained question, update or answer.' },
            agent: { type: 'string', description: '"parent" or a direct child id from spawn_agent.' },
            wait: { type: 'boolean', description: 'Only for parent questions needing an answer. Make this the last call of the step.' },
          },
        } : messageAgent.parameters,
      }
    : null;
