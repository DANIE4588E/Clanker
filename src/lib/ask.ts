import { addAskListener } from '../../modules/clanker-selection';

/**
 * "Ask Clanker" on text picked from the chat: the phone's selection toolbar reports it through the
 * native module; the desktop app's (components/desktop/SelectionMenu) through askAbout.
 */

const listeners = new Set<(text: string) => void>();

/** Puts `text` in the chat box on screen as a quote, to ask about it. */
export function askAbout(text: string) {
  for (const listener of listeners) listener(text);
}

/** Calls back with the text the user picks "Ask Clanker" for, from either toolbar; returns the unsubscribe. */
export function onAsk(listener: (text: string) => void) {
  listeners.add(listener);
  const native = addAskListener(listener);
  return () => {
    listeners.delete(listener);
    native();
  };
}
