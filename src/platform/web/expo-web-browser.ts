/**
 * expo-web-browser for the desktop app: links open in the default browser, and a sign-in waits on the
 * host (desktop/host/src/oauth.rs) for the browser to bring its code back.
 *
 * On a phone the sign-in's tab belongs to the app and lands back in it by itself. On a computer the
 * browser is a separate program, and the only way back is a link the operating system hands to
 * Clanker — which the page can't see. So the host holds the sign-in open, takes the link when it
 * arrives, and hands the whole URL back here for the page to check and redeem as on a phone.
 */
import { cancelBrowserSignIn, startBrowserSignIn } from '../../lib/plugins/browserSignIn';
import { desktopConfig, localJson, openExternal } from '../desktop';

export enum WebBrowserResultType {
  CANCEL = 'cancel',
  DISMISS = 'dismiss',
  OPENED = 'opened',
  LOCKED = 'locked',
}

/** As long as the host itself is willing to hold a sign-in open (PENDING_TTL there). */
const GIVE_UP_MS = 10 * 60_000;

export async function openBrowserAsync(url: string) {
  await openExternal(url);
  return { type: WebBrowserResultType.OPENED };
}

/**
 * Opens the sign-in page in the default browser and waits for the provider's redirect to reach the
 * app. What comes back is the whole redirect, for the caller to check and redeem as on a phone —
 * including a refusal, which the provider also sends as a redirect. `cancel` is for the sign-in
 * never coming back at all: the person stopped it, or it ran out.
 */
export async function openAuthSessionAsync(url: string, redirectUrl?: string): Promise<{ type: 'cancel' | 'dismiss' | 'success'; url?: string }> {
  if (!desktopConfig()) throw new Error('Signing in through the browser needs the Clanker desktop app.');
  // The sign-in's own state, which the provider sends back and the host matches the redirect on.
  const state = new URLSearchParams(url.split('#')[0].split('?')[1] ?? '').get('state') ?? '';
  if (!state) throw new Error("This sign-in didn't send a state, so its result can't be trusted.");

  let givenUp = false;
  const done = startBrowserSignIn(() => {
    givenUp = true;
    // Say so to the host right away: the wait we're holding then answers at once, instead of when it
    // happens to run out.
    void localJson('/local/oauth/cancel', { state }).catch(() => {});
  });
  try {
    // Registered before the page opens, so its redirect has somewhere to come back to.
    await localJson('/local/oauth/begin', { url, redirectUri: redirectUrl ?? '', state });
    // Each wait is held open by the host for a while and answers "waiting" when nothing came; a
    // sign-in that ran out, or that the person gave up on through that cancel, answers "gone".
    const until = Date.now() + GIVE_UP_MS;
    while (!givenUp && Date.now() < until) {
      const r = await localJson<{ status: string; url?: string }>('/local/oauth/wait', { state });
      // Given up on while that request was open: what comes back afterwards isn't wanted.
      if (givenUp) return { type: 'cancel' };
      if (r.status === 'url' && r.url) return { type: 'success', url: r.url };
      if (r.status === 'gone') return { type: 'cancel' };
    }
    return { type: 'cancel' };
  } catch (e) {
    // Cancelling a sign-in that was still opening fails its begin, which means the same thing here.
    if (givenUp) return { type: 'cancel' };
    throw e;
  } finally {
    done();
    // Whatever happened, nothing on the host should keep waiting for this browser tab.
    await localJson('/local/oauth/cancel', { state }).catch(() => {});
  }
}

/** The app opening its own sign-in link is a sign-in page on the phone, not here. */
export function maybeCompleteAuthSession() {
  return { type: 'failed' as const, message: 'Not supported on desktop.' };
}

/** Closing the browser on a phone ends the sign-in; here it's the same as giving up on it. */
export async function dismissBrowser() {
  cancelBrowserSignIn();
}

export async function warmUpAsync() {}
export async function coolDownAsync() {}
export async function mayInitWithUrlAsync() {}
