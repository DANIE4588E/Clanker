import { changedListing, runBatch } from '@/lib/computer/batch';
import { hostComputerWindows } from '@/lib/computer/host';
import type { ComputerAction, ComputerMark, ComputerObservation } from '@/lib/computer/types';
import { writeAttachmentBase64 } from '@/lib/attachments';
import type { ImagePart } from '@/lib/providers';
import { uid } from '@/lib/storage';
import { desktopConfig } from '@/platform/desktop';
import { useComputerSession } from '@/store/computer';
import type { Tool, ToolOutcome } from './index';

/**
 * Tools for driving the computer (desktop app, Windows and macOS). Mechanism lives in the Rust
 * host and the session store; these define the schemas the model sees and turn each result into a
 * listing plus an optional screenshot. The store applies the safety policy to every call.
 */

const int = (value: unknown) => {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? Math.round(n) : undefined;
};

const truthy = (value: unknown) => value === true || value === 'true';

/** Example apps for computer_window's "open" action, in the names the computer's system uses. */
function openAppExamples() {
  const os = desktopConfig()?.os;
  if (os === 'macos') return '"TextEdit", "Safari", "Calculator"';
  if (os === 'windows') return '"notepad", "calc", "msedge"';
  return '"notepad" on Windows, "TextEdit" on macOS';
}

/** Example combos for computer_key, with the modifier and key names the computer's system uses. */
function keyExamples() {
  const os = desktopConfig()?.os;
  if (os === 'macos') return '"enter", "tab", "esc", "cmd+s", "cmd+c", "cmd+v", "shift+click" is not a key, "f5", "cmd", "up", "backspace"';
  if (os === 'windows') return '"enter", "tab", "esc", "ctrl+s", "alt+tab", "ctrl+c", "shift+click" is not a key, "f5", "win", "up", "backspace"';
  return '"enter", "tab", "esc", "ctrl+s" (or "cmd+s" on macOS), "alt+tab" (or "cmd+tab"), "f5", "up", "backspace"';
}

const SHOT_PARAM = {
  type: 'boolean',
  description: 'Also return a screenshot of the screen afterwards. Use it when the listing is sparse or the layout matters (games, canvases, custom-drawn apps).',
};

function shotFrom(obs: ComputerObservation): ImagePart | null {
  const shot = obs.screenshot;
  if (!shot) return null;
  const file = `${uid()}.jpg`;
  writeAttachmentBase64(file, shot.jpeg);
  return { type: 'image', file, mimeType: 'image/jpeg', width: shot.width, height: shot.height };
}

function noteFor(obs: ComputerObservation, shot: ImagePart | null) {
  if (!obs.screenshot || !shot) return '';
  const s = obs.screenshot;
  const kx = (s.screenWidth / s.width).toFixed(3);
  const ky = (s.screenHeight / s.height).toFixed(3);
  return `Screenshot ${s.width}×${s.height}. The listing's coordinates are already screen pixels. For a point in the screenshot: screen_x = ${s.originX} + image_x × ${kx}, screen_y = ${s.originY} + image_y × ${ky}.`;
}

/** The last listing given to the model, and how many since then only told what changed. */
let shown: { session: string | null; obs: ComputerObservation; partial: number } | null = null;
/** A whole listing at least this often, as the older one may have been cleared from the context. */
const MAX_PARTIAL = 8;

function listingFor(obs: ComputerObservation, whole: boolean) {
  const session = useComputerSession.getState().sessionId;
  const before = !whole && shown?.session === session && shown.partial < MAX_PARTIAL ? shown : null;
  const short = before && changedListing(before.obs, obs);
  shown = { session, obs: { ...obs, screenshot: null }, partial: before && short ? before.partial + 1 : 0 };
  return short || obs.listing;
}

function outcomeOf(status: string | null, obs: ComputerObservation, whole = false): ToolOutcome {
  const shot = shotFrom(obs);
  const parts = [status, listingFor(obs, whole), noteFor(obs, shot)].filter(Boolean);
  if (obs.stopRequested) parts.push('[Stopped by the user.]');
  else if (obs.takeover) parts.push('[Paused. End this turn and wait for Resume in Clanker. Esc Esc stops the session.]');
  return { output: parts.join('\n\n'), ...(shot ? { images: [shot] } : {}) };
}

