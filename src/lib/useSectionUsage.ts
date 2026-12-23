import type { ModelSection } from '@/components/ModelPicker';
import { refreshHostUsage } from '@/lib/devices/hosted';
import { useHostModels } from '@/lib/devices/runs';
import { accountsOf, accountUsageKey, primaryDisplayAccount } from '@/lib/subscriptions/router';
import type { SubscriptionUsage } from '@/lib/subscriptions/usage';
import { useSubscriptionUsage } from '@/store/subscriptionUsage';

export type SectionUsage = { name: string; plan?: string; usage?: SubscriptionUsage; loading: boolean; refresh: () => void };

/**
 * What's left of the subscription a section of the model list is for, signed in here or on the paired
 * device the chat runs on. Null for any other section, and for a device that doesn't tell its usage.
 */
export function useSectionUsage({ subscriptionEndpoint: own, hostSubscription: there }: ModelSection): SectionUsage | null {
  const byAccount = useSubscriptionUsage((s) => (own ? s.byAccount : undefined));
  const ownLoading = useSubscriptionUsage((s) => !!own && accountsOf(own).some((a) => !!s.loading[accountUsageKey(own.id, a.id)]));
  const hostUsage = useHostModels((s) => (there ? s.usage[there.deviceId]?.[there.endpoint.id] : undefined));
  const hostLoading = useHostModels((s) => !!there && !!s.usageLoading[there.deviceId]);
  if (own) {
    const usage = primaryDisplayAccount(own, byAccount ?? {}).usage;
    return {
      name: own.name,
      plan: usage?.plan ?? own.subscriptionPlan,
      usage,
      loading: ownLoading,
      refresh: () => void useSubscriptionUsage.getState().refresh(own, { force: true }),
    };
  }
  if (!there || (!hostUsage && !hostLoading)) return null;
  return {
    name: there.endpoint.name,
    plan: hostUsage?.plan,
    usage: hostUsage,
    loading: hostLoading,
    refresh: () => void refreshHostUsage(there.deviceId, true).catch(() => {}),
  };
}
