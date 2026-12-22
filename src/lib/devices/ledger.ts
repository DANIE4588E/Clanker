import { providerNamer } from '@/lib/activity';
import { usageBuckets } from '@/lib/chatIndex';
import { useBackends } from '@/store/backends';
import { isWorking, unloadedSummary, useChats } from '@/store/chats';
import { selfDeviceId } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { useSettings } from '@/store/settings';
import { useUsageLedger, type LedgerChat } from '@/store/usageLedger';
import { chatHost, staysHere } from './owner';
import { noHold } from './timers';

/** Brings this device's part of the usage ledger up to date with its chats. */
export function publishUsage() {
  const own = `${selfDeviceId()}:`;
  const before = useUsageLedger.getState().chats;
  const next = { ...before };
  let changed = false;
  const providerOf = providerNamer(useSettings.getState().endpoints, useBackends.getState().remotes);
  const listed = new Set<string>();
  for (const c of Object.values(useChats.getState().conversations)) {
    // A look at another computer's chat is that computer's to count.
    if (c.snapshot !== undefined || chatHost(c) || !staysHere(c)) continue;
    const key = own + c.id;
    listed.add(key);
    // Counted once the reply is done.
    if (isWorking(c)) continue;
    const unloaded = unloadedSummary(c);
    const u = unloaded ? (unloaded.u ?? []) : usageBuckets(c.messages);
    if (!u.length) {
      listed.delete(key);
      continue;
    }
    const entry: LedgerChat = { chat: c.id, model: c.model, provider: providerOf(c), u };
    if (before[key] && JSON.stringify(before[key]) === JSON.stringify(entry)) continue;
    next[key] = entry;
    changed = true;
  }
  // Deleted chats no longer count, and one that syncs now counts from itself.
  for (const key of Object.keys(before)) {
    if (!key.startsWith(own) || listed.has(key)) continue;
    delete next[key];
    changed = true;
  }
  if (changed) useUsageLedger.setState({ chats: next });
}

const SETTLE_MS = 2000;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Keeps the ledger current. A chat that stays here moves no revision, so this is what gets a sync going. */
export function keepUsageLedger() {
  const later = () => {
    timer ??= noHold(
      setTimeout(() => {
        timer = undefined;
        publishUsage();
      }, SETTLE_MS)
    );
  };
  publishUsage();
  useChats.subscribe(later);
  useProjects.subscribe(later);
}