async function act(action: ComputerAction, screenshot: boolean, conversationId: string): Promise<ToolOutcome> {
  const res = await useComputerSession.getState().run(action, { screenshot, conversationId, driver: 'shell' });
  return outcomeOf(res.status, res.observation);
}

// ---- Actions from their arguments, for a tool of their own or a step of computer_batch ----------

type Input = Record<string, unknown>;

function clickAction(input: Input): ComputerAction {
  const element = int(input.element);
  const x = int(input.x);
  const y = int(input.y);
  if (element == null && (x == null || y == null)) throw new Error('Pass element, or both x and y.');
  const button = input.button === 'right' || input.button === 'middle' ? input.button : 'left';
  return { kind: 'click', ...(element != null ? { element } : { x, y }), button, count: Math.min(3, Math.max(1, int(input.count) ?? 1)) };
}

function typeAction(input: Input): ComputerAction {
  const text = typeof input.text === 'string' ? input.text : String(input.text ?? '');
  if (!text) throw new Error('Missing required argument "text".');
  return { kind: 'type', text };
}

function keyAction(input: Input): ComputerAction {
  const combo = String(input.combo ?? '').trim();
  if (!combo) throw new Error('Missing required argument "combo".');
  return { kind: 'key', combo };
}

function scrollAction(input: Input): ComputerAction {
  const dir = String(input.direction ?? '');
  if (!['up', 'down', 'left', 'right'].includes(dir)) throw new Error('direction must be up, down, left or right.');
  const amount = Math.min(30, Math.max(1, int(input.amount) ?? 3));
  const dy = dir === 'up' ? amount : dir === 'down' ? -amount : 0;
  const dx = dir === 'right' ? amount : dir === 'left' ? -amount : 0;
  const x = int(input.x);
  const y = int(input.y);
  return { kind: 'scroll', dy, dx, ...(x != null && y != null ? { x, y } : {}) };
}

function dragAction(input: Input): ComputerAction {
  const [x1, y1, x2, y2] = [input.x1, input.y1, input.x2, input.y2].map(int);
  if (x1 == null || y1 == null || x2 == null || y2 == null) throw new Error('Pass x1, y1, x2 and y2.');
  return { kind: 'drag', x1, y1, x2, y2, ms: Math.min(10_000, Math.max(50, int(input.ms) ?? DRAG_MS)) };
}

function focusAction(input: Input): ComputerAction {
  const windowId = int(input.window_id);
  const pid = int(input.pid);
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : undefined;
  if (windowId == null && !title && pid == null) throw new Error('Pass window_id, title or pid to focus.');
  return { kind: 'focus', ...(windowId != null ? { windowId } : {}), ...(title ? { title } : {}), ...(pid != null ? { pid } : {}) };
}

function openAction(input: Input): ComputerAction {
  const app = String(input.app ?? '').trim();
  if (!app) throw new Error('Pass app to open.');
  return { kind: 'open_app', app };
}

function waitAction(input: Input): ComputerAction {
  const seconds = Math.min(30, Math.max(0.1, Number(input.seconds) || 1));
  return { kind: 'wait', ms: Math.round(seconds * 1000) };
}

const DRAG_MS = 180;

const computerObserve: Tool = {
  name: 'computer_observe',
  description:
    "Read what is on the computer's screen: the app in front and its visible elements, numbered for the other computer_* tools " +
    '(e.g. `[12] Button "Save" @(340,220)`, @ is the centre in screen pixels, then flags like edit or password). Numbers change whenever the screen does, so act on the latest listing. ' +
    'Every action already returns the listing, or only what changed in it when little did; call this for the whole listing, to look again, wait for something to load, or with screenshot to see the screen as an image.',
  parameters: {
    type: 'object',
    properties: {
      screenshot: SHOT_PARAM,
      wait_seconds: { type: 'number', description: 'Wait this long first (max 30), e.g. for a page or app to load.' },
    },
  },
  async run(input, { conversationId }) {
    const wait = Math.min(30, Math.max(0, Number(input.wait_seconds) || 0));
    const session = useComputerSession.getState();
    if (wait) {
      const res = await session.run({ kind: 'wait', ms: Math.round(wait * 1000) }, { screenshot: truthy(input.screenshot), conversationId, driver: 'shell' });
      return outcomeOf(res.status, res.observation, true);
    }
    const obs = await session.observe(truthy(input.screenshot), { conversationId, driver: 'shell' });
    return outcomeOf(null, obs, true);
  },
};

