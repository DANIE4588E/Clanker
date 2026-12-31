import { isDesktop, localJson } from '@/platform/desktop';
import { engineAsync } from '@/platform/link';
import { usePlugins } from '@/store/plugins';
import { ClankerWhatsApp } from '../../modules/clanker-whatsapp';
import { pluginById, pluginReady } from './plugins/catalog';

/**
 * The user's own WhatsApp, linked to this device like WhatsApp Web (desktop/whatsapp): in the desktop
 * app by its host, on Android by a library in the app (modules/clanker-whatsapp). Either keeps the
 * messages and holds every rule about sending; this only asks it. Each device has a link of its own.
 */

export type WhatsAppStatus = {
  state: 'off' | 'starting' | 'qr' | 'connected' | 'reconnecting' | 'loggedOut' | 'error';
  /** What the code to scan says. */
  qr: string | null;
  /** The code to type in on the phone, when linking by number. */
  code: string | null;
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

/** Files go to the phone's library as text, all in memory at once, which is more than a phone has for the largest. */
const PHONE_MAX_FILE = 20 * 1024 * 1024;

/** Whether WhatsApp can be linked on this device: not on iPhones, nor in builds without the library. */
export const canLinkWhatsApp = () => isDesktop() || !!ClankerWhatsApp?.available();

async function call<T>(path: string, body?: unknown): Promise<T> {
  if (isDesktop()) return localJson<T>(`/local/whatsapp/${path}`, body, path === 'status' ? 'GET' : undefined);
  if (!ClankerWhatsApp?.available()) throw new Error('This build of Clanker can’t link WhatsApp. Link it in the desktop app instead.');
  const answer = JSON.parse(await ClankerWhatsApp.call(path, JSON.stringify(body ?? {}))) as { value: T } | { error: string };
  if ('error' in answer) throw new Error(answer.error);
  return answer.value;
}

/**
 * Keeps the app going while the user is in WhatsApp typing in the code, which a notification shows
 * there. A computer needs none of this.
 */
export const showLinkCode = (code: string) =>
  void ClankerWhatsApp?.keepLinking(`WhatsApp code: ${code}`, 'Enter it in WhatsApp, then come back to Clanker.').catch(() => {});
export const hideLinkCode = () => void ClankerWhatsApp?.stopLinking().catch(() => {});

/** A link that ended shows on the plugin, which then needs reconnecting; one that's back doesn't. */
function noteLink(s: WhatsAppStatus) {
  const { accounts, patchAccount } = usePlugins.getState();
  const account = accounts.whatsapp;
  const broken = s.state === 'off' || s.state === 'loggedOut' || s.state === 'error';
  if (account && (broken || s.state === 'connected') && !!account.needsReconnect !== broken) patchAccount('whatsapp', { needsReconnect: broken });
}

export const whatsappStatus = engineAsync('whatsappStatus', async (): Promise<WhatsAppStatus> => {
  const s = await call<WhatsAppStatus>('status');
  noteLink(s);
  return s;
});

/** Starts linking: the status then has the code to scan, or with `phone` the one to type in on the phone with that number. */
export const linkWhatsApp = engineAsync('linkWhatsApp', async (phone?: string) => call<void>('link', { phone }));

/** Gives up on a link that wasn't made yet. */
export const cancelWhatsAppLink = engineAsync('cancelWhatsAppLink', async () => call<void>('cancel'));

/** Ends the link and deletes the messages kept on this device. */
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
export const whatsappUnanswered = (after: number | undefined, talks: boolean, name: string) => ask<{ seq: number; messages: WhatsAppMessage[]; userAt: Record<string, number> }>('unanswered', { after, talks, name });

/** What anyone, the user included, said to the agent itself since `after`: by `name`, the one the user gave it, in answer to it, or going on from what it said. */
export const whatsappSpoken = (after: number | undefined, name: string) => ask<{ seq: number; messages: WhatsAppMessage[] }>('spoken', { after, name });

/**
 * Sends a message; the host puts "Clanker:" in front. `auto`: the user didn't see it first, so it has
 * to answer a message (`answers`) that the host agrees may be answered. `talk`: it was spoken to itself, going by `name`.
 */
export const whatsappSend = async (m: { key: string; chat: string; text: string; attachment?: { name: string; data: string; document: boolean }; mentions?: string[]; answers?: string; auto?: boolean; talk?: boolean; name?: string }) => {
  if (!isDesktop() && m.attachment && m.attachment.data.length > (PHONE_MAX_FILE / 3) * 4) throw new Error('Not sent: a phone can send files up to 20 MiB. Larger ones go out from the desktop app.');
  return ask<{ id: string; text: string }>(m.attachment ? 'attachment' : 'send', m);
};
