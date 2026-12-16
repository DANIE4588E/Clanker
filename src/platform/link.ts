/**
 * Joins the web version's pages to the desktop app's (desktop/host/src/link.rs carries the messages).
 *
 * The desktop app's page is the *engine*: it runs the chats, keeps the data and goes on while its
 * window is hidden. A page of the web version is a *client*: it has the same code, but anything that
 * must happen once (sending, stopping, changing what's saved) it asks the engine to do, and the
 * stores it shows are kept the same as the engine's (lib/mirror). A phone is neither, and everything
 * here does nothing there.
 *
 * Client calls are synchronous where the app's own functions are: to code that uses them, a store
 * action or submitMessage works the same in the web version. They're loopback requests, so quick.
 */
import { cover, desktopConfig, halt, isWebClient, LocalError, localFetch, localJsonSync, localSync } from './desktop';

/** Whether this page does the work, for itself and for the web version: the desktop app's window. */
export const isEngine = () => !!desktopConfig() && !isWebClient();

type Json = any;
type Handler = (...args: Json[]) => unknown;
type Message = { t: string; [key: string]: Json };
type Result = { ok: true; v?: Json } | { ok: false; error: string; name?: string };

// How long the engine may take to answer a synchronous call. The page is stuck meanwhile.
const CALL_WAIT_MS = 15_000;
const RECONNECT_MS = 700;

// ---- What either side may be asked -----------------------------------------------------------

const handlers = new Map<string, Handler>();
const listeners = new Map<string, (message: Message) => void>();

/**
 * What a client has open that a call may go by: the model picked, the project a new chat goes in.
 * The engine has its own, so a client sends its own along with each call (see lib/view).
 */
let views: { current: () => unknown; under: <T>(view: never, run: () => T) => T } | null = null;
export const setViews = (v: NonNullable<typeof views>) => void (views = v);

/** Runs `fn` for messages of type `t` from the other side. */
export const onMessage = (t: string, fn: (message: Message) => void) => void listeners.set(t, fn);

/** A function clients can call by `name`. */
export const handle = (name: string, fn: Handler) => void handlers.set(name, fn);

/**
 * `fn`, run by the engine wherever it's called from: in the web version, calling it has the engine
 * run it and waits for what it returns. Arguments and result have to be JSON data.
 */
export function engineSync<F extends (...args: never[]) => unknown>(name: string, fn: F): F {
  if (isWebClient()) return ((...args: Json[]) => callSync(name, args)) as unknown as F;
  if (isEngine()) handle(name, fn as unknown as Handler);
  return fn;
}

/** Like engineSync, for functions that take their time. An AbortSignal among the arguments only stops the wait. */
export function engineAsync<F extends (...args: never[]) => Promise<unknown>>(name: string, fn: F): F {
  if (isWebClient()) return ((...args: Json[]) => callAsync(name, args)) as unknown as F;
  if (isEngine()) handle(name, fn as unknown as Handler);
  return fn;
}

// JSON leaves out what's undefined, but `{ pinnedAt: undefined }` means something to a store action.
const UNDEFINED = '$undefined';
const pack = (value: unknown) => JSON.stringify(value, (_, v) => (v === undefined ? { [UNDEFINED]: 1 } : v));
function unpack(value: Json): Json {
  if (Array.isArray(value)) return value.map(unpack);
  if (!value || typeof value !== 'object') return value;
  if (UNDEFINED in value) return undefined;
  for (const key of Object.keys(value)) value[key] = unpack(value[key]);
  return value;
}

// ---- The engine ------------------------------------------------------------------------------

let socket: WebSocket | null = null;
let beforeReply = () => {};
/** Runs before each reply to a client: what its call changed goes out ahead of the reply. */
export const setBeforeReply = (fn: () => void) => void (beforeReply = fn);

/** Sends to every client, to one, or to all but one. */
export function toClients(m: Message, who: { to?: string; except?: string } = {}) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ ...who, m }));
}

