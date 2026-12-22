import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { UsageBucket } from '@/lib/chatIndex';
import { mirror } from '@/lib/mirror';
import { jsonFileStorage } from '@/lib/storage';

/** The token counts of a chat that stays on one device: numbers and names, nothing that was said. */
export type LedgerChat = { chat: string; model: string; provider: string; u: UsageBucket[] };

/**
 * What the chats that don't sync (folder projects', temporary ones, ones kept off sync) used, so
 * Usage adds up the same on every paired device. By "<device id>:<chat id>": each device writes only
 * its own (see lib/devices/ledger), and they all sync.
 */
export const useUsageLedger = create<{ chats: Record<string, LedgerChat> }>()(
  persist(() => ({ chats: {} as Record<string, LedgerChat> }), { name: 'usage-ledger', storage: jsonFileStorage })
);

mirror('usage-ledger', useUsageLedger);
