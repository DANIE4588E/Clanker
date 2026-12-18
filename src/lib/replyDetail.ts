import type { ChatDetail } from '@/store/settings';

/** Defaults for the two disclosure levels. Completion folds summaries in every mode. */
export function replyDetail(detail: ChatDetail, streaming: boolean) {
  return {
    workOpen: detail === 'verbose' || (streaming && detail !== 'compact'),
    summaryOpen: (last: boolean) => streaming && (detail === 'verbose' || (detail === 'detailed' && last)),
  };
}

export type DisclosureChoice = { scope: string; open: boolean | null };

/** A tap belongs to one reply phase/detail setting, never to the completed or resumed phase. */
export function disclosureOpen(choice: DisclosureChoice, scope: string, fallback: boolean) {
  return (choice.scope === scope ? choice.open : null) ?? fallback;
}
