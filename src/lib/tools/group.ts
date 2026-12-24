import { HANDOFF } from '../orchestration';
import { pluginOfTool } from '../plugins/catalog';
import { LOCAL_TOOL_GROUPS, WEB_TOOLS } from './catalog';
import { TOOL_DESCRIBE, TOOL_SEARCH } from './deferred';
import { callTool } from './describe';

const GROUPS = new Map<string, string>([
  ...[...LOCAL_TOOL_GROUPS.flatMap((g) => g.tools), ...WEB_TOOLS].flatMap((t) => t.names.map((n) => [n, t.title] as const)),
  ...['memory_save', 'memory_update', 'memory_forget', 'memory_search'].map((n) => [n, 'Memory'] as const),
  ...['search_chats', 'read_chat'].map((n) => [n, 'Past chats'] as const),
  ...['spawn_agent', 'message_agent'].map((n) => [n, 'Subagents'] as const),
  ...['skill_view', 'skill_manage'].map((n) => [n, 'Skills'] as const),
  ...[TOOL_SEARCH, TOOL_DESCRIBE].map((n) => [n, 'Look up tools'] as const),
  [HANDOFF, 'Hand over the work'],
]);

/** What a call is counted under: its tool's title, or the plugin it belongs to. */
export function toolGroup(name: string, input: Record<string, unknown>) {
  const tool = callTool(name, input);
  return GROUPS.get(tool) ?? pluginOfTool(tool)?.title ?? tool;
}
