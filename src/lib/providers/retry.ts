import { ProviderError } from './http';

export const API_RETRY_DELAYS_MS = [5_000, 10_000, 20_000] as const;

function aborted(): Error {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

/** Abortable, deadline-based wait; long quota resets must not overflow native timers. */
export function waitForRetry(until: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(aborted());
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(aborted());
    };
    const tick = () => {
      const remaining = until - Date.now();
      if (remaining <= 0) {
        cleanup();
        resolve();
      } else {
        // Recheck on wake (including after a device sleeps), at most once a minute.
        timer = setTimeout(tick, Math.min(remaining, 60_000));
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    tick();
  });
}

export function isTransientProviderError(error: unknown): boolean {
  if (error instanceof ProviderError) {
    const status = error.status;
    return status === 0 || status === 408 || status === 409 || status === 425 || status === 429 || (status != null && status >= 500 && status <= 599);
  }
  // Transport failures vary between expo/fetch and the desktop bridge. Don't retry arbitrary
  // programming/validation errors, or a user/provider cancellation disguised as a network error.
  return error instanceof Error && error.name !== 'AbortError' &&
    /failed to fetch|fetch failed|network (?:request failed|error)|load failed|connection (?:reset|refused|closed)|socket hang up|timed?\s*out|ECONNRESET|ECONNREFUSED|ENETUNREACH|ETIMEDOUT/i.test(error.message);
}

/** Three retries, never replaying a response whose text, reasoning or tools reached the caller. */
export async function withProviderRetries<T>(
  run: () => Promise<T>,
  opts: { signal?: AbortSignal; hasStarted?: () => boolean; subscription?: boolean } = {}
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (opts.signal?.aborted) throw aborted();
    try {
      return await run();
    } catch (error) {
      if (opts.signal?.aborted || opts.hasStarted?.() || attempt >= API_RETRY_DELAYS_MS.length ||
          !isTransientProviderError(error) ||
          // Subscription quotas are handled by the account router, not short API backoff.
          (opts.subscription && error instanceof ProviderError && error.status === 429)) throw error;
      await waitForRetry(Date.now() + API_RETRY_DELAYS_MS[attempt], opts.signal);
    }
  }
}
