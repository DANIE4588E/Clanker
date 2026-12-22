import { useSyncExternalStore } from 'react';

/**
 * A plugin sign-in that is waiting on the system browser. On a phone the tab it opens is in front of
 * the person and they close it when they're done; on a computer the browser is somewhere else and the
 * app just sits there spinning, so a screen can offer to stop it. The desktop web shim
 * (`src/platform/web/expo-web-browser.ts`) starts this around a sign-in and stops it when that ends;
 * on a phone it never starts, so a screen shows its usual spinner.
 *
 * This is a page's own business — the sign-in is waiting in the page that started it — so it isn't
 * part of the plugins store, which the devices keep in step.
 */

let waiting = false;
let abort: (() => void) | null = null;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

/**
 * A sign-in is now waiting on the browser; `stop` gives it up (what {@link cancelBrowserSignIn}
 * calls). Use the function you get back to say it's over: it clears only this wait, so a sign-in
 * that ends late can't clear the one that took its place.
 */
export function startBrowserSignIn(stop: () => void): () => void {
  const mine = stop;
  waiting = true;
  abort = mine;
  emit();
  return () => {
    if (abort !== mine) return;
    waiting = false;
    abort = null;
    emit();
  };
}

/** Gives up on the sign-in this page is waiting on. Does nothing if there isn't one. */
export function cancelBrowserSignIn() {
  abort?.();
}

/** Whether a sign-in is waiting on the browser right now. */
export function useBrowserSignIn(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting,
    () => waiting,
  );
}
