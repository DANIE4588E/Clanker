/**
 * The chat's tools, cut down for a spoken conversation. Calls run through the chat's own registry
 * (executeTool), so Settings, plugin permissions, memory switches and plan mode hold as they do in
 * text. On top of that, anything that reads something private or changes something waits for a tap in
 * the app, every time: what's said aloud, or read in a page or message, never counts as a yes.
 *
 * Left out on purpose: computer, phone and browser control (live computer mode has its own, see
 * ./tools), scripts and shell, file writes, subagents, paired devices and connected MCP servers.
 */
import { agentRole } from '../agent/bridge';
import { askText, isPrivateUrl } from '../agent/policy';
import { changesThings } from '../commands';
import { targetsDevice } from '../devices/tools';
import { approveToolCall, chatMode, denyToolCall, PLAN_REFUSAL } from '../permissions';
import type { ToolPart } from '../providers';
import { uid } from '../storage';
import { availableTools, describeCall, executeTool, toolOn } from '../tools';
import { whatsappChats } from '../whatsapp';
import { askEverywhere, useAsks } from '@/store/asks';
import type { LiveToolCall, LiveToolDef } from './types';

type Rule = {
  /** The arguments the voice model may pass; any other is dropped. */
  args: string[];
  /** In place of the registry's description, where it speaks of arguments left out here. */
  description?: string;
  /** Reads something private, so it's confirmed. Tools that change things always are. */
  private?: true;
  /** Works in a chat's folder or on its history, so a chat that hasn't started doesn't get it. */
  chat?: true;
};

const RULES: Record<string, Rule> = {
  web_search: { args: ['query', 'count'] },
  web_fetch: { args: ['url', 'start'], description: 'Read a web page by its http or https URL. Long pages come in parts: pass start to read on.' },
  weather_forecast: { args: ['location', 'latitude', 'longitude', 'days', 'hourly', 'hours', 'date', 'units'] },
  get_location: { args: ['precise'], private: true, description: 'Where the user is now. Only when the request depends on it and they named no place. The app asks them first.' },
  memory_search: { args: ['query', 'limit'], private: true },
  memory_save: { args: ['text', 'sensitive', 'always'], chat: true },
  search_chats: { args: ['query', 'limit'], private: true, chat: true },
  read_chat: { args: ['chat_id', 'offset'], private: true, chat: true },
  list_files: { args: ['path', 'pattern'], private: true, chat: true },
  read_file: { args: ['path', 'offset', 'limit'], private: true, chat: true, description: 'Read a text or document file in this chat’s folder.' },
  search_files: { args: ['pattern', 'path', 'glob', 'ignore_case'], private: true, chat: true },
  calendar_events: { args: ['calendar', 'from', 'to', 'query', 'count', 'list_calendars', 'free_busy', 'page_token'], private: true },
  calendar_create_event: {
    args: ['title', 'start', 'end', 'all_day', 'time_zone', 'description', 'location', 'attendees', 'calendar', 'meet', 'reminders', 'recurrence', 'send_updates'],
  },
  gmail_search: { args: ['query', 'count', 'page_token'], private: true },
  gmail_read: { args: ['message_id', 'thread_id'], private: true, description: 'Read an email (message_id) or a whole conversation (thread_id).' },
  gmail_send: {
    args: ['to', 'cc', 'bcc', 'subject', 'body', 'send'],
    description: 'Write a new email from the user’s Gmail: a draft unless send is true, which is only for when they asked to send. No replies, forwards or attachments.',
  },
  drive_search: { args: ['query', 'name', 'type', 'folder', 'count', 'page_token'], private: true },
  whatsapp_chats: { args: ['query', 'limit'], private: true },
  whatsapp_read: { args: ['chat', 'before', 'limit'], private: true },
  whatsapp_search: { args: ['query', 'chat', 'limit'], private: true },
  whatsapp_send: {
    args: ['chat', 'text'],
    description: 'Send a WhatsApp text from the user’s number, only when they asked. Find the chat id with whatsapp_chats first. “Clanker:” is added for you; write about the user in the third person.',
  },
};

/** Tools run as a side chat's: nothing saved, and what they read isn't counted as seen by the chat's model. */
const READ_ONLY = new Set(['web_search', 'web_fetch', 'memory_search', 'search_chats', 'read_chat', 'list_files', 'read_file', 'search_files']);

/** More than this can't be checked by eye before allowing it, so it's left to the text chat. */
const MAX_ASK_CHARS = 4000;
/** A realtime model reads every result in its live context. */
const MAX_OUTPUT_CHARS = 12_000;
const BUDGET = 16_000;

const SECRET_NAME = /^(\.env.*|\.netrc|\.npmrc|\.pypirc|id_(rsa|ed25519|ecdsa).*)$|secret|credential|password|\.(pem|key|p12|pfx|keystore|jks)$/i;
const isSecretPath = (path: string) => path.split(/[\\/]/).some((part) => SECRET_NAME.test(part));

const notDone = (why: string) => `Not done: ${why}`;

/** Shows the question in the app and waits for a tap. Stopping the session takes it down as a no. */
async function confirmed(title: string, message: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const answer = askEverywhere({
    title,
    message,
    choices: [
      { label: 'Allow once', icon: 'check', value: 'yes' },
      { label: 'Don’t allow', icon: 'x', value: 'no' },
    ],
  });
  // askEverywhere adds the ask before it returns, so the last one is this one.
  const id = useAsks.getState().asks.at(-1)?.id;
  const dismiss = () => {
    if (id) useAsks.getState().answer(id, null);
  };
  signal.addEventListener('abort', dismiss, { once: true });
  try {
    return (await answer) === 'yes' && !signal.aborted;
  } finally {
    signal.removeEventListener('abort', dismiss);
  }
}

