import type { ComputerAction, ComputerMark, ComputerObservation } from '@/lib/computer/types';
import { desktopConfig } from '@/platform/desktop';
import { useComputerSession } from '@/store/computer';
import type { LiveToolDef } from './types';

/**
 * The tools a live model can call. They are compact versions of the computer_* tools: the live
 * driver maps each call to a ComputerAction and runs it through the same session store, so the
 * safety policy, confirmations and Stop button apply to live mode exactly as to the tool loop.
 */

/** Example apps for the window tool's "open" action, in the names the computer's system uses. */
function openAppExamples() {
  const os = desktopConfig()?.os;
  if (os === 'macos') return '"TextEdit" or "Safari"';
  if (os === 'windows') return '"notepad" or "calc"';
  return '"notepad" on Windows or "TextEdit" on macOS';
}

/** Example shortcuts for the key tool, with the modifier and key names the computer's system uses. */
function keyExamples() {
  const os = desktopConfig()?.os;
  if (os === 'macos') return '"enter", "tab", "esc", "cmd+s", "cmd+c", "f5"';
  if (os === 'windows') return '"enter", "tab", "esc", "ctrl+s", "f5", "alt+tab"';
  return '"enter", "tab", "esc", "ctrl+s" (or "cmd+s" on macOS), "f5"';
}

export const LIVE_TOOLS: LiveToolDef[] = [
  {
    name: 'observe',
    description: 'Look at the screen now and get the app in front and its numbered elements ([12] Button "Save" @(340,220)). Every action also returns a fresh listing. Set screenshot true to also see the screen as an image.',
    parameters: {
      type: 'object',
      properties: {
        screenshot: { type: 'boolean', description: 'Also return a screenshot image of the screen.' },
        wait_seconds: { type: 'number', description: 'Wait this long first (max 30).' },
      },
    },
  },
  {
    name: 'click',
    description: 'Click an element by its number from the latest listing (preferred), or a point in screen pixels. count 2 double-clicks.',
    parameters: {
      type: 'object',
      properties: {
        element: { type: 'integer', description: 'Element number from the latest listing.' },
        x: { type: 'number', description: 'Screen x in pixels.' },
        y: { type: 'number', description: 'Screen y in pixels.' },
        button: { type: 'string', description: 'left, right or middle. Default left.' },
        count: { type: 'integer', description: '1 or 2.' },
      },
    },
  },
  {
    name: 'type',
    description: 'Type text into whatever has keyboard focus (click a field first). A password or one-time code needs text the user wrote in this chat — one spoken to you does not count — and payment details are never typed.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Text to type.' } },
      required: ['text'],
    },
  },
  {
    name: 'key',
    get description() {
      return `Press a key or shortcut: ${keyExamples()} and so on.`;
    },
    parameters: {
      type: 'object',
      properties: { combo: { type: 'string', description: 'Key or combo joined with +.' } },
      required: ['combo'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll up, down, left or right by a few notches, optionally at a screen point.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', description: 'up, down, left or right.' },
        amount: { type: 'integer', description: 'Notches. Default 3.' },
        x: { type: 'number' },
        y: { type: 'number' },
      },
      required: ['direction'],
    },
  },
  {
    name: 'drag',
    description: 'Drag with the left mouse button from (x1, y1) to (x2, y2) in screen pixels.',
    parameters: {
      type: 'object',
      properties: { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' }, ms: { type: 'integer' } },
      required: ['x1', 'y1', 'x2', 'y2'],
    },
  },
  {
    name: 'window',
    get description() {
      return `Windows on the computer: action "list" lists open windows; "focus" switches to one by title or window_id; "open" brings an existing app forward or launches an app such as ${openAppExamples()}.`;
    },
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'list, focus or open.' },
        title: { type: 'string', description: 'Part of the window title, for focus.' },
        window_id: { type: 'integer', description: 'Window id, for focus.' },
        app: { type: 'string', description: 'App to launch, for open.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'annotate',
    description: 'Mark one spot on screen for the user: circle an element number (or a point x, y) with an optional short label. Marks fade after a few seconds.',
    parameters: {
      type: 'object',
      properties: {
        element: { type: 'integer', description: 'Element number to circle.' },
        x: { type: 'number' },
        y: { type: 'number' },
        text: { type: 'string', description: 'Short label.' },
      },
    },
  },
  {
    name: 'wait',
    description: 'Wait a few seconds for something to load, then get a fresh listing. Max 30 seconds.',
    parameters: {
      type: 'object',
      properties: { seconds: { type: 'number' } },
      required: ['seconds'],
    },
  },
  {
    name: 'stop',
    description: 'End the live computer session when the task is finished or the user asks to stop.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'One line on why it ended.' } },
    },
  },
];

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : undefined;
};

export type LiveToolResult = { output: string; imageJpeg?: string; stop?: boolean };

/** How the model is told to read a listing's coordinates (shared with the live instructions). */
export function screenshotNote(obs: ComputerObservation) {
  const shot = obs.screenshot;
  if (!shot) return '';
  return `Screenshot ${shot.width}×${shot.height}. Listing coordinates are already screen pixels. For a point in the screenshot: screen_x = ${shot.originX} + image_x × ${(shot.screenWidth / shot.width).toFixed(3)}, screen_y = ${shot.originY} + image_y × ${(shot.screenHeight / shot.height).toFixed(3)}.`;
}

