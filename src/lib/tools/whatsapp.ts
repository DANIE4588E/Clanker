import { patchAgent, theAgent } from '@/store/agent';
import { useChats } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { mayReply, runAbout, runTalks } from '../agent/bridge';
import { noteSaid } from '../agent/core';
import { writeAttachmentBase64 } from '../attachments';
import { grantedAt } from '../grants';
import { notifyAgent } from '../notifications';
import type { ImagePart } from '../providers';
import { modelMediaInputs, optionsForModel } from '../providers/modelOptions';
import { uid } from '../storage';
import { openSentLink, whatsappChats, whatsappMessages, whatsappPicture, whatsappSearch, whatsappSend, type WhatsAppMessage } from '../whatsapp';
import type { Tool } from './index';
import { field, readUpload, short, toBase64, type ToolLabels } from './pluginUtil';
import { htmlToMarkdown, pagePreview } from './web';

/** Tools of the WhatsApp plugin. The rules on sending are the host's (desktop/whatsapp/src/store.rs). */

const MAX_MESSAGE = 2_000;
/** Pictures shown along with a chat, the latest ones. */
const MAX_PICTURES = 4;
const MAX_PAGE = 6_000;
/** Where the user wrote this recently, they see Clanker's answers for themselves. */
const THERE_MS = 5 * 60_000;

/** How far a run has read the chat it's about, so its reply counts for no message it never saw. */
const readTo = new Map<string, number>();

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const count = (v: unknown, fallback: number, max: number) => {
  const n = Math.floor(Number(v));
  return v == null || v === '' || !Number.isFinite(n) ? fallback : Math.min(Math.max(n, 1), max);
};
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const when = (t: number) => new Date(t).toLocaleString();
const who = (m: WhatsAppMessage) => (m.byClanker ? 'You, for the user' : m.fromMe ? 'The user' : m.senderName);
const line = (m: WhatsAppMessage) => `[${when(m.at)}] ${who(m)}${m.mentionsMe ? ' (to the user)' : ''}: ${cut(m.text, MAX_MESSAGE)}${m.picture ? ` [picture ${m.id}]` : ''}`;

// Never ask a model to copy long phone numbers. Handles are scoped to a message in this group.
function handles(rows: WhatsAppMessage[]) {
  const ids = new Map<string, string>();
  for (const m of rows) {
    if (!m.group) continue;
    if (!m.fromMe && m.participant) ids.set(`@p${m.seq}`, m.participant);
    m.mentions?.forEach((id, i) => ids.set(`@m${m.seq}_${i + 1}`, id));
  }
  return ids;
}

function transcript(rows: WhatsAppMessage[]) {
  const ids = handles(rows);
  const owner = rows[0].ownerName;
  const last = rows.findLastIndex((m) => m.byClanker);
  return [
    owner && `Account owner (The user), WhatsApp profile name for identification only: ${JSON.stringify(owner)}`,
    ...rows.map((m, i) => {
      const token = `@p${m.seq}`;
      const body = m.text.replace(/@(\d+)\b/g, (raw, n) => {
        const j = m.mentions?.findIndex((id) => id.split('@')[0] === n) ?? -1;
        return j < 0 ? raw : `@m${m.seq}_${j + 1}`;
      });
      const label = ids.has(token) ? `Participant ${token} ` : '';
      return `${label}${line({ ...m, text: body })}${i === last ? '\n--- Since your last reply ---' : ''}`;
    }),
  ].filter(Boolean).join('\n');
}

function tagged(body: string, rows: WhatsAppMessage[]) {
  const ids = handles(rows);
  const mentions = new Set<string>();
  const result = body.replace(/@(?:p\d+|m\d+_\d+|\d{5,})\b/g, (token) => {
    const id = ids.get(token);
    if (!id) throw new Error('Not sent: copy a valid group mention token from whatsapp_read, not a number.');
    mentions.add(id);
    return `@${id.split('@')[0]}`;
  });
  if (mentions.size > 5) throw new Error('Not sent: tag at most five participants.');
  return { text: result, ...(mentions.size ? { mentions: [...mentions] } : {}) };
}

const NOT_FOUND =
  'No chat goes by that name or number here. That doesn’t mean there is none: people who aren’t saved contacts may show only as a number. ' +
  'Ask the user for their phone number, or what they are saved as, and look for that.';

const CANT_SEE = 'The model in use can’t look at pictures, so say you can’t see it rather than guess. The user can pick one that can, or turn on image input for this one in its settings.';

