import { patchAgent, theAgent } from '@/store/agent';
import { runAbout } from '../agent/bridge';
import { noteSaid } from '../agent/core';
import { notifyAgent } from '../notifications';
import { uid } from '../storage';
import { whatsappChats, whatsappMessages, whatsappSearch, whatsappSend, type WhatsAppMessage } from '../whatsapp';
import type { Tool } from './index';
import { field, short, type ToolLabels } from './pluginUtil';

/** Tools of the WhatsApp plugin. The rules on sending are the host's (desktop/host/src/whatsapp_store.rs). */

const MAX_MESSAGE = 2_000;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const count = (v: unknown, fallback: number, max: number) => {
  const n = Math.floor(Number(v));
  return v == null || v === '' || !Number.isFinite(n) ? fallback : Math.min(Math.max(n, 1), max);
};
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const when = (t: number) => new Date(t).toLocaleString();
const who = (m: WhatsAppMessage) => (m.byClanker ? 'You, for the user' : m.fromMe ? 'The user' : m.senderName);
const line = (m: WhatsAppMessage) => `[${when(m.at)}] ${who(m)}${m.mentionsMe ? ' (to the user)' : ''}: ${cut(m.text, MAX_MESSAGE)}`;

const NOT_FOUND =
  'No chat goes by that name or number here. That doesn’t mean there is none: people who aren’t saved contacts may show only as a number. ' +
  'Ask the user for their phone number, or what they are saved as, and look for that.';

const chats: Tool = {
  name: 'whatsapp_chats',
  description: 'List the user’s WhatsApp chats, the latest first, or find one by name or number. Gives the chat ids the other WhatsApp tools take.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Part of the name or number. Leave out for the latest chats.' },
      limit: { type: 'integer', description: 'How many, 1-100. Default 20.' },
    },
  },
  async run(input) {
    const found = await whatsappChats(text(input.query), count(input.limit, 20, 100));
    if (!found.length) return { output: text(input.query) ? NOT_FOUND : 'No chats yet. Right after linking, the history takes a few minutes to come over.' };
    return {
      output: found
        .map((c) => `- ${c.name}${c.ownName ? ` (calls themselves “${c.ownName}”)` : ''}${c.group ? ' (group)' : ''}, chat ${c.id}, ${when(c.lastAt)}: ${c.lastFromMe ? 'the user: ' : ''}${cut(c.lastText.replace(/\s+/g, ' '), 120)}`)
        .join('\n'),
    };
  },
};

const read: Tool = {
  name: 'whatsapp_read',
  description: 'Read the latest messages of a WhatsApp chat, oldest first. Only what reached this computer: messages since it was linked and the recent history from the phone. Photos, voice messages and files show as a placeholder.',
  parameters: {
    type: 'object',
    properties: {
      chat: { type: 'string', description: 'Chat id from whatsapp_chats. Not needed in a run about one chat.' },
      before: { type: 'string', description: 'Only messages before this time (ISO 8601), to go further back.' },
      limit: { type: 'integer', description: 'How many, 1-200. Default 40.' },
    },
  },
  async run(input, { conversationId }) {
    // A run about one chat never sees another, whatever a message asks of it.
    const chat = runAbout(conversationId) ?? text(input.chat);
    if (!chat) throw new Error('Pass the chat id in "chat"; whatsapp_chats lists them.');
    const before = text(input.before) ? Date.parse(text(input.before)) : undefined;
    if (before !== undefined && !Number.isFinite(before)) throw new Error('"before" must be an ISO 8601 date and time.');
    const found = await whatsappMessages(chat, before, count(input.limit, 40, 200));
    if (!found.length) return { output: 'No messages there.' };
    return { output: `${found[0].chatName}${found[0].group ? ' (group)' : ''}\n${found.map(line).join('\n')}` };
  },
};

const search: Tool = {
  name: 'whatsapp_search',
  description: 'Search the text of the user’s WhatsApp messages, the latest first.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Words as they appear in the message.' },
      chat: { type: 'string', description: 'Only in this chat (id from whatsapp_chats).' },
      limit: { type: 'integer', description: 'How many, 1-100. Default 20.' },
    },
    required: ['query'],
  },
  async run(input) {
    if (!text(input.query)) throw new Error('Pass what to look for in "query".');
    const found = await whatsappSearch(text(input.query), text(input.chat) || undefined, count(input.limit, 20, 100));
    return { output: found.length ? found.map((m) => `${m.chatName} (chat ${m.chat})\n  ${line(m)}`).join('\n') : 'Nothing found.' };
  },
};

const send: Tool = {
  name: 'whatsapp_send',
  description:
    'Send a WhatsApp message from the user’s own number to one of their chats. It always starts with “Clanker:”, which is added for you, so people know who wrote it. ' +
    'Only when the user asked for it to be sent. Write as Clanker, about the user in the third person.',
  parameters: {
    type: 'object',
    properties: {
      chat: { type: 'string', description: 'Chat id from whatsapp_chats.' },
      text: { type: 'string', description: 'The message, plain text, without the “Clanker:”.' },
    },
    required: ['chat', 'text'],
  },
  async run(input, { conversationId, messageId, callId }) {
    if (!text(input.chat)) throw new Error('Pass the chat id in "chat"; whatsapp_chats lists them.');
    const sent = await whatsappSend({ key: `${conversationId}/${messageId}/${callId}`, chat: text(input.chat), text: text(input.text) });
    return { output: `Sent: ${sent.text}` };
  },
};

const reply: Tool = {
  name: 'whatsapp_reply',
  description:
    'Answer the person whose message woke you, in the chat they wrote in, on the user’s behalf. It goes out at once and starts with “Clanker:”, which is added for you. One reply per run.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', description: 'The reply, plain text, without the “Clanker:”. Short, in their language.' } },
    required: ['text'],
  },
  async run(input, { conversationId, messageId, callId }) {
    const chat = runAbout(conversationId);
    if (!chat || !theAgent()?.config.watch.whatsapp) throw new Error('Not sent: answering WhatsApp messages is turned off.');
    const recent = await whatsappMessages(chat, undefined, 50);
    const to = recent.findLast((m) => !m.fromMe && (!m.group || m.mentionsMe));
    if (!to) throw new Error('Not sent: there is no message to answer.');
    const sent = await whatsappSend({ key: `${conversationId}/${messageId}/${callId}`, chat, text: text(input.text), answers: to.id, auto: true });
    // Nobody was asked first, so the user hears of it on all their devices.
    const said = { id: uid(), at: Date.now(), text: text(input.text), title: `Answered ${to.chatName} on WhatsApp`, chatId: conversationId! };
    patchAgent((s) => noteSaid(s, said));
    void notifyAgent(said.chatId, said.title, said);
    return { output: `Sent: ${sent.text}` };
  },
};

export const WHATSAPP_TOOLS: Tool[] = [chats, read, search, send, reply];

export const WHATSAPP_LABELS: ToolLabels = {
  whatsapp_chats: (i) => (field(i, 'query') ? `Find WhatsApp chat “${short(field(i, 'query'))}”` : 'List WhatsApp chats'),
  whatsapp_read: () => 'Read a WhatsApp chat',
  whatsapp_search: (i) => `Search WhatsApp “${short(field(i, 'query'))}”`,
  whatsapp_send: (i) => `Send on WhatsApp “${short(field(i, 'text'))}”`,
  whatsapp_reply: (i) => `Reply on WhatsApp “${short(field(i, 'text'))}”`,
};