function answer(message: Message) {
  const reply = (r: Result) => {
    beforeReply();
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (message.call) socket.send(JSON.stringify({ reply: message.call, v: r }));
    else if (message.id) toClients({ t: 'reply', id: message.id, r }, { to: message.from });
  };
  const fail = (e: unknown) =>
    reply({ ok: false, error: e instanceof Error ? e.message : String(e), ...(e instanceof Error && e.name !== 'Error' ? { name: e.name } : {}) });
  try {
    const fn = handlers.get(message.name);
    if (!fn) throw new Error(`Clanker's window doesn't know "${message.name}". Reload this page.`);
    const { args, view } = unpack(message.p);
    caller = message.from;
    const run = () => fn(...args);
    const result = views ? views.under(view as never, run) : run();
    if (result instanceof Promise && message.id) void result.then((v) => reply({ ok: true, v }), fail);
    else {
      // Nobody waits for it: as with `void refresh()` in the app itself.
      if (result instanceof Promise) result.catch(() => {});
      reply({ ok: true, v: result instanceof Promise ? undefined : result });
    }
  } catch (e) {
    fail(e);
  } finally {
    caller = '';
  }
}

let caller = '';
/** While a client's call runs: which client. */
export const currentCaller = () => caller;

function runEngine() {
  const c = desktopConfig()!;
  const ws = new WebSocket(`ws://127.0.0.1:${c.port}/local/link/engine?t=${encodeURIComponent(c.token)}`);
  let replaced = false;
  ws.onopen = () => {
    socket = ws;
    // The host has told clients to start over with this connection.
    listeners.get('connected')?.({ t: 'connected' });
  };
  ws.onmessage = (e) => {
    const message = JSON.parse(String(e.data)) as Message;
    if (message.t === 'call') answer(message);
    else if (message.t === 'replaced') replaced = true;
    else listeners.get(message.t)?.(message);
  };
  ws.onclose = () => {
    if (socket === ws) socket = null;
    if (!replaced) setTimeout(runEngine, RECONNECT_MS);
  };
}

// ---- A client ---------------------------------------------------------------------------------

let clientId = '';
/** The number of the newest message taken in, so one that arrives both ways counts once. */
let newest = 0;
const inbox: Message[] = [];
let working = false;

const waiting = new Map<string, { resolve: (v: Json) => void; reject: (e: Error) => void }>();
let nextCall = 0;

class EngineError extends Error {}

function unwrap(r: Result) {
  if (r.ok) return r.v;
  const e = new EngineError(r.error);
  if (r.name) e.name = r.name;
  throw e;
}

/** Takes messages in, in order. One that comes of handling another waits for it to be done. */
function take(messages: [number, Message][]) {
  for (const [n, m] of messages) {
    if (n <= newest) continue;
    newest = n;
    inbox.push(m);
  }
  if (working) return;
  working = true;
  try {
    for (let m = inbox.shift(); m; m = inbox.shift()) {
      try {
        if (m.t === 'reply') settle(m);
        else if (m.t === 'engine') engineChanged(m.up);
        else listeners.get(m.t)?.(m);
      } catch (e) {
        console.error(e);
      }
    }
  } finally {
    working = false;
  }
}

function settle(m: Message) {
  const w = waiting.get(m.id);
  waiting.delete(m.id);
  try {
    w?.resolve(unwrap(m.r));
  } catch (e) {
    w?.reject(e as Error);
  }
}

const clientPath = (what: string) => `/local/link/client/${clientId}/${what}`;

const drain = () => take(JSON.parse(localSync('GET', clientPath(`drain?after=${newest}`)).text));

/** Joins, or joins again after being dropped (a tab the browser froze). */
function join() {
  clientId = localJsonSync<{ id: string }>('/local/link/join').id;
  newest = 0;
  inbox.length = 0;
  for (const w of waiting.values()) w.reject(new EngineError('The connection to Clanker was lost.'));
  waiting.clear();
}

const payload = (args: Json[]) => ({ args: args.map((a) => (a instanceof AbortSignal ? undefined : a)), view: views?.current() });

/**
 * Has the engine run something and waits for it. Its changes are in this page's stores by then,
 * except with `quiet`, for calls made while rendering, when no store may change.
 */
