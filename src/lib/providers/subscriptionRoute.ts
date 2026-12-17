import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import {
  clearAccountCooldown,
  isAccountCoolingDown,
  markAccountRateLimited,
  markAccountUsed,
  rankSubscriptionAccounts,
} from '../subscriptions';
import { ProviderError } from './http';
import type { Endpoint, SubscriptionAccount } from './types';

function isRetryableAccountError(e: unknown): e is ProviderError {
  if (!(e instanceof ProviderError)) return false;
  // 429 = rate-limit / quota exhausted; 401 = expired/revoked account session.
  return e.status === 429 || e.status === 401;
}

// The account each chat last used. A prompt cache belongs to one account, so a chat that hopped
// between accounts would pay for its whole history again each time.
const chatAccounts = new Map<string, { accountId: string; at: number }>();

// Past this, the chat's cached prompt has most likely expired and any account will do.
const CHAT_ACCOUNT_MS = 30 * 60 * 1000;

/**
 * Executes a subscription request against the chosen account(s):
 * - In `manual` mode, runs only against the selected account.
 * - In `auto` mode, ranks accounts by remaining quota & LRU, and fails over to the next
 *   account on 429 (rate limit) or 401 (expired session) as long as nothing has streamed yet.
 *   Requests with the same `cacheKey` (one chat's) stay on one account while it isn't rate-limited.
 */
export async function withSubscriptionAccount<T>(
  endpoint: Endpoint,
  opts: {
    model?: string;
    signal?: AbortSignal;
    cacheKey?: string;
    hasStarted?: () => boolean;
  },
  run: (account: SubscriptionAccount) => Promise<T>
): Promise<T> {
  const usageStore = useSubscriptionUsage.getState();
  const candidates = rankSubscriptionAccounts(endpoint, {
    byAccount: usageStore.byAccount,
    model: opts.model,
  });
  if (!candidates.length) {
    throw new ProviderError('No signed-in account for this subscription. Sign in from Settings → Providers.', 401);
  }

  const chatKey = opts.cacheKey && `${endpoint.id}:${opts.cacheKey}`;
  const previous = chatKey ? chatAccounts.get(chatKey) : undefined;
  if (previous && Date.now() - previous.at < CHAT_ACCOUNT_MS && !isAccountCoolingDown(endpoint.id, previous.accountId)) {
    const i = candidates.findIndex((a) => a.id === previous.accountId);
    if (i > 0) candidates.unshift(...candidates.splice(i, 1));
  }

  let lastError: unknown;
  for (let i = 0; i < candidates.length; i++) {
    const account = candidates[i];
    if (opts.signal?.aborted) throw new Error('Aborted');
    markAccountUsed(endpoint.id, account.id);
    useSubscriptionUsage.getState().setLastUsedAccount(endpoint.id, account.id);
    try {
      const result = await run(account);
      clearAccountCooldown(endpoint.id, account.id);
      if (chatKey) chatAccounts.set(chatKey, { accountId: account.id, at: Date.now() });
      return result;
    } catch (e) {
      lastError = e;
      const canFailover =
        endpoint.accountMode !== 'manual' &&
        i < candidates.length - 1 &&
        !opts.signal?.aborted &&
        !(opts.hasStarted?.() ?? false) &&
        isRetryableAccountError(e);
      if (e instanceof ProviderError && e.status === 429) {
        markAccountRateLimited(endpoint.id, account.id, e.retryAfterMs);
      }
      if (!canFailover) throw e;
    }
  }
  throw lastError;
}