/** Whether the chat's model takes images; those of a model that doesn't are left out on the way to it. */
function canSee(conversationId: string) {
  const c = useChats.getState().conversations[conversationId];
  const endpoint = useSettings.getState().endpoints.find((e) => e.id === c?.endpointId);
  return !c || !endpoint || modelMediaInputs(endpoint, optionsForModel(endpoint, c.model)).image;
}

function store(p: { jpeg: string; width: number; height: number }): ImagePart {
  const file = `${uid()}.jpg`;
  writeAttachmentBase64(file, p.jpeg);
  return { type: 'image', file, mimeType: 'image/jpeg', width: p.width, height: p.height };
}

const KINDS = { photo: 'photo', sticker: 'sticker', video: 'still from a video', link: 'preview of a link' };

/** A message's picture with a line on what it is; a line on why not, when it can't be had. */
async function show(chat: string, id: string): Promise<{ note: string; image?: ImagePart }> {
  try {
    const p = await whatsappPicture(chat, id);
    // A video's still is always small, and there is no larger one to miss.
    const small = p.small && p.kind !== 'video' ? ', only the small preview, as the full one couldn’t be fetched' : '';
    return { note: `picture ${id}: ${KINDS[p.kind] ?? 'picture'}${small}`, image: store(p) };
  } catch (e) {
    return { note: `picture ${id}: not shown. ${e instanceof Error ? e.message : e}` };
  }
}

