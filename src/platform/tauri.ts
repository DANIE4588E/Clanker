/**
 * The few things the desktop app's page asks of Tauri itself rather than the device host: the
 * workbench's browsers, which are native webviews laid over the window (desktop/app/src/browser.rs),
 * Windows notifications (desktop/app/src/notify.rs), and installing updates (desktop/app/src/update.rs).
 * Tauri puts its IPC on the page as __TAURI_INTERNALS__; without it (a plain browser pointed at a
 * headless host), the workbench falls back to iframes.
 */
type Internals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };

const internals = () => (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;

/** Whether this page is the desktop app's own window, so Tauri commands work. */
export const hasTauri = () => typeof internals()?.invoke === 'function';

/** Whether real browser views are available (the desktop app's own window). */
export const hasNativeBrowser = hasTauri;

export function invoke<T = void>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const i = internals();
  if (!i) return Promise.reject(new Error('This needs the Clanker desktop app.'));
  return i.invoke(cmd, args) as Promise<T>;
}

export type PageState = { url: string; title: string; loading: boolean };
