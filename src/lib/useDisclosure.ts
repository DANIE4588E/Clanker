import { useState } from 'react';
import { disclosureOpen, type DisclosureChoice } from './replyDetail';

/** Manual choices survive tokens, but reset when the reply finishes, resumes or changes detail. */
export function useDisclosure(defaultOpen: boolean, scope: string) {
  const [choice, setChoice] = useState<DisclosureChoice>({ scope, open: null });
  if (choice.scope !== scope) setChoice({ scope, open: null });
  const open = disclosureOpen(choice, scope, defaultOpen);
  return [open, (next: boolean) => setChoice({ scope, open: next })] as const;
}
