import { desktopConfig } from './desktop';

/** Statuses whose Response must have no body. */
const NULL_BODY = new Set([204, 205, 304]);
/** About the host's connection to the page, not the server's reply. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding']);

/**
 * In the desktop app, sends fetches to other sites through the host's /local/proxy
 * (desktop/host/src/local.rs). A phone app may call any server, but a web page only servers that
 * allow its origin (CORS), and several the app needs don't: chatgpt.com (Codex chat, models and
 * usage), Claude's usage endpoint, Google's Cloud Code. Through the host the app reaches them as a
 * phone does, with the headers a browser would drop (User-Agent) intact. Replies stream back, so
 * streamed chat works, and aborting the fetch closes the host's request too.
 *
 * Requests to the page's own server and to the host itself go straight through.
 *
 * Calls to paired devices go through a port of their own. One that's away holds its connections for
 * seconds, and a web view opens only six per port, so they would keep everything else waiting.
 */
export function installFetchProxy() {
  const config = desktopConfig();
  if (!config || typeof globalThis.fetch !== 'function' || typeof location === 'undefined') return;
  const direct = globalThis.fetch.bind(globalThis);
  const endpoint = (headers: Headers) =>
    `http://127.0.0.1:${(headers.has('X-Clanker-Peer') ? config.devicesPort : config.proxyPort) ?? config.port}/local/proxy`;
  const hostPorts = new Set([config.port, config.syncPort, config.computerPort, config.proxyPort, config.devicesPort].filter(Boolean).map(String));

  const passThrough = (url: URL) =>
    !/^https?:$/.test(url.protocol) ||
    url.origin === location.origin ||
    ((url.hostname === '127.0.0.1' || url.hostname === 'localhost') && hostPorts.has(url.port));

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL;
    let request: Request;
    try {
      url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (passThrough(url)) return direct(input, init);
      request = new Request(input, init);
    } catch {
      return direct(input, init);
    }

    // A Request drops headers a page may not set (User-Agent); the ones given directly keep them.
    const headers = new Headers(request.headers);
    if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));
    const pairs: [string, string][] = [];
    headers.forEach((value, name) => pairs.push([name, value]));
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer();

    const res = await direct(endpoint(headers), {
      method: 'POST',
      headers: {
        'X-Clanker-Local': config.token,
        'X-Clanker-Url': encodeURIComponent(url.href),
        'X-Clanker-Method': encodeURIComponent(request.method),
        'X-Clanker-Headers': encodeURIComponent(JSON.stringify(pairs)),
        'Content-Type': 'application/octet-stream',
      },
      body,
      signal: request.signal,
    });

    const packed = res.headers.get('X-Clanker-Proxy-Headers');
    if (packed === null) {
      // The host couldn't reach the server: fail the way fetch does when the network does.
      const detail = await res
        .json()
        .then((j: { error?: string }) => j?.error ?? '')
        .catch(() => '');
      throw new TypeError(detail ? `Failed to fetch: ${detail}` : 'Failed to fetch');
    }
    const replyHeaders = new Headers();
    for (const [name, value] of JSON.parse(decodeURIComponent(packed)) as [string, string][]) {
      if (HOP_BY_HOP.has(name)) continue;
      try {
        replyHeaders.append(name, value);
      } catch {
        // A header a Response may not carry (set-cookie); nothing here reads it.
      }
    }
    const response = new Response(NULL_BODY.has(res.status) ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: replyHeaders,
    });
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  }) as typeof fetch;
}
