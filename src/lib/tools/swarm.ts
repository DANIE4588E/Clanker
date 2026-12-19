import { useSwarms } from '@/store/swarms';
import type { ToolSpec } from '../providers';
import { boardDelta, clipText } from '../swarm/core';
import type { Tool } from './index';

/**
 * swarm_board: the shared message board /megaswarm workers coordinate through. Reads return
 * only what changed since the worker's last cursor plus a compact task table, so checking the
 * board costs a few hundred tokens instead of replaying the whole run. Posts are short notes;
 * blocking records the reason on the worker's task and lets the scheduler retry or move on.
 */

export const SWARM_TOOL_NAMES = ['swarm_board'];

export const swarmBoardSpec: ToolSpec = {
  name: 'swarm_board',
  description:
    'Read or post on the swarm\'s shared message board. read returns the task table and only the messages after `since` (pass the cursor from your last read). post adds a short note or finding for the team (<= 500 characters). block records that your task cannot proceed and why; then end your turn with a short report. Use it sparingly: dependency reports are already in your brief.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['read', 'post', 'block'], description: 'What to do on the board.' },
      since: { type: 'integer', description: 'read: return only messages after this board cursor (0 or omit for the recent window).' },
      text: { type: 'string', description: 'post/block: the note, finding or blocker to share (<= 500 characters).' },
    },
    required: ['action'],
  },
};

export const swarmBoard: Tool = {
  name: 'swarm_board',
  description: swarmBoardSpec.description,
  parameters: swarmBoardSpec.parameters,
  async run(input, ctx) {
    const swarm = ctx.swarm;
    if (!swarm) return { output: 'Not run: swarm_board is only available to /megaswarm workers.', isError: true };
    const store = useSwarms.getState();
    const run = store.runs[swarm.runId];
    if (!run) return { output: 'Not run: this swarm run no longer exists.', isError: true };
    const action = typeof input.action === 'string' ? input.action.toLowerCase() : '';
    if (action === 'read') {
      const since = typeof input.since === 'number' && Number.isFinite(input.since) ? Math.max(0, Math.floor(input.since)) : 0;
      return { output: boardDelta(run, since, swarm.agentId).text };
    }
    const text = clipText(typeof input.text === 'string' ? input.text : '', 500);
    if (!text) return { output: 'Pass text: what to tell the team on the board.', isError: true };
    if (action === 'post') {
      const seq = store.post(swarm.runId, swarm.agentId, 'note', text, swarm.taskId);
      return { output: `Posted #${seq} on the swarm board.` };
    }
    if (action === 'block') {
      store.block(swarm.runId, swarm.taskId, swarm.agentId, text);
      return { output: `Recorded blocker on ${swarm.taskId}. End your turn now with a short report of what is blocked and what you tried.` };
    }
    return { output: `Unknown action "${String(input.action)}". Use read, post or block.`, isError: true };
  },
};

export const SWARM_TOOLS: Tool[] = [swarmBoard];
