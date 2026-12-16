import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import { hmacSha256, toHex } from '@/lib/remote/signing';
import { randomBytes } from '@/lib/subscriptions/pkce';

/**
 * What paired devices say to each other's app (/v1/app) is encrypted: it carries chats and keys, and
 * on a home network it goes over plain HTTP. AES-256-GCM, with a key made from the pair's token,
 * which never travels. Each message is tied to its method and to the request it belongs to, so none
 * can be passed off as another's. The signature on the request (see lib/remote/signing) says when it
 * was made and that it's new.
 */
export type Sealed = { id: string; sealed: string };

const keys = new Map<string, Promise<AESEncryptionKey>>();

function keyFor(token: string) {
  let key = keys.get(token);
  if (!key) {
    key = AESEncryptionKey.import(hmacSha256(token, 'clanker-seal-v1'));
    key.catch(() => keys.delete(token));
    keys.set(token, key);
  }
  return key;
}

const about = (kind: 'ask' | 'reply', method: string, id: string) => new TextEncoder().encode(`${kind}\n${method}\n${id}`);

async function seal(token: string, kind: 'ask' | 'reply', method: string, id: string, value: unknown): Promise<Sealed> {
  const text = new TextEncoder().encode(JSON.stringify(value ?? null));
  const data = await aesEncryptAsync(text, await keyFor(token), { additionalData: about(kind, method, id) });
  return { id, sealed: await data.combined('base64') };
}

async function open<T>(token: string, kind: 'ask' | 'reply', method: string, id: string, sealed: string): Promise<T> {
  const bytes = await aesDecryptAsync(AESSealedData.fromCombined(sealed), await keyFor(token), { additionalData: about(kind, method, id) });
  return JSON.parse(new TextDecoder().decode(bytes as Uint8Array)) as T;
}

export const isSealed = (body: unknown): body is Sealed =>
  !!body && typeof body === 'object' && typeof (body as Sealed).sealed === 'string' && typeof (body as Sealed).id === 'string';

export const sealRequest = (token: string, method: string, value: unknown) => seal(token, 'ask', method, toHex(randomBytes(12)), value);
export const openRequest = <T>(token: string, method: string, body: Sealed) => open<T>(token, 'ask', method, body.id, body.sealed);
export const sealReply = (token: string, method: string, request: Sealed, value: unknown) => seal(token, 'reply', method, request.id, value);
export const openReply = <T>(token: string, method: string, request: Sealed, reply: Sealed) => open<T>(token, 'reply', method, request.id, reply.sealed);
