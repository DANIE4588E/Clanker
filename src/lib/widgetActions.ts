/**
 * What the app does with a widget's clanker.send and clanker.copy (see lib/widget and
 * components/Widget): whether to honour one, and the error shown under the card when it can't.
 * Kept apart from the component so the rules can be tested without React Native.
 */

/** Room for a whole exam paper's written answers. */
export const WIDGET_MAX_SEND = 16000;
export const WIDGET_MAX_COPY = 100_000;
/** A double tap sends once. */
export const WIDGET_SEND_GAP_MS = 1500;

/** ok with the text to use; or not, with the error to show (null: drop it quietly). */
export type WidgetVerdict = { ok: true; text: string } | { ok: false; error: string | null };

const count = (n: number) => n.toLocaleString('en-US');

/**
 * A clanker.send. Honoured only for the user's own tap or click on the widget, so a widget can't
 * talk to the model by itself, and never as a slash command.
 */
export function checkWidgetSend(o: {
  text: unknown;
  conversationId: string | null | undefined;
  userActed: boolean;
  now: number;
  lastSentAt: number;
}): WidgetVerdict {
  if (!o.conversationId) return { ok: false, error: 'clanker.send: this widget isn’t in a chat it can send to.' };
  if (!o.userActed) return { ok: false, error: 'clanker.send only works straight after a tap or click on the widget.' };
  const text = typeof o.text === 'string' ? o.text.trim() : '';
  if (!text) return { ok: false, error: 'clanker.send: there was no text to send.' };
  if (text.startsWith('/')) return { ok: false, error: 'clanker.send can’t send slash commands.' };
  if (text.length > WIDGET_MAX_SEND) {
    return { ok: false, error: `clanker.send: the message is too long (${count(text.length)} characters; the limit is ${count(WIDGET_MAX_SEND)}).` };
  }
  if (o.now - o.lastSentAt < WIDGET_SEND_GAP_MS) return { ok: false, error: null };
  return { ok: true, text };
}

/** A clanker.copy, also only for the user's own tap or click. */
export function checkWidgetCopy(o: { text: unknown; userActed: boolean }): WidgetVerdict {
  if (!o.userActed) return { ok: false, error: 'clanker.copy only works straight after a tap or click on the widget.' };
  if (typeof o.text !== 'string' || !o.text) return { ok: false, error: 'clanker.copy: there was no text to copy.' };
  if (o.text.length > WIDGET_MAX_COPY) {
    return { ok: false, error: `clanker.copy: the text is too long (${count(o.text.length)} characters; the limit is ${count(WIDGET_MAX_COPY)}).` };
  }
  return { ok: true, text: o.text };
}

/**
 * Whether the user acted on the widget just now. The desktop's WebView (an iframe) says so with each
 * message, as `userActivated`; the phone's doesn't, and the app's own record of the last touch counts.
 */
export function widgetUserActed(userActivated: unknown, justTouched: () => boolean): boolean {
  if (typeof userActivated === 'boolean') return userActivated || justTouched();
  return justTouched();
}