const computerClick: Tool = {
  name: 'computer_click',
  description:
    'Click an element by its number from the latest listing (preferred), or a point in screen pixels. Set count to 2 to double-click. Clicks that look consequential (Send, Delete, Pay, Submit…) pause for the user to allow them.',
  parameters: {
    type: 'object',
    properties: {
      element: { type: 'integer', description: 'Element number from the latest listing.' },
      x: { type: 'number', description: 'Screen x in pixels, when clicking a point instead of an element.' },
      y: { type: 'number', description: 'Screen y in pixels.' },
      button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button. Default left.' },
      count: { type: 'integer', description: '1 for a click, 2 for a double-click. Default 1.' },
      screenshot: SHOT_PARAM,
    },
  },
  run: async (input, { conversationId }) => act(clickAction(input), truthy(input.screenshot), conversationId),
};

const computerType: Tool = {
  name: 'computer_type',
  description:
    'Type text into whatever has keyboard focus (click a field first). Newlines press Enter and tabs press Tab. ' +
    'A password or one-time code works too, but only with text the user wrote in this chat for that sign-in (the value isn’t shown back to you); never guess one. Never type payment details.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Text to type.' },
      screenshot: SHOT_PARAM,
    },
    required: ['text'],
  },
  run: async (input, { conversationId }) => act(typeAction(input), truthy(input.screenshot), conversationId),
};

const computerKey: Tool = {
  name: 'computer_key',
  get description() {
    return `Press a key or keyboard shortcut. Examples: ${keyExamples()}.`;
  },
  parameters: {
    type: 'object',
    properties: {
      combo: { type: 'string', description: `Key or combo joined with +, e.g. ${desktopConfig()?.os === 'macos' ? '"cmd+s"' : '"ctrl+s"'}.` },
      screenshot: SHOT_PARAM,
    },
    required: ['combo'],
  },
  run: async (input, { conversationId }) => act(keyAction(input), truthy(input.screenshot), conversationId),
};

const computerScroll: Tool = {
  name: 'computer_scroll',
  description: 'Scroll the page or list under the cursor (or at x, y if given): direction up, down, left or right, a few notches at a time.',
  parameters: {
    type: 'object',
    properties: {
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
      amount: { type: 'integer', description: 'Notches to scroll. Default 3.' },
      x: { type: 'number', description: 'Screen x to scroll at.' },
      y: { type: 'number', description: 'Screen y to scroll at.' },
      screenshot: SHOT_PARAM,
    },
    required: ['direction'],
  },
  run: async (input, { conversationId }) => act(scrollAction(input), truthy(input.screenshot), conversationId),
};

const computerDrag: Tool = {
  name: 'computer_drag',
  description: 'Drag with the left mouse button from one point to another, in screen pixels: sliders, selecting text, moving windows or files.',
  parameters: {
    type: 'object',
    properties: {
      x1: { type: 'number' },
      y1: { type: 'number' },
      x2: { type: 'number' },
      y2: { type: 'number' },
      ms: { type: 'integer', description: 'How long the drag takes. Default 180; use 500 or more when a drag and drop doesn\'t take.' },
      screenshot: SHOT_PARAM,
    },
    required: ['x1', 'y1', 'x2', 'y2'],
  },
  run: async (input, { conversationId }) => act(dragAction(input), truthy(input.screenshot), conversationId),
};

