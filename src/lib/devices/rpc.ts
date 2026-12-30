import { agentHandlers } from '@/lib/agent/bridge';
import { scheduleHandlers } from '@/lib/schedules/claims';
import { devicesReady, useDevices, type PairedDevice } from '@/store/devices';
import { hostedHandlers } from './hosted';
import { contact, onRequests, type AppAnswer, type AppRequest, type Contact } from './host';
import { locationHandlers } from './location';
import { answerPairing, forget } from './pairing';
import { heardFrom, meet } from './reach';
import { isSealed, openRequest, sealReply } from './seal';
import { syncHandlers } from './sync';

/**
 * Answers paired devices' requests to the app itself: syncing, and chats that run here. The
 * listener (see ./host) has checked that each comes from a paired device; what that device may ask
 * for goes by the access it has here.
 */
export type Handler = (body: any, from: PairedDevice) => unknown;

export class RpcError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const handlers: Record<string, Handler> = {
  hello: (body: Contact, from) => {
    meet(from.id, body);
    return contact();
  },
  unpair: (_, from) => {
    // After the answer is on its way: it's sealed with the pair's token.
    setTimeout(() => forget(from.id), 500);
    return {};
  },
  ...syncHandlers,
  ...hostedHandlers,
  ...scheduleHandlers,
  ...agentHandlers,
  ...locationHandlers,
};

/** Running chats here (a schedule's Run now among them, and what the always-on agent asks to do) uses this device's files, shell and keys. */
const needsFull = (method: string) => method in hostedHandlers || method in agentHandlers || method === 'schedule.run';

const refuse = (status: number, error: string): AppAnswer => ({ status, body: { error } });

export async function answer(request: AppRequest): Promise<AppAnswer> {
  const { method, peerId, body, address } = request;
  try {
    if (peerId === null) return method === 'pair' ? await answerPairing(body, address) : refuse(401, 'This device isn’t paired.');
    await devicesReady();
    const from = useDevices.getState().devices.find((d) => d.theirId === peerId);
    if (!from?.token) return refuse(401, 'This device was unpaired. Pair it again.');
    if (!isSealed(body)) return refuse(426, 'That device has an older version of Clanker. Update it there.');
    const asked = await openRequest<unknown>(from.token, method, body);
    const handler = handlers[method];
    if (!handler) return refuse(404, `Clanker doesn’t know "${method}" here. Update it on both devices.`);
    if (needsFull(method) && from.access !== 'full') return refuse(403, `${from.name} only syncs with this device. To run chats here, give it full access on this device, in Settings → Devices.`);
    const result = await handler(asked, from);
    // After "hello", which says its port.
    heardFrom(from.id, address);
    return { status: 200, body: await sealReply(from.token, method, body, result) };
  } catch (e) {
    return refuse(e instanceof RpcError ? e.status : 500, e instanceof Error ? e.message : String(e));
  }
}

export const startDeviceRpc = () => onRequests(answer);
