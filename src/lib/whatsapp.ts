import { localJson } from '@/platform/desktop';
import { engineAsync } from '@/platform/link';
import { usePlugins } from '@/store/plugins';
import { pluginById, pluginReady } from './plugins/catalog';

/**
 * The user's own WhatsApp, linked to the desktop app like WhatsApp Web (desktop/host/src/whatsapp.rs).
 * The host keeps the messages and holds every rule about sending; this only asks it.
 */

export type WhatsAppStatus = {
  state: 'off' | 'starting' | 'qr' | 'connected' | 'reconnecting' | 'loggedOut' | 'error';
  /** What the code to scan says. */
  qr: string | null;
  account: string | null;
  error: string | null;
  /** How much of the history came over, 0 to 100. */
  history: number | null;
  messages: number;
};

export type WhatsAppChat = { id: string; name: string; /** What they call themselves, where the user saved them as something else. */ ownName: string | null; group: boolean; lastAt: number; lastText: string; lastFromMe: boolean };

export type WhatsAppMessage = {
  seq: number;
  id: string;
  chat: string;
  chatName: string;
  group: boolean;
  sender: string;
  /** Original participant address, before phone/LID alias resolution. */
  participant?: string;
  mentions?: string[];
  ownerName?: string;
  senderName: string;
  fromMe: boolean;
  /** Clanker wrote it for the user. */
  byClanker: boolean;
  at: number;
  text: string;
  mentionsMe: boolean;
  /** What there is to look at (see whatsappPicture): a photo, a sticker, a video's still or a link's preview. */
  picture?: 'photo' | 'sticker' | 'video' | 'link' | null;
};

/** `small`: only the preview that came with the message, as the full picture couldn't be had. */
export type WhatsAppPicture = { kind: NonNullable<WhatsAppMessage['picture']>; jpeg: string; width: number; height: number; small: boolean };

/** A link opened by the host. `text` is a page's HTML; a file that is neither page nor picture has neither. */
export type OpenedLink = { url: string; status: number; type: string; text: string | null; image: { jpeg: string; width: number; height: number } | null };

const call = <T>(path: string, body?: unknown) => localJson<T>(`/local/whatsapp/${path}`, body);

/** A link that ended shows on the plugin, which then needs reconnecting; one that's back doesn't. */
function noteLink(s: WhatsAppStatus) {
  const { accounts, patchAccount } = usePlugins.getState();
  const account = accounts.whatsapp;
  const broken = s.state === 'off' || s.state === 'loggedOut' || s.state === 'error';
  if (account && (broken || s.state === 'connected') && !!account.needsReconnect !== broken) patchAccount('whatsapp', { needsReconnect: broken });
}

export const whatsappStatus = engineAsync('whatsappStatus', async (): Promise<WhatsAppStatus> => {
  const s = await localJson<WhatsAppStatus>('/local/whatsapp/status', undefined, 'GET');
  noteLink(s);
  return s;
});

/** Starts linking: the status then has the code to scan. */
export const linkWhatsApp = engineAsync('linkWhatsApp', async () => call<void>('link'));

/** Gives up on a link that wasn't made yet. */
export const cancelWhatsAppLink = engineAsync('cancelWhatsAppLink', async () => call<void>('cancel'));

/** Ends the link and deletes the messages kept on this computer. */
export const unlinkWhatsApp = engineAsync('unlinkWhatsApp', async () => call<void>('unlink'));

/** Added here, linked, and not waiting to be linked again. */
export function whatsappReady() {
  const plugin = pluginById('whatsapp');
  return !!plugin && pluginReady(plugin);
}

/** Whether the user lets it send there at all ("Allow changes"). */
export const whatsappWrites = () => usePlugins.getState().installed.whatsapp?.write !== false;

/** Calls the host for a tool; when that fails because the link ended, the plugin says so too. */
async function ask<T>(path: string, body: unknown): Promise<T> {
  try {
    return await call<T>(path, body);
  } catch (e) {
    await whatsappStatus().catch(() => {});
    throw e;
  }
}

export const whatsappChats = (query: string, limit: number) => ask<WhatsAppChat[]>('chats', { query, limit });
export const whatsappMessages = (chat: string, before: number | undefined, limit: number) => ask<WhatsAppMessage[]>('messages', { chat, before, limit });
export const whatsappSearch = (query: string, chat: string | undefined, limit: number) => ask<WhatsAppMessage[]>('search', { query, chat, limit });

/** The picture in a message, fetched from WhatsApp now. */
export const whatsappPicture = (chat: string, id: string) => ask<WhatsAppPicture>('picture', { chat, id });

/** Opens a link someone sent. The host refuses addresses on this computer or its network, redirects included. */
export const openSentLink = (url: string) => call<OpenedLink>('open', { url });

/** What others wrote since `after` that nobody answered; without `after`, only how far things are now. `talks` leaves out what whatsappSpoken gives. */
export const whatsappUnanswered = (after: number | undefined, talks: boolean) => ask<{ seq: number; messages: WhatsAppMessage[]; userAt: Record<string, number> }>('unanswered', { after, talks });

/** What anyone, the user included, said to Clanker itself since `after`: by name, in answer to it, or going on from what it said. */
export const whatsappSpoken = (after: number | undefined) => ask<{ seq: number; messages: WhatsAppMessage[] }>('spoken', { after });

/**
 * Sends a message; the host puts "Clanker:" in front. `auto`: the user didn't see it first, so it has
 * to answer a message (`answers`) that the host agrees may be answered. `talk`: it was spoken to itself.
 */
export const whatsappSend = (m: { key: string; chat: string; text: string; attachment?: { name: string; data: string; document: boolean }; mentions?: string[]; answers?: string; auto?: boolean; talk?: boolean }) => ask<{ id: string; text: string }>(m.attachment ? 'attachment' : 'send', m);
