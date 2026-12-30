import { pluginOfTool, pluginTools } from '../plugins/catalog';
import { HANDOFF } from '../orchestration';
import { callTarget, namesOf, queriesOf, TOOL_CALL, TOOL_DESCRIBE, TOOL_SEARCH } from './deferred';
import { todosOf } from './plan';
import { PLUGIN_LABELS } from './plugins';

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 60).trimEnd()}…` : text);

const linesOf = (v: unknown) => (typeof v === 'string' && v ? v.replace(/\r?\n$/, '').split(/\r?\n/) : []);

/**
 * Lines a file write or edit adds and removes, for the "+3 −1" by its label. An edit's lines in
 * common at the start and end of both strings don't count. Works on calls still being written.
 */
export function lineChanges(name: string, input: Record<string, unknown>) {
  if (name === 'write_file' && input.encoding !== 'base64') return { added: linesOf(input.content).length, removed: 0 };
  if (name !== 'edit_file') return null;
  const before = linesOf(input.old_string);
  const after = linesOf(input.new_string);
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  return { added: after.length - start - end, removed: before.length - start - end };
}

/** One-line label for a tool call, e.g. "Read report.pdf". */
export function describeCall(name: string, input: Record<string, unknown>): string {
  const p = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '');
  switch (name) {
    case 'ask_user': {
      const questions = Array.isArray(input.questions) ? (input.questions as { question?: unknown }[]) : [];
      const first = typeof questions[0]?.question === 'string' ? questions[0].question : p('question');
      return questions.length > 1 ? `Ask ${questions.length} questions` : first ? `Ask “${short(first)}”` : 'Ask a question';
    }
    case 'message_agent':
      return `${p('agent') === 'parent' ? (input.wait ? 'Ask parent' : 'Update parent') : 'Message subagent'}: ${short(p('message')) || p('agent')}`;
    case 'spawn_agent':
      return `Agent: ${p('description') || short(p('prompt')) || 'subagent'}`;
    case HANDOFF: {
      // Which role took it, on what model, comes from the reply's run (see lib/orchestrationView);
      // the call alone says what was handed over.
      const summary = p('summary');
      return summary ? `Hand off: ${short(summary)}` : 'Hand off the work';
    }
    case 'read_file':
      return `Read ${p('path')}`;
    case 'write_file':
      return `Write ${p('path')}`;
    case 'edit_file':
      return `Edit ${p('path')}`;
    case 'delete_path':
      return `Delete ${p('path')}`;
    case 'move_path':
      return `${input.copy ? 'Copy' : 'Move'} ${p('from')} → ${p('to')}`;
    case 'present_files': {
      const paths = Array.isArray(input.paths) ? input.paths.filter((x): x is string => typeof x === 'string') : [];
      if (paths.length === 1) return `Present ${paths[0].split('/').pop()}`;
      return paths.length ? `Present ${paths.length} files` : 'Present files';
    }
    case 'list_files':
      return p('pattern') ? `Find ${p('pattern')}` : `List ${p('path') || 'workspace'}`;
    case 'search_files':
      return `Search “${p('pattern')}”`;
    case 'check_page':
      return `Check ${p('path')}`;
    case 'run_python':
      return input.background ? 'Run Python in background' : 'Run Python';
    case 'run_javascript':
      return input.background ? 'Run JavaScript in background' : 'Run JavaScript';
    case 'run_shell':
      return `$ ${p('command').split('\n')[0]}`;
    case 'job_output':
      return p('job_id') ? `Check job ${p('job_id')}` : 'List background jobs';
    case 'job_kill':
      return `Stop job ${p('job_id')}`;
    case 'web_search':
      return `Search web “${p('query')}”`;
    case 'web_fetch':
      return `${p('save_as') ? 'Download' : 'Fetch'} ${p('url').replace(/^https?:\/\/(www\.)?/, '')}`;
    case 'get_location':
      return 'Get your location';
    case 'compress': {
      const ranges = Array.isArray(input.ranges) ? (input.ranges as { from?: unknown; to?: unknown }[]) : [];
      const labels = ranges.map((r) => (r.to && r.to !== r.from ? `${r.from}–${r.to}` : String(r.from)));
      return `Compress ${labels.join(', ') || 'context'}`;
    }
    case 'decompress':
      return `Restore ${p('block_id')}`;
    case 'search_context':
      return `Search history “${p('query')}”`;
    case 'retrieve_output':
      return `Get back output ${p('ref')}`;
    case 'context_status':
      return 'Check context';
    case 'memory_save':
      return `Remembered “${short(p('text'))}”`;
    case 'memory_update':
      return `Updated memory “${short(p('text'))}”`;
    case 'memory_forget':
      return 'Forgot a memory';
    case 'memory_search':
      return `Search memories “${p('query')}”`;
    case 'search_chats':
      return `Search chats “${p('query')}”`;
    case 'read_chat':
      return 'Read an earlier chat';
    case 'goal_start':
      return p('goal') ? `Start goal “${short(p('goal'))}”` : 'Start a goal';
    case 'goal_edit':
      return p('goal') ? `Change goal to “${short(p('goal'))}”` : 'Change the goal';
    case 'goal_delete':
      return 'Remove the goal';
    case 'goal_done':
      return input.achieved === false ? 'Stopped working on the goal' : 'Goal achieved';
    case 'enter_study_mode':
      return 'Turn on study mode';
    case 'exit_study_mode':
      return 'Turn off study mode';
    case 'exit_plan_mode':
      return p('title') ? `Plan: ${short(p('title'))}` : 'Submit the plan';
    case 'todo_write': {
      const todos = todosOf(input);
      if (!Array.isArray(input.todos)) return 'Update todo list';
      if (!todos.length) return 'Clear todo list';
      return `Todo list · ${todos.filter((t) => t.status === 'completed').length}/${todos.length} done`;
    }
    case 'workflow_list': return 'List workflows';
    case 'workflow_inspect': return 'Inspect workflow';
    case 'workflow_create': return 'Create workflow';
    case 'workflow_update': return 'Edit workflow';
    case 'workflow_run': return 'Run workflow';
    case 'workflow_status': return p('runId') ? 'Check workflow progress' : 'List workflow runs';
    case 'workflow_read': return `Read workflow step ${p('step')}`.trim();
    case 'workflow_stop': return 'Stop workflow';
    case 'agent_request': return 'Request private approval for a WhatsApp action';
    case 'agent_message':
      return p('text') ? `Message you: ${short(p('text'))}` : 'Message you';
    case 'agent_follow_up':
      return p('note') ? `Follow up: ${short(p('note'))}` : 'Set a follow-up';
    case 'agent_follow_up_cancel':
      return 'Cancel a follow-up';
    case 'agent_status':
      return 'Check its own state';
    case 'agent_instructions':
      return 'Change the agent’s standing instructions';
    case 'board_view':
      return 'Look at the task board';
    case 'board_add': {
      const tasks = Array.isArray(input.tasks) ? (input.tasks as { title?: unknown }[]) : [];
      if (tasks.length === 1 && typeof tasks[0]?.title === 'string') return `Add task “${short(tasks[0].title)}”`;
      return tasks.length ? `Add ${tasks.length} tasks to the board` : 'Add tasks to the board';
    }
    case 'board_update':
      return p('column') ? `Move a task to ${p('column') === 'progress' ? 'In progress' : p('column').charAt(0).toUpperCase() + p('column').slice(1)}` : 'Edit a task';
    case 'board_delete': {
      const n = Array.isArray(input.ids) ? input.ids.length : 1;
      return n > 1 ? `Delete ${n} tasks` : 'Delete a task';
    }
    case 'board_start':
      return 'Start a task in a new chat';
    case 'skill_view':
      return p('file') ? `Read ${p('name')}/${p('file')}` : `Use skill ${p('name')}`;
    case 'skill_manage':
      switch (p('action')) {
        case 'create':
          return `Saved skill ${p('name')}`;
        case 'patch':
        case 'edit':
          return `Improved skill ${p('name')}`;
        case 'write_file':
          return `Added ${p('file_path')} to skill ${p('name')}`;
        case 'remove_file':
          return `Removed ${p('file_path')} from skill ${p('name')}`;
        case 'delete':
          return `Deleted skill ${p('name')}`;
        default:
          return `Change skill ${p('name')}`;
      }
    case 'phone_screen':
      return input.screenshot ? 'Take a screenshot' : 'Look at the screen';
    case 'phone_tap': {
      const verb = input.long_press ? 'Long-press' : 'Tap';
      return input.element != null ? `${verb} [${input.element}]` : `${verb} (${input.x ?? '?'}, ${input.y ?? '?'})`;
    }
    // The text typed may be a password or code, so these labels never carry it.
    case 'phone_type':
      return 'Type on the phone';
    case 'phone_scroll':
      return `Scroll ${p('direction') || 'down'}`;
    case 'phone_swipe':
      return 'Swipe';
    case 'phone_press': {
      const key = p('key').replace('_', ' ');
      return key === 'notifications' || key === 'quick settings' ? `Open ${key}` : `Press ${key.charAt(0).toUpperCase()}${key.slice(1)}`;
    }
    case 'phone_open_app':
      return `Open ${p('app')}`;
    case 'phone_list_apps':
      return 'List apps';
    case 'browser_navigate':
      return input.action
        ? `Browser: ${p('action')}`
        : `Browse ${p('url').replace(/^https?:\/\/(www\.)?/, '')}`;
    case 'browser_snapshot':
      return input.find ? `Find “${short(p('find'))}” on the page` : 'Read the page';
    case 'browser_click':
      return input.ref != null ? `Click [${input.ref}] in the browser` : `Click (${input.x ?? '?'}, ${input.y ?? '?'}) in the browser`;
    case 'browser_type':
      return 'Type in the browser';
    case 'browser_key':
      return `Press ${p('key')} in the browser`;
    case 'browser_scroll':
      return `Scroll the page ${p('direction') || 'down'}`;
    case 'browser_wait':
      return `Wait ${p('seconds')}s in the browser`;
    case 'browser_close':
      return 'Close the browser tab';
    case 'computer_stop':
      return 'Stop computer use';
    case 'computer_observe':
      return input.screenshot ? 'Look at the screen (with a screenshot)' : 'Look at the screen';
    case 'computer_batch': {
      const n = Array.isArray(input.actions) ? input.actions.length : 0;
      return `Do ${n} step${n === 1 ? '' : 's'} on the screen`;
    }
    case 'computer_click': {
      const verb = input.count === 2 ? 'Double-click' : input.button === 'right' ? 'Right-click' : 'Click';
      return input.element != null ? `${verb} [${input.element}]` : `${verb} (${input.x ?? '?'}, ${input.y ?? '?'})`;
    }
    case 'computer_type':
      return 'Type on the screen';
    case 'computer_key':
      return `Press ${p('combo')}`;
    case 'computer_scroll':
      return `Scroll ${p('direction') || 'down'}`;
    case 'computer_drag':
      return `Drag (${input.x1 ?? '?'}, ${input.y1 ?? '?'}) → (${input.x2 ?? '?'}, ${input.y2 ?? '?'})`;
    case 'computer_window': {
      const action = p('action');
      if (action === 'open') return `Open ${p('app')}`;
      if (action === 'focus') return `Switch to ${p('title') || `window ${p('window_id')}`}`;
      return 'List windows';
    }
    case 'computer_annotate': {
      const marks = Array.isArray(input.marks) ? input.marks.length : 0;
      return `Mark ${marks} spot${marks === 1 ? '' : 's'} on screen`;
    }
    case 'computer_wait':
      return `Wait ${p('seconds')}s`;
    case TOOL_SEARCH: {
      const queries = queriesOf(input);
      return queries.length ? `Search tools “${short(queries.join(', '))}”` : 'Search tools';
    }
    case TOOL_DESCRIBE: {
      const names = namesOf(input);
      return names.length === 1 ? `Look up ${toolTitle(names[0])}` : names.length ? `Look up ${names.length} tools` : 'Look up tools';
    }
    case TOOL_CALL: {
      // Labelled as the tool it runs.
      const target = callTarget(input);
      return 'error' in target || target.name === TOOL_CALL ? 'Use a tool' : describeCall(target.name, target.input);
    }
    default:
      return PLUGIN_LABELS[name]?.(input) ?? pluginToolLabel(name) ?? name;
  }
}

/** "Notion: Search", for plugin tools without a label of their own (an MCP server's). */
function pluginToolLabel(name: string) {
  const plugin = pluginOfTool(name);
  const tool = plugin && pluginTools(plugin).find((t) => t.name === name);
  return tool ? `${plugin.title}: ${tool.title}` : undefined;
}

const toolTitle = (name: string) => pluginToolLabel(name) ?? name;

// What a run of calls did, by tool: [said of one call, said of more].
const DID: Record<string, [string, string]> = {
  ask_user: ['asked a question', 'asked questions'],
  read_file: ['read a file', 'read files'],
  write_file: ['wrote a file', 'wrote files'],
  edit_file: ['edited a file', 'edited files'],
  delete_path: ['deleted a file', 'deleted files'],
  move_path: ['moved a file', 'moved files'],
  present_files: ['presented files', 'presented files'],
  list_files: ['listed files', 'listed files'],
  search_files: ['searched files', 'searched files'],
  check_page: ['checked a page', 'checked pages'],
  run_python: ['ran code', 'ran code'],
  run_javascript: ['ran code', 'ran code'],
  run_shell: ['ran a command', 'ran commands'],
  job_output: ['checked a job', 'checked jobs'],
  job_kill: ['stopped a job', 'stopped jobs'],
  web_search: ['searched the web', 'searched the web'],
  web_fetch: ['fetched a page', 'fetched pages'],
  get_location: ['got your location', 'got your location'],
  browser_navigate: ['browsed a page', 'browsed pages'],
  browser_snapshot: ['read a page', 'read pages'],
  browser_click: ['used the browser', 'used the browser'],
  browser_type: ['used the browser', 'used the browser'],
  browser_key: ['used the browser', 'used the browser'],
  browser_scroll: ['used the browser', 'used the browser'],
  browser_wait: ['used the browser', 'used the browser'],
  browser_close: ['used the browser', 'used the browser'],
  compress: ['managed context', 'managed context'],
  decompress: ['managed context', 'managed context'],
  search_context: ['managed context', 'managed context'],
  retrieve_output: ['managed context', 'managed context'],
  context_status: ['managed context', 'managed context'],
  memory_save: ['updated memory', 'updated memory'],
  memory_update: ['updated memory', 'updated memory'],
  memory_forget: ['updated memory', 'updated memory'],
  memory_search: ['looked through memories', 'looked through memories'],
  search_chats: ['looked through chats', 'looked through chats'],
  read_chat: ['looked through chats', 'looked through chats'],
  goal_start: ['updated the goal', 'updated the goal'],
  goal_edit: ['updated the goal', 'updated the goal'],
  goal_delete: ['updated the goal', 'updated the goal'],
  goal_done: ['updated the goal', 'updated the goal'],
  exit_plan_mode: ['made a plan', 'made a plan'],
  enter_study_mode: ['switched study mode', 'switched study mode'],
  exit_study_mode: ['switched study mode', 'switched study mode'],
  todo_write: ['updated the todo list', 'updated the todo list'],
  agent_request: ['requested approval', 'requested approvals'],
  agent_message: ['messaged you', 'messaged you'],
  agent_follow_up: ['set a follow-up', 'set follow-ups'],
  agent_follow_up_cancel: ['cancelled a follow-up', 'cancelled follow-ups'],
  agent_status: ['checked its own state', 'checked its own state'],
  agent_instructions: ['changed its instructions', 'changed its instructions'],
  board_view: ['looked at the board', 'looked at the board'],
  board_add: ['updated the board', 'updated the board'],
  board_update: ['updated the board', 'updated the board'],
  board_delete: ['updated the board', 'updated the board'],
  board_start: ['delegated a task', 'delegated tasks'],
  skill_view: ['used a skill', 'used skills'],
  skill_manage: ['changed a skill', 'changed skills'],
  spawn_agent: ['started a subagent', 'started subagents'],
  message_agent: ['messaged an agent', 'messaged agents'],
  [HANDOFF]: ['handed the work over', 'handed the work over'],
  [TOOL_SEARCH]: ['looked up tools', 'looked up tools'],
  [TOOL_DESCRIBE]: ['looked up tools', 'looked up tools'],
};

/** One line for a run of calls, e.g. "Ran commands, read a file, searched files"; empty for none. */
export function summarizeCalls(calls: { name: string; input: Record<string, unknown> }[]): string {
  // Each kind of work, in the order it first came, with how many calls did it.
  const kinds = new Map<string, { did: [string, string]; count: number }>();
  for (const call of calls) {
    const tool = callTool(call.name, call.input);
    const plugin = pluginOfTool(tool);
    const did: [string, string] =
      DID[tool] ??
      (tool.startsWith('phone_')
        ? ['used the phone', 'used the phone']
        : plugin
          ? [`used ${plugin.title}`, `used ${plugin.title}`]
          : ['called a tool', 'called tools']);
    const kind = kinds.get(did[1]);
    if (kind) kind.count++;
    else kinds.set(did[1], { did, count: 1 });
  }
  const text = [...kinds.values()].map((k) => k.did[k.count === 1 ? 0 : 1]).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The tool a call runs: the one a tool_call call names, or else its own. */
export function callTool(name: string, input: Record<string, unknown>) {
  if (name !== TOOL_CALL) return name;
  const target = callTarget(input);
  return 'error' in target ? name : target.name;
}