export function callSync(name: string, args: Json[], quiet = false): Json {
  if (!clientId) {
    try {
      join();
    } catch (e) {
      const starting = e instanceof LocalError && e.status === 503;
      halt(starting ? 'Clanker is starting' : 'Clanker isn’t running', starting ? 'This page opens once it’s ready.' : 'Open Clanker on this computer.', true);
    }
  }
  const body = pack({ name, p: payload(args), waitMs: CALL_WAIT_MS });
  let r: Result;
  try {
    r = JSON.parse(localSync('POST', clientPath('call'), body).text);
  } catch (e) {
    // Dropped while the tab slept: what it asks for is still meant, so join again and ask again.
    if (!(e instanceof LocalError) || e.status !== 410) throw e;
    join();
    if (!quiet) resync();
    r = JSON.parse(localSync('POST', clientPath('call'), body).text);
  }
  if (!quiet) drain();
  return unwrap(r);
}

function callAsync(name: string, args: Json[]): Promise<Json> {
  const signal = args.find((a): a is AbortSignal => a instanceof AbortSignal);
  return new Promise((resolve, reject) => {
    const id = String(++nextCall);
    waiting.set(id, { resolve, reject });
    signal?.addEventListener('abort', () => {
      waiting.delete(id);
      reject(new Error('Aborted'));
    });
    try {
      post({ t: 'call', id, name, p: payload(args) });
    } catch (e) {
      waiting.delete(id);
      reject(e as Error);
    }
  });
}

/** Sends the engine a message that nothing waits for. Synchronous, to keep its place among calls. */
export function post(message: Message) {
  localSync('POST', clientPath('send'), pack(message));
}

let resync = () => {};
/** What brings the stores up to date from scratch, when messages were missed. */
export const setResync = (fn: () => void) => void (resync = fn);

let coverTimer: ReturnType<typeof setTimeout> | undefined;

/** The desktop app's page went away (it's reloading, or quitting), or is back. */
function engineChanged(up: boolean) {
  clearTimeout(coverTimer);
  if (up) {
    for (const w of waiting.values()) w.reject(new EngineError('Clanker restarted before it answered.'));
    waiting.clear();
    try {
      resync();
    } catch {
      return location.reload();
    }
    cover(null);
  } else {
    // A reload is over in a moment; only say so when it isn't.
    coverTimer = setTimeout(() => cover('Reconnecting to Clanker…', 'Its window on this computer is restarting.'), 1200);
  }
}

function runClient() {
  const c = desktopConfig()!;
  const id = clientId;
  const ws = new WebSocket(`ws://127.0.0.1:${c.port}${clientPath(`socket?after=${newest}&t=${encodeURIComponent(c.token)}`)}`);
  let opened = false;
  ws.onopen = () => {
    opened = true;
  };
  ws.onmessage = (e) => {
    // Joined again since, which starts the numbers over.
    if (clientId !== id) return;
    take([JSON.parse(String(e.data))]);
    if (ws.readyState === WebSocket.OPEN) ws.send(String(newest));
  };
  ws.onclose = () => void recover(opened);
}

/** After the socket closed: picks up where it left off, starts over, or waits for Clanker to be back. */
async function recover(wasOpen: boolean) {
  if (!wasOpen) await new Promise((r) => setTimeout(r, RECONNECT_MS));
  try {
    await localFetch(clientPath(`drain?after=${newest}`));
    runClient();
  } catch (e) {
    if (!(e instanceof LocalError)) return gone();
    try {
      // 503 until the engine's page is up.
      join();
      resync();
      cover(null);
      runClient();
    } catch {
      setTimeout(() => void recover(true), RECONNECT_MS);
    }
  }
}

/** The host itself is gone: Clanker was quit. It's on another port when it's back, so the page starts over then. */
function gone() {
  cover('Clanker isn’t running', 'Open it on this computer to carry on here.');
  const look = async () => {
    // The computer only slept, or the network stack hiccuped: the same Clanker answers again.
    const same = await localFetch(clientPath(`drain?after=${newest}`)).then(
      () => true,
      (e) => e instanceof LocalError
    );
    if (same) {
      cover(null);
      return void recover(true);
    }
    const back = await fetch(`${location.origin}/index.html`, { cache: 'no-store' })
      .then((r) => r.ok)
      .catch(() => false);
    if (back) location.reload();
    else setTimeout(look, 2000);
  };
  setTimeout(look, 1500);
}

let started = false;

/** Starts exchanging messages, once every module that takes them has loaded. Does nothing on a phone. */
export function startLink() {
  if (started || !desktopConfig()) return;
  started = true;
  if (isWebClient()) runClient();
  else runEngine();
}
