import { setViews } from '@/platform/link';
import { useBackends } from '@/store/backends';
import { useSettings, type ModelRef } from '@/store/settings';
import { useUI } from '@/store/ui';

/**
 * What a page has picked that sending a message goes by: the model, the Orchestrator it may run on
 * instead of the model alone, the backend for new chats, and what the new chat about to be started
 * will be. The desktop app's page has its own picks, but it also sends for the web version's pages,
 * each with theirs. So code that sends reads them from here: they're the calling page's while its
 * call runs, and this page's otherwise.
 *
 * `activeOrchestratorId` is the id of the Orchestrator picked on the page (store/settings
 * `orchestrators`), undefined for a chat that runs on `active` alone. It always belongs to `active`:
 * picking a pair makes `active` its planner, and picking a model clears it. A page of the web
 * version sends its own pick along with each call, so an orchestrated chat it starts runs on the
 * pair it picked, not the one picked in the desktop window. A chat already started carries its own
 * (`Conversation.orchestratorId`): code that sends on a chat that may not be on screen puts that in
 * the view it passes to `underView`, so a background chat's next turn keeps its own Orchestrator
 * rather than whatever another chat has picked (see carryOn in lib/chat).
 *
 * Only for what runs before the first `await` of a call; afterwards it's this page's again.
 */
export type View = {
  active: ModelRef | null;
  /** The Orchestrator picked on the page, or undefined to run on `active` alone. */
  activeOrchestratorId: string | undefined;
  backend: string;
  device: string | null;
  memoryOff: boolean;
  projectId: string | null;
};

let caller: View | null = null;

export function currentView(): View {
  if (caller) return caller;
  const ui = useUI.getState();
  const settings = useSettings.getState();
  return {
    active: settings.active,
    activeOrchestratorId: settings.activeOrchestratorId,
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
