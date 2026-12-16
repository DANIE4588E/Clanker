import { fetch } from '@/lib/net';
import { pairingLinkParams } from '@/lib/remote/pairing';
import { hmacSha256, toHex } from '@/lib/remote/signing';
import { randomBytes } from '@/lib/subscriptions/pkce';
import { engineAsync, engineSync } from '@/platform/link';
import { handleFor, selfDeviceId, useDevices, type DeviceAccess, type PairedDevice } from '@/store/devices';
import { MAX_URLS, RemoteDevice } from './client';
import { callbackUrl, canHost, contact, letIn, listen, stopListening, type AppAnswer, type Contact } from './host';

/**
 * Pairing two devices. One shows a link (or its QR code) with its addresses and a secret code; the
 * other opens it and calls. Each proves to the other that it has the code, and both make the same
 * token from it, so neither the code nor the token is ever sent. From then on both keep the same
 * kind of record of each other (store/devices) and either may call.
 *
 *   clanker://pair?kind=device&v=2&id=…&name=…&os=…&code=…&access=full|sync&url=…&url=…
 *
 * A code works for one device, for ten minutes. A computer running only the host answers for itself,
 * with the same exchange (desktop/host/src/pairing.rs).
 */
export type PairLink = { id: string; name: string; os?: string; code: string; access: DeviceAccess; urls: string[] };

const CODE_MS = 10 * 60 * 1000;
const CALL_MS = 5000;

const sign = (code: string, ...parts: string[]) => toHex(hmacSha256(code, parts.join('\n')));

const proofOfAsking = (code: string, hostId: string, payload: string) => sign(code, 'clanker-pair-v2', hostId, payload);
const proofOfAnswer = (code: string, nonce: string, payload: string) => sign(code, 'clanker-paired-v2', nonce, payload);
export const tokenFor = (code: string, hostId: string, guestId: string) => sign(code, 'clanker-token-v2', hostId, guestId);

// ---- Links -----------------------------------------------------------------------------------

type Params = Record<string, string | string[] | undefined>;

function httpUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** From a clanker://pair link's parameters. Throws when they're from a version that pairs another way. */
export function devicePairingFromParams(params: Params): PairLink | null {
  const all = (key: string) => [params[key] ?? []].flat();
  const one = (key: string) => all(key)[0]?.trim() ?? '';
  if (one('kind') !== 'device') return null;
  if (one('v') !== '2') throw new Error('That code is from another version of Clanker. Update both devices, then make a new code.');
  const urls = all('url').map((u) => u.trim().replace(/\/+$/, '')).filter(httpUrl);
  if (!one('id') || one('code').length < 32 || !urls.length) return null;
  return {
    id: one('id'),
    name: one('name').slice(0, 60) || 'Device',
    os: one('os') || undefined,
    code: one('code'),
    access: one('access') === 'full' ? 'full' : 'sync',
    urls: [...new Set(urls)],
  };
}

export function parseDeviceLink(text: string): PairLink | null {
  const params = pairingLinkParams(text);
  return params && devicePairingFromParams(params);
}

