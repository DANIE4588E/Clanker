import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import { untilAborted } from '../abort';
import {
  accountCooldownUntil,
  accountUsageKey,
  clearAccountCooldown,
  isAccountCoolingDown,
  markAccountRateLimited,
  markAccountUsed,
  quotaResetAt,
  rankSubscriptionAccounts,
} from '../subscriptions';
import { ProviderError } from './http';
import { waitForRetry } from './retry';
import type { Endpoint, SubscriptionAccount } from './types';

// The account each chat last used. A prompt cache belongs to one account, so a chat that hopped
// between accounts would pay for its whole history again each time.
const chatAccounts = new Map<string, { accountId: string; at: number }>();
const CHAT_ACCOUNT_MS = 30 * 60 * 1000;

/**
 * Tries available accounts, keeping a chat on its cached account while it is available. A 401
 * can switch accounts, but is never retried on a timer. A 429 cools the account until its quota
 * reset; when all accounts are cooling, streaming requests wait for the earliest usable one.
 * Catalog lookups have no cancellation signal and must not leave Settings hanging for days.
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
  const chatKey = opts.cacheKey && `${endpoint.id}:${opts.cacheKey}`;
  const rejected = new Set<string>();
  let lastError: unknown;
  // Only cancellable requests can wait for a potentially multi-day quota reset.
  const waitForQuota = !!opts.signal;
  for (;;) {
    if (opts.signal?.aborted) throw new Error('Aborted');
    const candidates = rankSubscriptionAccounts(endpoint, {
      byAccount: useSubscriptionUsage.getState().byAccount,
      model: opts.model,
      exclude: rejected,
    });
    if (!candidates.length) {
      throw lastError ?? new ProviderError('No signed-in account for this subscription. Sign in from Settings → Providers.', 401);
    }
    const previous = chatKey ? chatAccounts.get(chatKey) : undefined;
    if (previous && Date.now() - previous.at < CHAT_ACCOUNT_MS && !isAccountCoolingDown(endpoint.id, previous.accountId)) {
      const i = candidates.findIndex((account) => account.id === previous.accountId);
      if (i > 0) candidates.unshift(...candidates.splice(i, 1));
    }

    let earliest = Infinity;
    for (const account of candidates) {
      if (opts.signal?.aborted) throw new Error('Aborted');
      if (waitForQuota) {
        const readyAt = Math.max(
          accountCooldownUntil(endpoint.id, account.id),
          quotaResetAt(useSubscriptionUsage.getState().byAccount[accountUsageKey(endpoint.id, account.id)], opts.model) ?? 0
        );
        if (readyAt > Date.now()) {
          earliest = Math.min(earliest, readyAt);
          continue;
        }
      }
      markAccountUsed(endpoint.id, account.id);
      useSubscriptionUsage.getState().setLastUsedAccount(endpoint.id, account.id);
      try {
        const result = await run(account);
        clearAccountCooldown(endpoint.id, account.id);
        if (chatKey) chatAccounts.set(chatKey, { accountId: account.id, at: Date.now() });
        return result;
      } catch (error) {
        lastError = error;
        if (opts.signal?.aborted || opts.hasStarted?.() || !(error instanceof ProviderError)) throw error;
        if (error.status === 401) {
          if (endpoint.accountMode === 'manual') throw error;
          rejected.add(account.id);
          continue;
        }
        if (error.status !== 429) throw error;

        let usage = useSubscriptionUsage.getState().byAccount[accountUsageKey(endpoint.id, account.id)];
        // Failed HTTP responses don't pass through adapters' successful-response usage parsers.
        // When no reset hint arrived, ask the quota endpoint rather than guessing a short retry.
        if (waitForQuota && !error.retryAfterMs) {
          const refresh = useSubscriptionUsage.getState().refreshAccount(endpoint, account, { force: true }).catch(() => null);
          usage = (await untilAborted(refresh, opts.signal!)) ?? usage;
        }
        const now = Date.now();
        const reset = quotaResetAt(usage, opts.model, now);
        const delay = Math.max(error.retryAfterMs ?? 0, reset ? reset - now : 0);
        // No reset information available: use the router's conservative five-minute cooldown.
        markAccountRateLimited(endpoint.id, account.id, delay);
        earliest = Math.min(earliest, accountCooldownUntil(endpoint.id, account.id));
      }
    }
    if (!waitForQuota || !Number.isFinite(earliest)) throw lastError;
    await waitForRetry(earliest, opts.signal);
    // Re-rank after waking; other chats may have extended an account's cooldown meanwhile.
  }
}