const computerWindow: Tool = {
  name: 'computer_window',
  get description() {
    return `Windows on this computer: action "list" shows the open windows with their numbers, titles and apps; "focus" switches to one by window_id or title (or pid); "open" brings an existing app forward or launches it by name or path (e.g. ${openAppExamples()}).`;
  },
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'focus', 'open'] },
      window_id: { type: 'integer', description: 'For focus: the windowId from list or the latest listing.' },
      title: { type: 'string', description: 'For focus: part of the window title.' },
      pid: { type: 'integer', description: 'For focus: the app process id.' },
      app: { type: 'string', description: 'For open: the app to launch.' },
      screenshot: SHOT_PARAM,
    },
    required: ['action'],
  },
  async run(input, { conversationId }) {
    const action = String(input.action ?? '');
    if (action === 'list') {
      const { windows } = await hostComputerWindows();
      const lines = windows.map((w) => `${w.windowId} · ${w.title} (${w.process || 'unknown app'}, pid ${w.pid}) ${w.width}×${w.height} at (${w.x}, ${w.y})`);
      return { output: lines.length ? lines.join('\n') : 'No visible windows were found.' };
    }
    if (action === 'focus') return act(focusAction(input), truthy(input.screenshot), conversationId);
    if (action === 'open') return act(openAction(input), truthy(input.screenshot), conversationId);
    throw new Error('action must be list, focus or open.');
  },
};

const computerAnnotate: Tool = {
  name: 'computer_annotate',
  description:
    'Draw on the screen for the user: circle or box around an element number (or at x, y centre with w, h), an arrow from (x, y) to (x2, y2), or a text label at (x, y). Marks fade after a few seconds. Works even in observe-only mode for guiding the user.',
  parameters: {
    type: 'object',
    properties: {
      marks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            shape: { type: 'string', enum: ['circle', 'box', 'arrow', 'label'] },
            element: { type: 'integer', description: 'Element number from the latest listing.' },
            x: { type: 'number', description: 'Screen x: centre for circle/box, start for arrow, anchor for label.' },
            y: { type: 'number' },
            w: { type: 'number', description: 'Width for circle/box.' },
            h: { type: 'number', description: 'Height for circle/box.' },
            x2: { type: 'number', description: 'Arrow end.' },
            y2: { type: 'number' },
            text: { type: 'string', description: 'Label text.' },
            duration_ms: { type: 'integer', description: 'How long it stays (default 5000).' },
          },
        },
      },
    },
    required: ['marks'],
  },
  async run(input, { conversationId }) {
    const marks = Array.isArray(input.marks) ? (input.marks as ComputerMark[]) : [];
    if (!marks.length) throw new Error('Pass at least one mark.');
    return act({ kind: 'annotate', marks }, false, conversationId);
  },
};

const computerWait: Tool = {
  name: 'computer_wait',
  description: 'Wait a few seconds for something to load or animate, then return the fresh listing. Max 30 seconds.',
  parameters: {
    type: 'object',
    properties: {
      seconds: { type: 'number', description: 'Seconds to wait (max 30).' },
      screenshot: SHOT_PARAM,
    },
    required: ['seconds'],
  },
  run: async (input, { conversationId }) => act(waitAction(input), truthy(input.screenshot), conversationId),
};

const STEPS: Record<string, (input: Input) => ComputerAction> = {
  click: clickAction,
  type: typeAction,
  key: keyAction,
  scroll: scrollAction,
  drag: dragAction,
  focus: focusAction,
  open: openAction,
  wait: waitAction,
};
const MAX_STEPS = 30;