export async function runLiveTool(name: string, args: Record<string, unknown>, conversationId: string | null): Promise<LiveToolResult> {
  const store = useComputerSession.getState();
  const run = async (action: ComputerAction, screenshot = false) => {
    const res = await store.run(action, { screenshot, conversationId, driver: 'live' });
    const shot = res.observation.screenshot;
    const output = [res.status, res.observation.listing, screenshotNote(res.observation)].filter(Boolean).join('\n\n');
    return { output, ...(screenshot && shot ? { imageJpeg: shot.jpeg } : {}) };
  };

  switch (name) {
    case 'observe': {
      const wait = Math.min(30, Math.max(0, num(args.wait_seconds) ?? 0));
      if (wait) return run({ kind: 'wait', ms: Math.round(wait * 1000) }, args.screenshot === true);
      const obs = await store.observe(args.screenshot === true, { conversationId, driver: 'live' });
      return { output: obs.listing, ...(obs.screenshot ? { imageJpeg: obs.screenshot.jpeg } : {}) };
    }
    case 'click': {
      const element = num(args.element);
      const x = num(args.x);
      const y = num(args.y);
      if (element == null && (x == null || y == null)) throw new Error('Pass element, or both x and y.');
      const button = args.button === 'right' || args.button === 'middle' ? args.button : 'left';
      const count = Math.min(3, Math.max(1, Math.round(num(args.count) ?? 1)));
      return run({ kind: 'click', ...(element != null ? { element: Math.round(element) } : { x: Math.round(x!), y: Math.round(y!) }), button, count });
    }
    case 'type': {
      const text = String(args.text ?? '');
      if (!text) throw new Error('Nothing to type.');
      return run({ kind: 'type', text });
    }
    case 'key': {
      const combo = String(args.combo ?? '').trim();
      if (!combo) throw new Error('Missing combo.');
      return run({ kind: 'key', combo });
    }
    case 'scroll': {
      const dir = String(args.direction ?? '').toLowerCase();
      if (!['up', 'down', 'left', 'right'].includes(dir)) throw new Error('direction must be up, down, left or right.');
      const amount = Math.min(30, Math.max(1, Math.round(num(args.amount) ?? 3)));
      const x = num(args.x);
      const y = num(args.y);
      return run({
        kind: 'scroll',
        dy: dir === 'up' ? amount : dir === 'down' ? -amount : 0,
        dx: dir === 'right' ? amount : dir === 'left' ? -amount : 0,
        ...(x != null && y != null ? { x: Math.round(x), y: Math.round(y) } : {}),
      });
    }
    case 'drag': {
      const [x1, y1, x2, y2] = [args.x1, args.y1, args.x2, args.y2].map(num);
      if (x1 == null || y1 == null || x2 == null || y2 == null) throw new Error('Pass x1, y1, x2 and y2.');
      return run({ kind: 'drag', x1: Math.round(x1), y1: Math.round(y1), x2: Math.round(x2), y2: Math.round(y2), ms: Math.min(10_000, Math.max(50, num(args.ms) ?? 350)) });
    }
    case 'window': {
      const action = String(args.action ?? '').toLowerCase();
      if (action === 'list') {
        const { hostComputerWindows } = await import('@/lib/computer/host');
        const { windows } = await hostComputerWindows();
        return { output: windows.map((w) => `${w.windowId} · ${w.title} (${w.process || 'unknown'}, pid ${w.pid})`).join('\n') || 'No visible windows.' };
      }
      if (action === 'focus') {
        const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
        const windowId = num(args.window_id);
        if (!title && windowId == null) throw new Error('Pass title or window_id.');
        return run({ kind: 'focus', ...(title ? { title } : {}), ...(windowId != null ? { windowId: Math.round(windowId) } : {}) });
      }
      if (action === 'open') {
        const app = String(args.app ?? '').trim();
        if (!app) throw new Error('Pass app.');
        return run({ kind: 'open_app', app });
      }
      throw new Error('action must be list, focus or open.');
    }
    case 'annotate': {
      const mark: ComputerMark = { shape: 'circle', text: typeof args.text === 'string' ? args.text : undefined, durationMs: 5000 };
      const element = num(args.element);
      const x = num(args.x);
      const y = num(args.y);
      if (element != null) mark.element = Math.round(element);
      else if (x != null && y != null) {
        mark.x = Math.round(x);
        mark.y = Math.round(y);
      } else throw new Error('Pass element, or x and y.');
      return run({ kind: 'annotate', marks: [mark] });
    }
    case 'wait': {
      const seconds = Math.min(30, Math.max(0.2, num(args.seconds) ?? 1));
      return run({ kind: 'wait', ms: Math.round(seconds * 1000) });
    }
    case 'stop':
      return { output: 'Stopping the live session.', stop: true };
    default:
      throw new Error(`Unknown tool "${name}".`);
  }
}
