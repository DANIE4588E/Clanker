import { stopStreaming, submitMessage } from '@/lib/chat';
import { isDesktop, localFetch, localJson } from '@/platform/desktop';
import { isWorking, useChats } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { exportItems, forExport, importItems, manifest, readFile, revisionOf, startSyncTracking, writeFile } from './sync';

/**
 * The desktop app's side of requests from paired devices for the app itself (chat sync, turns run
 * here). Its host forwards them from the device API (/v1/app/<method>) and this loop answers them,
 * so that logic is the same TypeScript as everywhere else.
 */

type RpcRequest = {
  id: string;
  method: string;
  peerId: string;
  peerName: string;
  peerDeviceId?: string | null;
  peerPermission: 'read' | 'ask' | 'full';
  body: any;
};

class RpcError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const needWrite = (req: RpcRequest) => {
  if (req.peerPermission === 'read') throw new RpcError(403, `${req.peerName} may only read from this computer.`);
};

/** Chats a turn was just sent to: working, even before the reply has started. */
const starting = new Map<string, number>();

const handlers: Record<string, (req: RpcRequest) => unknown> = {
  'sync.manifest': async (req) => {
    await startSyncTracking();
    return { ...manifest(), canWrite: req.peerPermission !== 'read' };
  },
  'sync.get': (req) => exportItems(Array.isArray(req.body.keys) ? req.body.keys.map(String) : []),
  'sync.put': (req) => {
    needWrite(req);
    return importItems(req.body);
  },
  'sync.file.get': (req) => ({ base64: readFile(String(req.body.file ?? '')) }),
  'sync.file.put': (req) => {
    needWrite(req);
    writeFile(String(req.body.file ?? ''), String(req.body.base64 ?? ''));
    return { ok: true };
  },

  'turn.send': (req) => {
    // The turn runs with this computer's tools, its files and shell included.
    if (req.peerPermission !== 'full') {
      throw new RpcError(403, `Running chats here needs full access. On this computer, give ${req.peerName} full access in Settings → Devices.`);
    }
    const id = String(req.body.conversationId ?? '');
    if (!useChats.getState().conversations[id]) throw new RpcError(404, 'That chat isn’t on this computer yet.');
    if (!useSettings.getState().active) throw new RpcError(409, 'Clanker on this computer has no model picked. Pick one there first.');
    submitMessage(id, String(req.body.text ?? ''), Array.isArray(req.body.attachments) ? req.body.attachments : []);
    starting.set(id, Date.now());
    return { ok: true };
  },
  'turn.state': (req) => {
    const id = String(req.body.conversationId ?? '');
    const c = useChats.getState().conversations[id];
    if (!c) throw new RpcError(404, 'That chat isn’t on this computer.');
    const live = isWorking(c);
    if (live) starting.delete(id);
    const since = starting.get(id);
    const working = live || (since !== undefined && Date.now() - since < 15_000);
    return { working, chat: forExport(c), ...(working ? {} : { rev: revisionOf(`c:${id}`) }) };
  },
  'turn.stop': (req) => {
    if (req.peerPermission !== 'full') throw new RpcError(403, 'Only a device with full access can stop chats here.');
    const id = String(req.body.conversationId ?? '');
    starting.delete(id);
    stopStreaming(id);
    return { ok: true };
  },
};

async function answer(req: RpcRequest) {
  let status = 200;
  let body: unknown;
  try {
    const handler = handlers[req.method];
    if (!handler) throw new RpcError(404, `Unknown request "${req.method}". Update Clanker on both devices.`);
    body = (await handler(req)) ?? {};
  } catch (e) {
    status = e instanceof RpcError ? e.status : 500;
    body = { error: e instanceof Error ? e.message : String(e) };
  }
  await localJson('/local/rpc/reply', { id: req.id, status, body }).catch(() => {});
}

let running = false;

/** Answers paired devices' requests while the desktop app is open. */
export function startDeviceRpc() {
  if (running || !isDesktop()) return;
  running = true;
  void (async () => {
    for (;;) {
      try {
        const res = await localFetch('/local/rpc/next');
        if (res.status === 204) continue;
        void answer((await res.json()) as RpcRequest);
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  })();
}
