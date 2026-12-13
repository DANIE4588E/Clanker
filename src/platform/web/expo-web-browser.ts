/**
 * expo-web-browser for the desktop app: links open in the default browser. Sign-in flows that need
 * the browser to return to the app (OAuth) aren't supported on desktop yet.
 */
import { openExternal } from '../desktop';

export enum WebBrowserResultType {
  CANCEL = 'cancel',
  DISMISS = 'dismiss',
  OPENED = 'opened',
  LOCKED = 'locked',
}

export async function openBrowserAsync(url: string) {
  await openExternal(url);
  return { type: WebBrowserResultType.OPENED };
}

export async function openAuthSessionAsync(url: string, _redirectUrl?: string): Promise<{ type: 'cancel' | 'dismiss' | 'success'; url?: string }> {
  await openExternal(url);
  throw new Error(
    'Signing in through the browser is not supported in the desktop app yet. Sign in on your phone, or use an API key.'
  );
}

export function maybeCompleteAuthSession() {
  return { type: 'failed' as const, message: 'Not supported on desktop.' };
}

export async function dismissBrowser() {}
export async function warmUpAsync() {}
export async function coolDownAsync() {}
export async function mayInitWithUrlAsync() {}