export function deviceLink(p: PairLink) {
  const parts: [string, string][] = [
    ['kind', 'device'],
    ['v', '2'],
    ['id', p.id],
    ['name', p.name],
    ['os', p.os ?? ''],
    ['code', p.code],
    ['access', p.access],
    ...p.urls.map((u): [string, string] => ['url', u]),
  ];
  return `clanker://pair?${parts.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

// ---- Showing a code --------------------------------------------------------------------------

let offer: { code: string; access: DeviceAccess; until: number; usedBy?: string } | null = null;

/** Makes a code for another device to pair with, in place of any before it. */
export const makePairCode = engineAsync('pair.make', async (access: DeviceAccess): Promise<{ link: string; until: number }> => {
  if (!canHost()) throw new Error('This device can’t show a code. Show one on the other device and scan it here.');
  await listen();
  const me = await contact();
  if (!me.urls.length) throw new Error('This device isn’t on a network others can reach. Connect to Wi-Fi (or a VPN such as Tailscale) and try again.');
  offer = { code: toHex(randomBytes(16)), access, until: Date.now() + CODE_MS };
  return { link: deviceLink({ id: me.id, name: me.name, os: me.os, code: offer.code, access, urls: me.urls }), until: offer.until };
});

/** Takes back a code that's no longer shown. */
export const endPairCode = engineSync('pair.end', () => {
  offer = null;
  stopIfAlone();
});

/** With nobody paired, nothing listens. */
function stopIfAlone() {
  if (!useDevices.getState().devices.length) void stopListening().catch(() => {});
}

const no = (status: number, error: string): AppAnswer => ({ status, body: { error } });

/** Answers a device asking to pair (see ./rpc). */
export async function answerPairing(body: unknown, address?: string | null): Promise<AppAnswer> {
  const { payload, proof } = (body ?? {}) as { payload?: unknown; proof?: unknown };
  if (!offer || Date.now() > offer.until) return no(410, 'That code has run out. Make a new one on the other device.');
  const { code, access } = offer;
  if (typeof payload !== 'string' || proof !== proofOfAsking(code, selfDeviceId(), payload)) return no(403, 'That code isn’t right. Make a new one on the other device.');
  const { nonce, ...them } = JSON.parse(payload) as Contact & { nonce: string };
  // The same device may ask again, as when the first answer got lost.
  if (offer.usedBy && offer.usedBy !== them.id) return no(410, 'That code was used already. Make a new one on the other device.');
  offer.usedBy = them.id;
  // It may not know its own addresses, but it's calling from one.
  const from = callbackUrl(address, them);
  keep({ ...them, urls: [...(them.urls ?? []), ...(from ? [from] : [])] }, tokenFor(code, selfDeviceId(), them.id), access);
  await letIn();
  const reply = JSON.stringify(await contact());
  return { status: 200, body: { payload: reply, proof: proofOfAnswer(code, nonce, reply) } };
}

// ---- Using one -------------------------------------------------------------------------------

/** Pairs with the device a link came from. */
export const pairDevice = engineAsync('pair.use', async (link: PairLink): Promise<{ id: string; name: string }> => {
  if (link.id === selfDeviceId()) throw new Error('That’s this device’s own code. Open it on the other device.');
  // The other device calls here too, so this one listens before it says where it is.
  if (canHost()) await listen().catch(() => {});
  const nonce = toHex(randomBytes(16));
  const payload = JSON.stringify({ ...(await contact()), nonce });
  const body = JSON.stringify({ payload, proof: proofOfAsking(link.code, link.id, payload) });
  let refusal = '';
  for (const url of link.urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CALL_MS);
    try {
      const res = await fetch(`${url}/v1/pair`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' }, signal: controller.signal });
      const reply = (await res.json()) as { error?: string; payload?: string; proof?: string };
      if (!res.ok) {
        refusal = reply.error ?? `It answered with HTTP ${res.status}.`;
        continue;
      }
      // Something else at that address can't prove it has the code.
      if (typeof reply.payload !== 'string' || reply.proof !== proofOfAnswer(link.code, nonce, reply.payload)) continue;
      const them = JSON.parse(reply.payload) as Contact;
      if (them.id !== link.id) continue;
      const device = keep({ ...them, urls: [...new Set([url, ...them.urls])] }, tokenFor(link.code, link.id, selfDeviceId()), link.access);
      await letIn().catch(() => {});
      return { id: device.id, name: device.name };
    } catch {
      // Not at this address.
    } finally {
      clearTimeout(timer);
    }
  }
  stopIfAlone();
  throw new Error(
    refusal ||
      `Couldn’t reach ${link.name}. Keep its code on screen, and check that both devices are on the same network (or VPN). On Windows, Clanker has to be allowed through the firewall.`
  );
});

/** Saves a device just paired. One paired before keeps its handle and what was set for it here. */
function keep(them: Contact, token: string, access: DeviceAccess): PairedDevice {
  const { devices, save } = useDevices.getState();
  const before = devices.find((d) => d.id === them.id);
  const name = String(them.name ?? '').trim().slice(0, 60) || 'Device';
  const device: PairedDevice = {
    folders: [],
    askFirst: false,
    ...before,
    id: them.id,
    peerId: selfDeviceId(),
    theirId: them.id,
    token,
    name,
    handle: before?.handle ?? handleFor(name, devices.map((d) => d.handle)),
    urls: [...new Set([...(them.urls ?? []).filter(httpUrl), ...(before?.urls ?? [])])].slice(0, MAX_URLS),
    port: them.port,
    node: them.node ?? before?.node,
    platform: them.platform,
    os: them.os,
    access,
    permission: access === 'full' ? 'full' : 'read',
    pairedAt: Date.now(),
    lastSeen: Date.now(),
  };
  save(device);
  return device;
}

// ---- Afterwards ------------------------------------------------------------------------------

/** Ends a pair on both devices; on the other one only if it can be reached now. */
export const unpair = engineAsync('pair.remove', async (id: string) => {
  const device = useDevices.getState().devices.find((d) => d.id === id);
  if (!device) return;
  const told = new RemoteDevice(device).app('unpair').catch(() => {});
  await Promise.race([told, new Promise((r) => setTimeout(r, 4000))]);
  forget(id);
});

/** Drops the pair here, as when the other device ended it. */
export function forget(id: string) {
  useDevices.getState().remove(id);
  void letIn().catch(() => {});
  stopIfAlone();
}

/** Changes what the other device may do here. */
export const setAccess = engineAsync('pair.access', async (id: string, access: DeviceAccess) => {
  useDevices.getState().update(id, { access });
  await letIn();
});
