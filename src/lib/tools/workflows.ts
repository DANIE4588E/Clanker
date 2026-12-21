import { useChats } from '@/store/chats';
import { useFlowHistory, useWorkflows } from '@/store/workflows';
import { uid } from '../storage';
import { saveWorkflow } from '../workflows/library';
import { launchWorkflow } from '../workflows/launch';
import type { Workflow } from '../workflows/types';
import type { Tool } from './index';

const project = (chat: string) => useChats.getState().conversations[chat]?.projectId;
const available = (chat: string) =>
  Object.values(useWorkflows.getState().workflows).filter((w) => !w.projectId || w.projectId === project(chat));
function find(chat: string, id: string) {
  const found = available(chat).filter((w) => w.id === id || w.slug === id);
  if (found.length !== 1) throw Error('Use a unique workflow id from workflow_list.');
  return found[0];
}
const identifier = { type: 'string', description: 'Workflow id from workflow_list.' };
const definition = {
  type: 'string',
  description:
    'JSON string: {name,slug,inputs:[{name,label?,required?,default?}],steps:[{id,title,kind,text?,model?,condition?,loop?}],edges:[{from,to,when?}]}. Lowercase hyphenated slug. Inputs are plain text exactly as typed: when one needs a specific form (a full version from "beta34", a branch name from "the dev branch"), have the agent step that uses it work that out rather than expecting the exact form. kind agent, shell, python, javascript, condition, join or loop. Agent text and condition operands use {{inputs.prompt}}, {{inputs.name}}, {{steps.id.output}}, {{steps.id.json.field}}, {{steps.id.exitCode}}, {{loop.item}}. Scripts receive data as workflow in Python/JS, $workflow in PowerShell, $WORKFLOW_JSON in POSIX; never interpolate. condition:{left,op:set|equals|contains|gt|lt,right?} edges when "true" or "false". loop:{limit:1..50,items?:array expression,graph:{steps,edges}}. No cycles. Separate roots run concurrently. Join waits for active paths.',
};
const result = (data: unknown) => ({ output: JSON.stringify(data) });
export const WORKFLOW_TOOLS: Tool[] = [
  {
    name: 'workflow_list',
    description: 'List global and current project workflows.',
    parameters: { type: 'object', properties: {} },
    async run(_, c) {
      return result(
        available(c.conversationId).map(({ id, name, slug, inputs, projectId }) => ({ id, name, slug, inputs, projectId })),
      );
    },
  },
  {
    name: 'workflow_inspect',
    description: 'Read a workflow graph before editing it.',
    parameters: { type: 'object', properties: { id: identifier }, required: ['id'] },
    async run(a, c) {
      return result(find(c.conversationId, a.id));
    },
  },
  ...(['create', 'update'] as const).map((action): Tool => ({
    name: `workflow_${action}`,
    description: `${action === 'create' ? 'Create' : 'Replace'} a reusable visual workflow without running or approving it.`,
    parameters: {
      type: 'object',
      properties:
        action === 'create'
          ? { definition, global: { type: 'boolean', description: 'Available everywhere instead of only in this project.' } }
          : { id: identifier, definition, updatedAt: { type: 'number', description: 'Timestamp from workflow_inspect.' } },
      required: action === 'create' ? ['definition'] : ['id', 'definition', 'updatedAt'],
    },
    async run(a, c) {
      const old = action === 'update' ? find(c.conversationId, a.id) : undefined;
      const { name, slug, inputs = [], steps, edges = [] } = JSON.parse(a.definition) as Workflow;
      return result(
        saveWorkflow({
          id: old?.id ?? uid(),
          name,
          slug,
          inputs,
          steps,
          edges,
          updatedAt: old ? a.updatedAt : 0,
          projectId: old ? old.projectId : a.global ? undefined : project(c.conversationId),
        }),
      );
    },
  })),
  {
    name: 'workflow_run',
    description:
      'Start a saved workflow only when requested. If review is needed, direct the user to View run. Never grant trust yourself.',
    parameters: {
      type: 'object',
      properties: { id: identifier, inputs: { type: 'string', description: 'JSON string mapping input names to strings.' } },
      required: ['id'],
    },
    async run(a, c) {
      const w = find(c.conversationId, a.id);
      const { runId } = launchWorkflow(
        { workflowId: w.id, chatId: c.conversationId, inputs: JSON.parse(a.inputs || '{}') },
        undefined,
        c.messageId,
      );
      return result({ runId, status: useFlowHistory.getState().runs[runId].status });
    },
  },
  {
    name: 'workflow_status',
    description: 'Inspect a workflow run started in this chat.',
    parameters: { type: 'object', properties: { runId: { type: 'string' } }, required: ['runId'] },
    async run(a, c) {
      const r = useFlowHistory.getState().runs[a.runId];
      if (!r || r.chatId !== c.conversationId) throw Error('Run not found in this chat on this device.');
      return result({
        status: r.status,
        error: r.error,
        steps: r.logs.slice(-20).map((l) => ({ key: l.key, status: l.status, output: l.output?.slice(-1000) })),
      });
    },
  },
];
