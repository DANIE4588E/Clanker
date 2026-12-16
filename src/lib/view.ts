import { setViews } from '@/platform/link';
import { useBackends } from '@/store/backends';
import { useSettings, type ModelRef } from '@/store/settings';
import { useUI } from '@/store/ui';

/**
 * What a page has picked that sending a message goes by: the model, the backend for new chats, and
 * what the new chat about to be started will be. The desktop app's page has its own picks, but it
 * also sends for the web version's pages, each with theirs. So code that sends reads them from here:
 * they're the calling page's while its call runs, and this page's otherwise.
 *
 * Only for what runs before the first `await` of a call; afterwards it's this page's again.
 */
export type View = { active: ModelRef | null; backend: string; device: string | null; memoryOff: boolean; projectId: string | null };

let caller: View | null = null;

export function currentView(): View {
  if (caller) return caller;
  const ui = useUI.getState();
  return {
    active: useSettings.getState().active,
    backend: useBackends.getState().selected,
    device: useBackends.getState().device,
    memoryOff: ui.newChatMemoryOff,
    projectId: ui.newChatProjectId,
  };
}

/** Runs `run` with `view` in place of this page's. */
export function underView<T>(view: View | undefined, run: () => T): T {
  const before = caller;
  caller = view ?? null;
  try {
    return run();
  } finally {
    caller = before;
  }
}

setViews({ current: currentView, under: underView });
