/** Computer use: the shapes shared by the host, the policy, the tools and the overlay. */

export type ComputerAction =
  | { kind: 'click'; element?: number; x?: number; y?: number; button?: 'left' | 'right' | 'middle'; count?: number }
  /** `secret`: the text is a password or code, so the host keeps it out of captions. */
  | { kind: 'type'; text: string; secret?: boolean }
  | { kind: 'key'; combo: string }
  | { kind: 'scroll'; x?: number; y?: number; dy?: number; dx?: number }
  | { kind: 'drag'; x1: number; y1: number; x2: number; y2: number; ms?: number }
  | { kind: 'focus'; windowId?: number; title?: string; pid?: number }
  | { kind: 'open_app'; app: string }
  | { kind: 'wait'; ms: number }
  | { kind: 'annotate'; marks: ComputerMark[] };

export type ComputerMark = {
  shape?: 'circle' | 'box' | 'arrow' | 'label';
  element?: number;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x2?: number;
  y2?: number;
  text?: string;
  durationMs?: number;
};

export type MonitorInfo = {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  monitors: number;
  virtX: number;
  virtY: number;
  virtWidth: number;
  virtHeight: number;
};

export type ComputerScreenshot = {
  /** Base64 JPEG. */
  jpeg: string;
  width: number;
  height: number;
  originX: number;
  originY: number;
  screenWidth: number;
  screenHeight: number;
  scale: number;
};

export type ComputerObservation = {
  seq: number;
  app: { title: string; process: string; pid: number; windowId: number };
  screen: MonitorInfo;
  listing: string;
  elements: number;
  truncated: boolean;
  focused: { role: string; name: string; isPassword: boolean } | null;
  cursor: { x: number; y: number };
  locked: boolean;
  secureDesktop: boolean;
  stopRequested: boolean;
  takeover: boolean;
  screenshot: ComputerScreenshot | null;
  /** A glance between the steps of a batch: the window and focus are current, the listing is empty. */
  light?: boolean;
};

export type ComputerActResult = { status: string; observation: ComputerObservation };

export type ComputerEvent = { seq: number; kind: string; data?: ({ text?: string } & Partial<OrbCommand>) | null };

/** What the orb shows the session doing (see components/ComputerOrb). */
export type OrbActivity = 'starting' | 'listening' | 'hearing' | 'thinking' | 'speaking' | 'acting' | 'working' | 'waiting' | 'paused' | 'muted';

/** A question for the user (allow this action?) that the orb can answer as well as the app. */
export type OrbAsk = { id: string; title: string; message: string; choices: { label: string; value: string }[] };

/** What the page driving the session publishes for the orb (through the host). */
export type OrbUi = {
  driver: 'shell' | 'live' | 'voice';
  activity: OrbActivity;
  /** Short status line, such as "Listening" or "Needs your OK". */
  title: string;
  /** What the model last said, and what the user said (live and voice). */
  said: string;
  heard: string;
  muted: boolean;
  ask: OrbAsk | null;
};

/** The orb's poll: the host's session flags and the published `ui`. */
export type OrbState = { armed: boolean; busy: boolean; caption: string; takeover: boolean; stopRequested: boolean; ui: OrbUi | null };

/** From the orb to the driving page, through the host's event log. */
export type OrbCommand = { cmd: 'mute'; value: boolean } | { cmd: 'answer'; id: string; value: string };

/** Resolved annotation the host holds for the overlay (screen pixels). */
export type ResolvedMark = { id: number; shape: string; x: number; y: number; w: number; h: number; text?: string };

export type ComputerState = {
  armed: boolean;
  busy: boolean;
  caption: string;
  cursorTarget: { x: number; y: number } | null;
  annotations: ResolvedMark[];
  takeover: boolean;
  stopRequested: boolean;
  monitor: MonitorInfo | null;
  lastObservationSeq: number;
  frameSeq: number;
  frame: {
    seq: number;
    jpeg: string;
    width: number;
    height: number;
    originX: number;
    originY: number;
    screenWidth: number;
    screenHeight: number;
  } | null;
  annotationSeq: number;
};

export type ListedElement = { index: number; role: string; name: string; flags: string[]; x: number; y: number };

const LISTING_LINE = /^\[(\d+)\] (\S+)(?: "((?:[^"\\]|\\.)*)")? @\((-?\d+),(-?\d+)\)(.*)$/;

/** Parses the numbered lines of a `computer_observe` listing back into elements. */
export function parseListing(listing: string): ListedElement[] {
  const out: ListedElement[] = [];
  for (const line of listing.split('\n')) {
    const m = LISTING_LINE.exec(line.trim());
    if (!m) continue;
    let name = m[3] ?? '';
    if (m[3] !== undefined) {
      try {
        name = JSON.parse(`"${m[3]}"`) as string;
      } catch {
        // Keep the escaped text as written.
      }
    }
    out.push({
      index: Number(m[1]),
      role: m[2],
      name,
      flags: (m[6] ?? '').trim().split(/\s+/).filter(Boolean),
      x: Number(m[4]),
      y: Number(m[5]),
    });
  }
  return out;
}

/** The element a number refers to in the latest listing, if present. */
export function elementOf(index: number | undefined, obs: ComputerObservation | null): ListedElement | null {
  if (index == null || !obs) return null;
  return parseListing(obs.listing).find((e) => e.index === index) ?? null;
}

/** A short human description of an action, for captions and confirmation prompts. */
export function describeAction(action: ComputerAction, obs?: ComputerObservation | null): string {
  switch (action.kind) {
    case 'click': {
      const el = elementOf(action.element, obs ?? null);
      if (el) return `Click ${el.role}${el.name ? ` "${el.name}"` : ''}`;
      if (action.element != null) return `Click element ${action.element}`;
      return `Click (${action.x}, ${action.y})`;
    }
    case 'type': {
      if (action.secret || obs?.focused?.isPassword) return 'Type the password or code';
      const text = action.text.replace(/\s+/g, ' ').slice(0, 60);
      return `Type ${JSON.stringify(text)}${action.text.length > 60 ? '…' : ''}`;
    }
    case 'key':
      return `Press ${action.combo}`;
    case 'scroll':
      return `Scroll ${(action.dy ?? 0) > 0 ? 'up' : (action.dy ?? 0) < 0 ? 'down' : 'sideways'}`;
    case 'drag':
      return `Drag (${action.x1}, ${action.y1}) to (${action.x2}, ${action.y2})`;
    case 'focus':
      return `Switch to ${action.title ?? `window ${action.windowId ?? action.pid ?? ''}`}`;
    case 'open_app':
      return `Open ${action.app}`;
    case 'wait':
      return `Wait ${action.ms} ms`;
    case 'annotate':
      return `Mark ${action.marks.length} spot${action.marks.length === 1 ? '' : 's'}`;
  }
}
