import { parseListing, type ComputerAction, type ComputerObservation, type ListedElement } from './types';

/**
 * Safety policy for computer use. Pure: gate decisions are a function of the action, the latest
 * observation and the mode, so they are testable and apply the same to the tool loop and live mode.
 *
 * Modes:
 * - off: nothing runs.
 * - observe: only annotate and wait (highlighting and guidance); no clicks, keys or typing.
 * - ask: navigation and typing run; clicks on consequential targets ask the user first (once, or
 *   for the whole session). Hard blocks always apply.
 * - auto: like ask without the consequential question; hard blocks still apply (card numbers,
 *   security prompts and the lock screen, Clanker's own window).
 */

export type GateResult =
  | { verdict: 'allow' }
  | { verdict: 'confirm'; reason: string; key: string }
  | { verdict: 'block'; reason: string };

export type PolicyMode = 'off' | 'observe' | 'ask' | 'auto';

export type PolicyContext = {
  mode: PolicyMode;
  /** Confirmation keys the user already allowed for this session. */
  allowedKeys?: Set<string>;
};

const RISKY =
  /\b(send|post|publish|share|submit|pay|buy|purchase|order|checkout|transfer|delete|remove|trash|uninstall|format|reset|erase|shut\s?down|restart|log\s?out|sign\s?out|change\s+password|allow|grant|install|upload|confirm|accept|agree|approve)\b/i;

const CARD = /\b(?:\d[ -]?){13,19}\b/;

const allow = (): GateResult => ({ verdict: 'allow' });
const block = (reason: string): GateResult => ({ verdict: 'block', reason });

function listed(index: number | undefined, obs: ComputerObservation | null): ListedElement | null {
  if (index == null || !obs) return null;
  return parseListing(obs.listing).find((e) => e.index === index) ?? null;
}

/** The name a click targets, from its element or typed hint, for the consequential check. */
export function clickTargetName(action: Extract<ComputerAction, { kind: 'click' }>, obs: ComputerObservation | null): string {
  const el = listed(action.element, obs);
  return el ? `${el.role} ${el.name}`.trim() : '';
}

export function isConsequential(name: string) {
  return RISKY.test(name);
}

export function evaluate(action: ComputerAction, obs: ComputerObservation | null, policy: PolicyContext): GateResult {
  const { mode, allowedKeys } = policy;
  if (mode === 'off') return block('Computer use is switched off.');
  if (mode === 'observe' && action.kind !== 'annotate' && action.kind !== 'wait') {
    return block('Observe only mode: this session only highlights and annotates; it does not click or type.');
  }
  if (obs?.locked || obs?.secureDesktop) {
    return block('The screen is locked or a security prompt is showing. Stop and ask the user to handle it.');
  }
  if (obs?.stopRequested) return block('Stopped by the user.');
  if (obs?.takeover) return block('The user took over the mouse or keyboard. Wait for them to resume.');

  // These are Windows' names for its security prompt and lock screen; on macOS the host reports a
  // lock through the secureDesktop flag checked above.
  const process = (obs?.app.process ?? '').toLowerCase();
  const title = obs?.app.title ?? '';
  if (process === 'consent.exe' || /user account control/i.test(title)) {
    return block('A security prompt is on screen. Ask the user to handle it.');
  }
  if (/^(logonui|lockapp)\.exe$/.test(process)) return block('The lock screen is showing.');

  if (action.kind === 'annotate' || action.kind === 'wait' || action.kind === 'focus') return allow();
  if (action.kind === 'open_app') {
    if (/clanker/i.test(action.app)) return block("Clanker is already open; don't launch it again.");
    return allow();
  }

  const ownWindow = process.includes('clanker');
  if (ownWindow) {
    return block(
      action.kind === 'click'
        ? "That would click inside Clanker's own window. Use your chat tools instead, or ask the user."
        : "That would type into Clanker's own window. Use your chat tools instead, or ask the user."
    );
  }

  if (action.kind === 'type') {
    // Passwords and codes are typed like any other text (the caller checks the user gave them);
    // payment details never are.
    if (CARD.test(action.text)) {
      return block('That looks like a payment card number. Never type payment details; ask the user to.');
    }
  }

  // One printable character through computer_key lands in the focused field like typing would, so a
  // password field takes it through computer_type only, which checks the text and doesn't show it back.
  if (action.kind === 'key' && obs?.focused?.isPassword) {
    const parts = action.combo.split('+').map((p) => p.trim()).filter(Boolean);
    const last = parts.pop() ?? '';
    const held = parts.some((p) => ['ctrl', 'control', 'alt', 'meta', 'cmd', 'win'].includes(p.toLowerCase()));
    if (!held && last.length === 1) return block('The focused field is a password field. Put the text in with computer_type, which checks it and doesn\'t show it back.');
  }

  if (action.kind === 'click') {
    const target = clickTargetName(action, obs);
    if (mode === 'ask' && target && isConsequential(target)) {
      const key = `click:${title}:${target}`;
      if (!allowedKeys?.has(key)) {
        return { verdict: 'confirm', reason: `Clicking "${target}" looks consequential.`, key };
      }
    }
  }

  return allow();
}

/** Whether an action could have side effects outside the computer (never, for this policy). */
export function changesThingsOnComputer(action: ComputerAction) {
  return action.kind !== 'annotate' && action.kind !== 'wait';
}

/** Apply before local or device dispatch, including calls resolved through tool_call. */
export function computerToolRefusal(
  name: string,
  chatId: string,
  computerTask: boolean,
  session: { conversationId: string | null; phase: string }
): string | null {
  const active = session.phase !== 'idle' && session.phase !== 'stopped';
  const owner = session.conversationId === chatId;
  if (active && !owner && name.startsWith('computer_')) {
    return 'Another session controls the computer. Wait for it to end.';
  }
  if (computerTask || (active && owner)) {
    if (name === 'run_shell' || name === 'spawn_agent' || name === 'message_agent') {
      return 'Computer tasks use computer_* tools only for desktop control. If paused, end the turn and wait for Resume in Clanker. Never bypass a pause or stop.';
    }
  }
  return null;
}