export function voiceTools(conversationId: string | null, signal: AbortSignal): { tools: LiveToolDef[]; run(call: LiveToolCall): Promise<string> } {
  // The always-on agent's background runs go by rules of their own, with nobody talking in them.
  const blocked = agentRole(conversationId) === 'run';
  const tools: LiveToolDef[] = blocked
    ? []
    : availableTools(conversationId).flatMap((spec) => {
        const rule = RULES[spec.name];
        if (!rule || (rule.chat && !conversationId)) return [];
        const schema = spec.parameters as { properties?: Record<string, unknown>; required?: string[] };
        return [
          {
            name: spec.name,
            description: rule.description ?? spec.description,
            parameters: {
              type: 'object',
              properties: Object.fromEntries(Object.entries(schema.properties ?? {}).filter(([key]) => rule.args.includes(key))),
              ...(schema.required ? { required: schema.required.filter((key) => rule.args.includes(key)) } : {}),
            },
          },
        ];
      });
  const offered = new Set(tools.map((t) => t.name));
  const session = `voice-${uid()}`;
  const chat = conversationId ?? '';
  // Once something private has been read, going out to the web could carry it off, so that's asked too.
  let readPrivate = false;

  const execute = async (name: string, raw: Record<string, unknown>): Promise<string> => {
    if (signal.aborted) return notDone('the voice chat was stopped.');
    const rule = RULES[name];
    // Settings can change while the session is open.
    if (!rule || !offered.has(name) || !toolOn(name, conversationId)) return notDone(`"${name}" isn’t available in this voice chat.`);
    const input = Object.fromEntries(Object.entries(raw).filter(([key, value]) => rule.args.includes(key) && value !== undefined && value !== null));
    const call = { id: uid(), name, input };

    if (targetsDevice(call)) return notDone('paired devices are out of reach in voice chat. Use the text chat.');
    if (typeof input.path === 'string' && isSecretPath(input.path)) return notDone('that file may hold passwords or keys, which aren’t read in voice chat.');
    const writes = changesThings(name);
    if (writes && conversationId && chatMode(conversationId) === 'plan') return PLAN_REFUSAL;

    const leaves = name === 'web_fetch' || name === 'web_search';
    const ask = writes || rule.private || (name === 'web_fetch' && isPrivateUrl(input.url)) || (leaves && readPrivate);
    if (ask) {
      let target = '';
      if (name === 'whatsapp_send') {
        const found = (await whatsappChats('', 100)).find((c) => c.id === input.chat);
        if (!found) return notDone('that chat id isn’t among the latest chats. Find it with whatsapp_chats first.');
        if (typeof input.text !== 'string' || !input.text.trim()) return notDone('there is no text to send.');
        target = `To: ${found.name}${found.group ? ' (group)' : ''}\n\n`;
      }
      const message = `${target}${askText(describeCall(name, input), input)}`;
      if (message.length > MAX_ASK_CHARS) return notDone('this is too long to check in a confirmation. Do it in the text chat.');
      const title = writes ? 'Allow this action?' : leaves ? 'Allow going online?' : 'Share this with the voice model?';
      if (!(await confirmed(title, message, signal))) return notDone('the user didn’t allow it. Don’t try again unless they ask.');
    }

    // The chat's own permission gate may ask too, and no reply is on screen to show its card.
    const onApproval = (approval: ToolPart['approval']) => {
      const id = approval?.id;
      if (!approval || !id) return;
      // Already allowed above, arguments and all.
      if (ask) return void approveToolCall(id, 'once');
      void confirmed('Allow this action?', `${approval.what ?? describeCall(name, input)}\n\n${approval.reason}`, signal).then((ok) =>
        ok ? approveToolCall(id, 'once') : denyToolCall(id)
      );
    };
    const outcome = await executeTool(call, {
      conversationId: chat,
      messageId: session,
      signal,
      budget: BUDGET,
      onApproval,
      ...(READ_ONLY.has(name) ? { side: { grants: [], chats: [] } } : {}),
    });
    if (signal.aborted) return notDone('the voice chat was stopped.');
    if (rule.private) readPrivate = true;

    let output = outcome.output;
    if (name === 'search_files') {
      output = output
        .split('\n')
        .filter((line) => !isSecretPath(/^(.+?):\d+: /.exec(line)?.[1] ?? ''))
        .join('\n');
    }
    if (output.length > MAX_OUTPUT_CHARS) output = `${output.slice(0, MAX_OUTPUT_CHARS)}\n[cut short for voice chat]`;
    return outcome.isError ? notDone(output) : output;
  };

  // One at a time, so there is never more than one question up; a call sent twice runs once.
  let queue: Promise<unknown> = Promise.resolve();
  const seen = new Map<string, Promise<string>>();
  return {
    tools,
    run(call) {
      let result = seen.get(call.id);
      if (!result) {
        result = queue.then(() => execute(call.name, call.args ?? {})).catch((e) => notDone(e instanceof Error ? e.message : String(e)));
        queue = result;
        seen.set(call.id, result);
      }
      return result;
    },
  };
}