/** The steps of a batch, all checked before any of them runs. */
function stepsOf(input: Input): ComputerAction[] {
  const raw = Array.isArray(input.actions) ? (input.actions as Input[]) : [];
  if (!raw.length) throw new Error('Pass at least one step in actions.');
  if (raw.length > MAX_STEPS) throw new Error(`Pass at most ${MAX_STEPS} steps.`);
  let switched = false;
  return raw.map((step, i) => {
    const make = Object.hasOwn(STEPS, String(step?.action)) ? STEPS[String(step.action)] : null;
    if (!make) throw new Error(`Step ${i + 1}: action must be one of ${Object.keys(STEPS).join(', ')}. Nothing was done.`);
    let action: ComputerAction;
    try {
      action = make(step);
    } catch (e) {
      throw new Error(`Step ${i + 1}: ${e instanceof Error ? e.message : String(e)} Nothing was done.`);
    }
    if (action.kind === 'open_app' || action.kind === 'focus') switched = true;
    else if (switched && action.kind === 'click' && action.element != null) {
      throw new Error(`Step ${i + 1}: element numbers don't carry over to the window an earlier step switches to. End the batch there and use the new listing. Nothing was done.`);
    }
    return action;
  });
}

const computerBatch: Tool = {
  name: 'computer_batch',
  description:
    'Do several actions in a row with one call: much faster than one call each. Use it whenever you already know the next steps, e.g. click a field, type, press tab, type, press enter; a series of shortcuts; or all the strokes of a drawing. ' +
    'Element numbers are those of the latest listing throughout. It stops early if a step fails, another window comes to the front or an element is gone, says which steps were done, and returns the listing at the end. ' +
    'End the batch where you need to see the result before deciding what to do next. The rules for typing passwords and for consequential clicks apply to each step.',
  parameters: {
    type: 'object',
    properties: {
      actions: {
        type: 'array',
        description: `The steps in order, at most ${MAX_STEPS}.`,
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: Object.keys(STEPS) },
            element: { type: 'integer', description: 'click: element number.' },
            x: { type: 'number', description: 'click, scroll: screen x, instead of an element.' },
            y: { type: 'number' },
            button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'click.' },
            count: { type: 'integer', description: 'click: 2 to double-click.' },
            text: { type: 'string', description: 'type: the text.' },
            combo: { type: 'string', description: 'key: the key or shortcut, as in computer_key.' },
            direction: { type: 'string', enum: ['up', 'down', 'left', 'right'], description: 'scroll.' },
            amount: { type: 'integer', description: 'scroll: notches. Default 3.' },
            x1: { type: 'number', description: 'drag: from (x1, y1) to (x2, y2).' },
            y1: { type: 'number' },
            x2: { type: 'number' },
            y2: { type: 'number' },
            ms: { type: 'integer', description: `drag: how long it takes. Default ${DRAG_MS}.` },
            window_id: { type: 'integer', description: 'focus: the window, or pass title.' },
            title: { type: 'string', description: 'focus: part of the window title.' },
            app: { type: 'string', description: 'open: the app.' },
            seconds: { type: 'number', description: 'wait.' },
          },
          required: ['action'],
        },
      },
      screenshot: SHOT_PARAM,
    },
    required: ['actions'],
  },
  async run(input, { conversationId, signal }) {
    const steps = stepsOf(input);
    const opts = { conversationId, driver: 'shell' as const };
    const store = () => useComputerSession.getState();
    const res = await runBatch(
      steps,
      {
        current: () => store().observation,
        observe: (screenshot) => store().observe(screenshot, opts),
        run: (action, o) => store().run(action, { ...o, ...opts }),
      },
      { screenshot: truthy(input.screenshot), signal }
    );
    return outcomeOf(res.status, res.observation);
  },
};

const computerStop: Tool = {
  name: 'computer_stop',
  description: 'End the current computer session immediately when the user asks to stop or exit computer use. No screen observation is needed.',
  parameters: { type: 'object', properties: {} },
  async run(_, { conversationId }) {
    const session = useComputerSession.getState();
    if (session.phase === 'idle' || session.phase === 'stopped') return { output: 'Computer use is already stopped.' };
    if (session.conversationId !== conversationId) throw new Error('Another session controls the computer.');
    await session.stop('Computer use ended by the agent.');
    return { output: 'Computer use stopped. Do not take any further computer actions.' };
  },
};

export const COMPUTER_TOOLS: Tool[] = [
  computerObserve,
  computerBatch,
  computerClick,
  computerType,
  computerKey,
  computerScroll,
  computerDrag,
  computerWindow,
  computerAnnotate,
  computerWait,
  computerStop,
];