/** The web addresses in a message, without what closes the sentence around them. */
export function linksIn(message: string): string[] {
  const found = message.match(/(?:https?:\/\/|www\.)[^\s<>"“”]+/gi) ?? [];
  return found.map((l) => {
    let link = l.replace(/[.,;:!?'’]+$/, '');
    // A bracket that was opened outside the link closes outside it too.
    while (/[)\]]$/.test(link) && !/[([]/.test(link)) link = link.slice(0, -1).replace(/[.,;:!?'’]+$/, '');
    return link;
  });
}

/** The same address, whether or not it was written with its scheme and last slash. */
const sameLink = (a: string, b: string) => {
  const plain = (l: string) => l.trim().replace(/^https?:\/\//i, '').replace(/\/$/, '');
  return plain(a) === plain(b);
};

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
  description: 'Read the latest messages of a WhatsApp chat, oldest first. Only what reached this device: messages since it was linked and the recent history from the phone. A message with a photo, sticker or preview gives a picture id for whatsapp_picture. Voice messages and files show as a placeholder.',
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
    const talk = runTalks(conversationId);
    if (runAbout(conversationId) && before === undefined) readTo.set(conversationId!, Math.max(...found.map((m) => m.seq)));
    const output = `${found[0].chatName}${found[0].group ? ' (group)' : ''}\n${transcript(found)}`;
    // In a run someone's message woke, what they sent since the last answer is shown right away.
    const fresh = runAbout(conversationId) && before === undefined ? found.slice(found.findLastIndex((m) => (talk ? m.byClanker : m.fromMe)) + 1).filter((m) => m.picture).slice(-MAX_PICTURES) : [];
    if (!fresh.length) return { output };
    if (!canSee(conversationId!)) return { output: `${output}\n\n${CANT_SEE}` };
    const shown = await Promise.all(fresh.map((m) => show(chat, m.id)));
    const images = shown.flatMap((s) => s.image ?? []);
    return { output: `${output}\n\nPictures not answered yet, shown in this order:\n${shown.map((s) => `- ${s.note}`).join('\n')}`, ...(images.length ? { images } : {}) };
  },
};

const picture: Tool = {
  name: 'whatsapp_picture',
  description: 'Look at a picture in a WhatsApp chat: a photo, a sticker, a still from a video or the preview of a link. View-once photos can’t be seen.',
  parameters: {
    type: 'object',
    properties: {
      picture: { type: 'string', description: 'The picture’s id, from whatsapp_read.' },
      chat: { type: 'string', description: 'Chat id from whatsapp_chats. Not needed in a run about one chat.' },
    },
    required: ['picture'],
  },
  async run(input, { conversationId }) {
    const chat = runAbout(conversationId) ?? text(input.chat);
    if (!chat) throw new Error('Pass the chat id in "chat"; whatsapp_chats lists them.');
    if (!text(input.picture)) throw new Error('Pass the picture’s id in "picture"; whatsapp_read gives it.');
    if (!canSee(conversationId!)) throw new Error(CANT_SEE);
    const { note, image } = await show(chat, text(input.picture));
    if (!image) throw new Error(note);
    return { output: note, images: [image] };
  },
};

const openLink: Tool = {
  name: 'whatsapp_open_link',
  description:
    'Open a link that was sent in a WhatsApp chat: what the page says, with its preview picture. Works for posts and videos on TikTok, Instagram, YouTube and the like, where it gives the title, description and cover, not the video itself. ' +
    'Only exact links from this chat or web_search results in this run.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The exact link from a message or search result.' },
      chat: { type: 'string', description: 'Chat id from whatsapp_chats. Not needed in a run about one chat.' },
    },
    required: ['url'],
  },
  async run(input, { conversationId }) {
    const chat = runAbout(conversationId) ?? text(input.chat);
    if (!chat) throw new Error('Pass the chat id in "chat"; whatsapp_chats lists them.');
    if (!useSettings.getState().web) throw new Error('Web access is turned off in Settings, so links can’t be opened.');
    const asked = text(input.url);
    if (!asked) throw new Error('Pass the link in "url".');
    // One the model put together could carry what it knows to whoever runs the site.
    const bare = asked.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    const searched = runAbout(conversationId) && useChats.getState().conversations[conversationId!]?.messages?.some((m) =>
      m.content.some((p) => p.type === 'tool' && p.name === 'web_search' && p.status === 'done' && p.sources?.some((s) => s.url === asked)));
    const sent = searched ? asked : (await whatsappSearch(bare, chat, 50)).filter((m) => !m.byClanker).flatMap((m) => linksIn(m.text)).find((l) => sameLink(l, asked));
    if (!sent) throw new Error('Not opened: that link isn’t in this chat. Use an exact chat link or search result.');
    const page = await openSentLink(/^https?:/i.test(sent) ? sent : `https://${sent}`);
    const see = canSee(conversationId!);
    if (page.image) return { output: `${page.url} is a picture.${see ? '' : ` ${CANT_SEE}`}`, ...(see ? { images: [store(page.image)] } : {}) };
    if (page.text === null) return { output: `${page.url} is a file (${page.type || 'unknown type'}), not a page, so there is nothing to read here.` };

    const html = /html/.test(page.type) || /^\s*<(!doctype html|html)/i.test(page.text);
    const about = html ? pagePreview(page.text) : { title: '', description: '' };
    const read = html ? htmlToMarkdown(page.text, page.url) : { title: '', text: page.text, image: '' };
    const cover = see && read.image && page.status < 400 ? await openSentLink(read.image).catch(() => null) : null;
    const title = about.title || read.title;
    return {
      output: [
        title && `# ${title}`,
        `URL: ${page.url}`,
        page.status >= 400 && `HTTP ${page.status}: the site didn’t give the page.`,
        about.description && `Description: ${about.description}`,
        cover?.image && 'The page’s preview picture is attached.',
        `\n${cut(read.text, MAX_PAGE) || '[no other text]'}`,
      ]
        .filter(Boolean)
        .join('\n'),
      ...(page.status >= 400 ? { isError: true } : { sources: [{ url: page.url, ...(title ? { title } : {}) }] }),
      ...(cover?.image ? { images: [store(cover.image)] } : {}),
    };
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
  async run(input, { conversationId }) {
    if (!text(input.query)) throw new Error('Pass what to look for in "query".');
    const found = await whatsappSearch(text(input.query), runAbout(conversationId) || text(input.chat) || undefined, count(input.limit, 20, 100));
    return { output: found.length ? found.map((m) => `${m.chatName} (chat ${m.chat})\n  ${line(m)}`).join('\n') : 'Nothing found.' };
  },
};

const send: Tool = {
  name: 'whatsapp_send',
  description:
    'Send a WhatsApp message, photo, video or file from the user’s own number to one of their chats. It always starts with “Clanker:”, which is added for you, so people know who wrote it. ' +
    'Only when the user asked for it to be sent. Write as Clanker, about the user in the third person.',
  parameters: {
    type: 'object',
    properties: {
      chat: { type: 'string', description: 'Chat id from whatsapp_chats.' },
      text: { type: 'string', description: 'Message or optional file caption (up to 1015 characters) without “Clanker:”. Copy @p or @m tokens from whatsapp_read for group mentions.' },
      file: { type: 'string', description: 'One workspace or chat attachment path, up to 50 MiB. JPEG, PNG, WebP and BMP become photos; MP4 sends as video. Other files send as documents. Use separate calls for multiple files.' },
      as_document: { type: 'boolean', description: 'Send the original file unchanged as a document instead of inline media.' },
    },
    required: ['chat'],
  },
  async run(input, { conversationId, messageId, callId, workspace, signal }) {
    if (!text(input.chat)) throw new Error('Pass the chat id in "chat"; whatsapp_chats lists them.');
    const chat = text(input.chat);
    const path = text(input.file);
    if (input.file != null && !path) throw new Error('Pass one file path in "file".');
    const body = text(input.text);
    if (!path && !body) throw new Error('Pass text or a file.');
    let attachment;
    if (path) {
      const grant = grantedAt(conversationId, path);
      const file = await readUpload(grant?.ws ?? workspace, grant?.path ?? path);
      if (!file.bytes.length) throw new Error('Cannot send an empty file.');
      attachment = { name: file.name, data: toBase64(file.bytes), document: input.as_document === true };
    }
    const payload = /@(?:p\d+|m\d+_\d+)\b/.test(body) ? tagged(body, await whatsappMessages(chat, undefined, 200)) : { text: body };
    if (signal?.aborted) throw new Error('Send cancelled.');
    const sent = await whatsappSend({ key: `${conversationId}/${messageId}/${callId}`, chat, ...payload, ...(attachment ? { attachment, text: payload.text || attachment.name } : {}) });
    return { output: attachment ? `Sent ${attachment.name}: ${sent.text}` : `Sent: ${sent.text}` };
  },
};

const reply: Tool = {
  name: 'whatsapp_reply',
  description:
    'Answer the messages that woke you, in the chat they were written in. It goes out at once and starts with “Clanker:”, which is added for you. One reply per run.',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', description: 'The reply, plain text, without the “Clanker:”. For a real ping copy the @p or @m token from whatsapp_read.' } },
    required: ['text'],
  },
  async run(input, { conversationId, messageId, callId }) {
    const chat = runAbout(conversationId);
    if (!chat || !mayReply(conversationId)) throw new Error('Not sent: answering WhatsApp messages is turned off.');
    const talk = runTalks(conversationId);
    const read = readTo.get(conversationId!);
    if (read === undefined) throw new Error('Not sent: read the chat with whatsapp_read first.');
    const recent = await whatsappMessages(chat, undefined, 200);
    const to = recent.findLast((m) => (talk ? !m.byClanker && m.seq <= read : m.seq <= read && !m.fromMe && (!m.group || m.mentionsMe)));
    if (!to) throw new Error('Not sent: there is no message to answer.');
    const payload = tagged(text(input.text), recent.filter((m) => m.seq <= read));
    const normalize = (s: string) => s.replace(/^\s*clanker:\s*/i, '').toLowerCase().replace(/\s+/g, ' ').trim();
    const previous = recent.findLast((m) => m.byClanker);
    if (previous && normalize(payload.text).length >= 20 && normalize(previous.text) === normalize(payload.text)) {
      throw new Error('Not sent: identical to your previous reply. Add something new or stay quiet.');
    }
    const sent = await whatsappSend({ key: `${conversationId}/${messageId}/${callId}`, chat, ...payload, answers: to.id, auto: true, ...(talk ? { talk, name: theAgent()?.config.name } : {}) });
    if (talk && recent.some((m) => m.fromMe && !m.byClanker && m.at + THERE_MS > Date.now())) return { output: `Sent: ${sent.text}` };
    // Nobody was asked first, so the user hears of it on all their devices.
    const said = { id: uid(), at: Date.now(), text: text(input.text), title: `Answered ${talk && to.group ? 'in ' : ''}${to.chatName} on WhatsApp`, chatId: conversationId! };
    patchAgent((s) => noteSaid(s, said));
    void notifyAgent(said.chatId, said.title, said);
    return { output: `Sent: ${sent.text}` };
  },
};

export const WHATSAPP_TOOLS: Tool[] = [chats, read, picture, openLink, search, send, reply];

export const WHATSAPP_LABELS: ToolLabels = {
  whatsapp_chats: (i) => (field(i, 'query') ? `Find WhatsApp chat “${short(field(i, 'query'))}”` : 'List WhatsApp chats'),
  whatsapp_read: () => 'Read a WhatsApp chat',
  whatsapp_picture: () => 'Look at a WhatsApp picture',
  whatsapp_open_link: (i) => `Open ${short(field(i, 'url'))}`,
  whatsapp_search: (i) => `Search WhatsApp “${short(field(i, 'query'))}”`,
  whatsapp_send: (i) => field(i, 'file') ? `Send ${field(i, 'file')} on WhatsApp to ${field(i, 'chat')}` : `Send on WhatsApp “${short(field(i, 'text'))}”`,
  whatsapp_reply: (i) => `Reply on WhatsApp “${short(field(i, 'text'))}”`,
};
