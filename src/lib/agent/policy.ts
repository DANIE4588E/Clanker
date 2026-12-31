/**
 * What the always-on agent may do without asking, where it has to ask at all: its check-ins and the
 * like don't (see actsAlone in ./core), but its chat and what others asked for over WhatsApp do. It
 * goes by a list of what's allowed rather than of what isn't: it reads, and writes in its own
 * folder. Any other tool waits for the user, one this list has never heard of included.
 *
 * Imports nothing, so the tests can run every tool through it.
 */

/** Tools that only look. */
const READS = new Set([
  'list_files', 'read_file', 'search_files', 'web_search', 'web_fetch',
  'compress', 'decompress', 'search_context', 'retrieve_output', 'context_status', 'memory_search', 'search_chats', 'read_chat', 'skill_view',
  'schedule_list', 'workflow_list', 'workflow_inspect', 'workflow_status', 'workflow_read', 'board_view',
]);

/** Tools that write in the agent's own folder (a path on a device goes by `elsewhere`). */
const OWN_FOLDER = new Set(['write_file', 'edit_file', 'move_path', 'present_files']);

/** Its own bookkeeping. */
const OWN = new Set(['todo_write', 'agent_request', 'agent_message', 'agent_follow_up', 'agent_follow_up_cancel', 'agent_status']);

/** In its chat, with the user there: what only steers the chat or its memory of the user. */
const THREAD = new Set([
  'ask_user', 'exit_plan_mode', 'goal_start', 'goal_edit', 'goal_delete', 'goal_done', 'enter_study_mode', 'exit_study_mode',
  'memory_save', 'memory_update', 'memory_forget', 'spawn_agent', 'message_agent', 'job_output', 'job_kill',
]);

/** Tools of the agent alone, by where they work: its background runs, its chat, or both. */
const AGENT_TOOLS: Record<string, 'run' | 'thread' | 'both'> = {
  agent_message: 'run',
  agent_follow_up: 'both',
  agent_follow_up_cancel: 'both',
  agent_status: 'both',
  agent_instructions: 'thread',
};

/**
 * Not offered in a background run. A click saved for later would land on whatever is on screen by
 * then; the others steer a chat with a user in it, or change what every other chat goes by.
 */
const NOT_IN_RUNS = new Set([...THREAD].filter((t) => t !== 'ask_user').concat('skill_manage', 'swarm_board', 'transfer_file'));
/**
 * All a run gets that someone's message woke. Whoever wrote it may try to talk the agent into telling
 * them things, and it can answer them without the user, so it has little to tell: only their own chat,
 * and the memories that aren't sensitive, which is all memory_search finds there (see lib/memory).
 * Public search is available; page reads are limited to links in this chat or its search results.
 */
const ABOUT_MESSAGES = new Set(['whatsapp_read', 'whatsapp_picture', 'whatsapp_open_link', 'whatsapp_reply', 'whatsapp_search', 'web_search', 'memory_search', 'agent_request', 'agent_message', 'ask_user']);

const ACTS_ON_SCREEN = /^(browser|computer|phone)_/;

export type AgentRole = 'thread' | 'run';

/** Whether a chat gets the tool. `role`: the chat's part in the always-on agent, if it has one; `messages`: a run that someone's message woke. */
export function offered(name: string, role: AgentRole | undefined, messages = false): boolean {
  if (messages) return ABOUT_MESSAGES.has(name);
  if (name === 'whatsapp_reply' || name === 'agent_request') return false;
  const own = AGENT_TOOLS[name];
  if (own) return !!role && (own === 'both' || own === role);
  return role !== 'run' || !(NOT_IN_RUNS.has(name) || ACTS_ON_SCREEN.test(name));
}

export type About = {
  /** An app's tool: whether it changes things there. Unset for Clanker's own tools. */
  appWrites?: boolean;
  /** It works on a device, by a device path or a device named, rather than in the agent's folder. */
  elsewhere?: boolean;
};

/** Hosts on this computer or the network around it, which a web page has no business sending the agent to. */
export function isPrivateUrl(url: unknown): boolean {
  const m = /^\s*(?:https?:\/\/)?(?:[^/?#@]*@)?(\[[^\]]*\]|[^/:?#\s]+)/i.exec(String(url ?? ''));
  const host = (m?.[1] ?? '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  // Names without a dot are the network's own; a bare number is an address written another way.
  if (host.includes(':')) return /^(::1?$|::ffff:|f[cd]|fe[89ab])/.test(host);
  if (!host.includes('.') || /\.(local|localhost|internal|lan|home|arpa|ts\.net)$/.test(host)) return true;
  if (/^[\d.x]+$/i.test(host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
}

const MAX_DETAILS = 20_000;

/** A call in words with its arguments, a line each, so the user sees exactly what they allow. */
export function askText(title: string, input: Record<string, unknown>): string {
  const text = Object.entries(input)
    // Not again what the title already gives in full, as a one-line command's does.
    .filter(([, v]) => v !== undefined && v !== '' && !(typeof v === 'string' && title === `$ ${v}`))
    .map(([k, v]) => {
      const value = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      return `${k}: ${value.includes('\n') ? `\n${value}` : value}`;
    })
    .join('\n');
  if (!text) return title;
  return `${title}\n\n${text.length > MAX_DETAILS ? `${text.slice(0, MAX_DETAILS)}\n… (${text.length - MAX_DETAILS} more characters)` : text}`;
}

/** The word "always allow in this chat" goes by: one for all the browser's tools, and so on. */
export const grantKey = (name: string) => ACTS_ON_SCREEN.exec(name)?.[1] ?? name;

/** Null when the agent may just do it, or why the user has to allow it. */
export function needsUser(name: string, input: Record<string, unknown>, about: About, role: AgentRole): string | null {
  if (about.elsewhere) return 'It works on a device, outside the agent’s own folder.';
  if (about.appWrites !== undefined) return about.appWrites ? 'It changes something in a connected app.' : null;
  if (OWN.has(name) || OWN_FOLDER.has(name)) return null;
  if (name === 'web_fetch' && isPrivateUrl(input.url)) return 'It opens an address on your own network.';
  if (READS.has(name)) return null;
  if (role === 'thread' && THREAD.has(name)) return null;
  if (name === 'agent_instructions') return 'It changes the agent’s standing instructions.';
  if (name === 'get_location') return 'It reads where you are.';
  if (/^run_/.test(name)) return 'It runs a command or script on this device.';
  if (ACTS_ON_SCREEN.test(name)) return 'It acts on your screen, or in a browser with your sign-ins.';
  return 'It does more than read.';
}
