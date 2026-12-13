/**
 * The web build's fetch (src/lib/net.ts on a phone). expo/fetch on web is the browser's fetch as it
 * was when expo/fetch loaded, which may be before the desktop app replaced it with one that goes
 * through the host (src/platform/fetchProxy.ts). Looking it up on each call always gets that one.
 * No cookies, as on a phone: nothing here authenticates with them.
 */
export const fetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, { credentials: 'omit', ...init });
