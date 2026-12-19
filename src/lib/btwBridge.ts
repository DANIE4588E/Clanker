/**
 * The small bridge between /btw (handled in lib/chat) and the side chat that answers it
 * (lib/sideChat and the workbench's Side chat). Keeping it in its own module lets chat and
 * sideChat stay free of each other's imports; sideChat registers the hooks when it loads.
 */

type BtwHooks = {
  /** Asks `question` about `chatId` in its side thread; an empty question only opens the panel. */
  ask: (chatId: string, question: string) => void;
  /** Brings the side panel on screen. */
  open: () => void;
};

let hooks: BtwHooks | null = null;

export function setBtwHooks(next: BtwHooks) {
  hooks = next;
}

/** Handles a /btw message: opens the side panel and asks the question there, beside the chat. */
export function openBtw(chatId: string, question: string) {
  if (!hooks) throw new Error('Side questions are not ready yet. Try again in a moment.');
  hooks.open();
  if (question) hooks.ask(chatId, question);
}
