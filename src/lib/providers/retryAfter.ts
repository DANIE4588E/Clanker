type HeadersLike = { get(name: string): string | null };

/** Retry-After may describe a weekly quota reset: don't truncate it to an hour. */
export function parseRetryAfterMs(headers?: HeadersLike, now = Date.now()): number | undefined {
  const raw = headers?.get('retry-after');
  if (!raw?.trim()) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : undefined;
  const at = Date.parse(raw);
  return Number.isFinite(at) && at > now ? at - now : undefined;
}

function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n > 1e12 ? n : n * 1000;
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : undefined;
}

function duration(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value * 1000 : undefined;
  if (typeof value !== 'string') return undefined;
  if (/^\d+(?:\.\d+)?$/.test(value.trim())) return duration(Number(value));
  let ms = 0;
  for (const match of value.matchAll(/(\d+(?:\.\d+)?)\s*(d(?:ays?)?|h(?:ours?)?|m(?:in(?:utes?)?)?|s(?:ec(?:onds?)?)?)/gi)) {
    ms += Number(match[1]) * ({ d: 86400000, h: 3600000, m: 60000, s: 1000 }[match[2][0].toLowerCase()] ?? 0);
  }
  return ms > 0 ? ms : undefined;
}

/** Quota reset hints sent by Codex, Claude and Google in HTTP errors or SSE error events. */
export function providerRetryAfterMs(headers?: HeadersLike, body?: unknown, now = Date.now()): number | undefined {
  const delays: number[] = [];
  const add = (ms: number | undefined) => { if (ms != null && Number.isFinite(ms) && ms > 0) delays.push(ms); };
  add(parseRetryAfterMs(headers, now));
  for (const name of ['anthropic-ratelimit-unified-reset', 'x-ratelimit-reset']) {
    const at = timestamp(headers?.get(name));
    if (at) add(at - now);
  }
  for (const [used, reset, fraction] of [
    ['x-codex-primary-used-percent', 'x-codex-primary-reset-after-seconds', false],
    ['x-codex-secondary-used-percent', 'x-codex-secondary-reset-after-seconds', false],
    ['anthropic-ratelimit-unified-5h-utilization', 'anthropic-ratelimit-unified-5h-reset', true],
    ['anthropic-ratelimit-unified-7d-utilization', 'anthropic-ratelimit-unified-7d-reset', true],
  ] as const) {
    const raw = headers?.get(used);
    if (raw != null && Number(raw) >= (fraction ? 1 : 100)) {
      const value = headers?.get(reset);
      add(fraction ? (timestamp(value) ?? now) - now : duration(value));
    }
  }
  const visit = (value: unknown, depth: number) => {
    if (depth > 5 || !value || typeof value !== 'object') return;
    const obj = value as Record<string, unknown>;
    for (const key of ['resets_at', 'reset_at', 'resetsAt', 'resetTime']) {
      const at = timestamp(obj[key]);
      if (at) add(at - now);
    }
    for (const key of ['retry_after_seconds', 'reset_after_seconds', 'retry_after', 'retryDelay']) add(duration(obj[key]));
    for (const key of ['error', 'response', 'details']) {
      const nested = obj[key];
      if (Array.isArray(nested)) nested.forEach((entry) => visit(entry, depth + 1));
      else visit(nested, depth + 1);
    }
  };
  let parsed = body;
  if (typeof body === 'string') {
    try { parsed = JSON.parse(body); } catch {}
  }
  visit(parsed, 0);
  const message = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  const prose = message.match(/(?:reset after|try again in|retry (?:after|in))\s+((?:\d+(?:\.\d+)?\s*(?:days?|hours?|minutes?|seconds?|h|min|m|s|d)\s*)+)/i);
  add(prose ? duration(prose[1]) : undefined);
  return delays.length ? Math.max(...delays) : undefined;
}

/** Preserve machine-readable status on errors delivered inside a successful SSE response. */
export function providerStreamError(error: unknown): { message: string; status?: number; retryAfterMs?: number } {
  const obj = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  const message = String(obj.message ?? (typeof error === 'string' ? error : 'Stream error'));
  const code = obj.status ?? obj.code ?? obj.type;
  const number = Number(code);
  const status = Number.isInteger(number) && number >= 400 && number <= 599 ? number :
    /rate_limit|usage_limit|quota|resource_exhausted/i.test(String(code)) ? 429 :
    /overloaded/i.test(String(code)) ? 529 :
    /server_error|api_error|internal|unavailable/i.test(String(code)) ? 500 : undefined;
  return { message, status, retryAfterMs: providerRetryAfterMs(undefined, error) };
}
