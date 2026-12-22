import { writeAttachmentBase64 } from '@/lib/attachments';
import { formatSnapshot, pageScript, readAnswer, type ElementInfo, type Snapshot } from '@/lib/browser/page';
import { isConsequential } from '@/lib/computer/policy';
import { askApproval, chatMode } from '@/lib/permissions';
import type { ImagePart } from '@/lib/providers';
import { uid } from '@/lib/storage';
import { desktopConfig } from '@/platform/desktop';
import { invoke, type PageState } from '@/platform/tauri';
import { NOT_GIVEN, givenByUser, givenCodeChar } from '@/lib/credentials';
import { useChats } from '@/store/chats';
import { useWorkbench } from '@/store/workbench';
import type { Tool, ToolContext, ToolOutcome } from './index';

/**
 * The browser tools (desktop app): each chat's model has a browser tab of its own in that chat's
 * side panel, where the user watches what it does and can step in (to sign in, say). Input is
 * trusted DevTools input on Windows, and scripted events elsewhere.
 */

/** The size a page is laid out at while its tab has never been on screen. */
const AWAY_SIZE = { x: 0, y: 0, width: 1100, height: 800 };

const label = (tabId: string) => `browser-${tabId.replace(/[^A-Za-z0-9_-]/g, '')}`;
const boardOf = (ctx: ToolContext) => `chat:${ctx.conversationId}`;
const trusted = () => desktopConfig()?.os === 'windows';

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Stopped.'));
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Stopped.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/** A web address from what the model passed: a bare host gets https, or http on this computer. */
export function webAddress(input: string) {
  const t = input.trim();
  if (!t) throw new Error('Pass url.');
  if (/^(https?:\/\/|about:blank$)/i.test(t)) return t;
  if (/^(localhost|127(\.\d+){3}|\[::1\])(:\d+)?([/?#]|$)/i.test(t)) return `http://${t}`;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t)) throw new Error('The browser opens web addresses (http or https) only.');
  return `https://${t}`;
}

type Page = { tabId: string; label: string };

const pageState = async (page: Page) => (await invoke<Record<string, PageState>>('browser_state', { labels: [page.label] }))[page.label];

async function open(page: Page, url: string) {
  const args = { label: page.label, url, ...AWAY_SIZE, background: true };
  // The tab may be making the same view at this moment; the second try finds it there.
  await invoke('browser_open', args).catch(() => invoke('browser_open', args));
}

/** The chat's browser, its view there again if the app restarted since. Null before its first page. */
async function current(ctx: ToolContext): Promise<Page | null> {
  const tab = useWorkbench.getState().drivenTab(boardOf(ctx));
  if (!tab) return null;
  const page = { tabId: tab.id, label: label(tab.id) };
  await open(page, tab.url || 'about:blank');
  return page;
}

async function existing(ctx: ToolContext) {
  const page = await current(ctx);
  if (!page) throw new Error('No page is open. Start with browser_navigate.');
  return page;
}

async function run<T>(page: Page, fn: string, args?: Record<string, unknown>) {
  return readAnswer<T>(await invoke<string>('browser_eval', { label: page.label, script: pageScript(fn, args) }));
}

async function cdp<T = Record<string, unknown>>(page: Page, method: string, params: Record<string, unknown>) {
  const raw = await invoke<string>('browser_cdp', { label: page.label, method, params: JSON.stringify(params) });
  return JSON.parse(raw || '{}') as T;
}

/** Waits for the page to finish loading, or gives up and lets the snapshot show how far it got. */
async function settle(page: Page, signal: AbortSignal, max = 20_000) {
  const until = Date.now() + max;
  await sleep(500, signal);
  while (Date.now() < until) {
    if (!(await pageState(page))?.loading) break;
    await sleep(250, signal);
  }
}

async function screenshot(page: Page): Promise<ImagePart> {
  if (!trusted()) throw new Error('Screenshots of the browser work on Windows only; read the snapshot instead.');
  const size = await run<{ x: number; y: number; width: number; height: number; scale: number }>(page, 'size');
  // One image pixel per page pixel, so a point in the picture is the point to click.
  const shot = await cdp<{ data: string }>(page, 'Page.captureScreenshot', {
    format: 'jpeg',
    quality: 70,
    clip: { x: size.x, y: size.y, width: size.width, height: size.height, scale: 1 / size.scale },
  });
  const file = `${uid()}.jpg`;
  writeAttachmentBase64(file, shot.data);
  return { type: 'image', file, mimeType: 'image/jpeg', width: size.width, height: size.height };
}

type Looking = { status?: string; screenshot?: unknown; find?: unknown; offset?: number; limit?: number };

/** What a call returns: what it did, and the page as it is now. The tab's address and title follow. */
async function look(ctx: ToolContext, page: Page, { status, screenshot: shoot, find, offset, limit = 4000 }: Looking): Promise<ToolOutcome> {
  const args = { find: typeof find === 'string' ? find : '', offset: offset ?? 0, limit };
  // A page in the middle of navigating has nothing to run a script in for a moment.
  const snap = await run<Snapshot>(page, 'snapshot', args).catch(async () => {
    await sleep(1500, ctx.signal);
    return run<Snapshot>(page, 'snapshot', args);
  });
  useWorkbench.getState().patchDriven(boardOf(ctx), page.tabId, { url: snap.url, title: snap.title || undefined });
  const parts = [status, formatSnapshot(snap)];
  let image: ImagePart | undefined;
  if (shoot === true || shoot === 'true') {
    try {
      image = await screenshot(page);
      parts.push(`Screenshot ${image.width}×${image.height}: its pixels are the x, y that browser_click takes.`);
    } catch (e) {
      parts.push(`[No screenshot: ${e instanceof Error ? e.message : e}]`);
    }
  }
  return {
    output: parts.filter(Boolean).join('\n\n'),
    ...(image ? { images: [image] } : {}),
    ...(/^https?:/.test(snap.url) ? { sources: [{ url: snap.url, title: snap.title || snap.url }] } : {}),
  };
}

/**
 * Accept edits asks before a click or Enter that looks consequential (Buy, Send, Delete…), since
 * the browser is signed in as the user. Auto doesn't ask.
 */
async function confirm(ctx: ToolContext, page: Page, name: string, what: string) {
  if (!name || !isConsequential(name) || chatMode(ctx.conversationId) !== 'accept') return;
  const url = (await pageState(page))?.url ?? '';
  const host = /^https?:\/\/([^/?#]+)/.exec(url)?.[1] ?? 'this page';
  const key = `browser actions on ${host}`;
  if (useChats.getState().conversations[ctx.conversationId]?.grants?.includes(key)) return;
  if (ctx.unattended) throw new Error('Not done: this may be hard to undo, and there is no way to ask the user from here. It needs the chat to be in Auto mode.');
  const allowed = await askApproval(ctx, { key, what: `${what}\n${url}`, reason: 'This may be hard to undo, and the browser is signed in as you.' });
  if (!allowed) throw new Error('Not done: the user didn’t allow it. Ask them how they want it handled.');
}

const SHOT = { type: 'boolean', description: 'Also return a screenshot, when the layout or a picture matters (charts, canvases, sparse pages).' };
const REF = { type: 'integer', description: 'Element number from the latest snapshot.' };
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** One call at a time per chat: they share a page. */
const queue = new Map<string, Promise<unknown>>();
function serial(tool: Tool): Tool {
  return {
    ...tool,
    run(input, ctx) {
      const next = (queue.get(ctx.conversationId) ?? Promise.resolve()).then(() => {
        if (ctx.signal.aborted) throw new Error('Stopped.');
        return tool.run(input, ctx);
      });
      queue.set(ctx.conversationId, next.catch(() => {}));
      return next;
    },
  };
}

const navigate: Tool = {
  name: 'browser_navigate',
  description:
    "Open a web page in your browser tab, which shows in the side panel where the user watches, or go back, forward or reload there. Returns a snapshot of the page: its elements, numbered for the other browser_* tools, and its text. The browser keeps the user's sign-ins.",
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Address to open.' },
      action: { type: 'string', enum: ['back', 'forward', 'reload'], description: 'Instead of url.' },
      screenshot: SHOT,
    },
  },
  async run(input, ctx) {
    const action = String(input.action ?? '');
    let page = await current(ctx);
    if (action) {
      if (!['back', 'forward', 'reload'].includes(action)) throw new Error('action must be back, forward or reload.');
      if (!page) throw new Error('No page is open yet. Pass url.');
      useWorkbench.getState().showDriven(boardOf(ctx), page.tabId);
      await invoke('browser_action', { label: page.label, action });
    } else {
      const url = webAddress(String(input.url ?? ''));
      if (page) {
        useWorkbench.getState().showDriven(boardOf(ctx), page.tabId);
        await invoke('browser_navigate', { label: page.label, url });
      } else {
        const tabId = uid();
        page = { tabId, label: label(tabId) };
        // The view first, so the tab finds it there.
        await open(page, url);
        useWorkbench.getState().showDriven(boardOf(ctx), tabId, url);
      }
    }
    await settle(page, ctx.signal);
    return look(ctx, page, { screenshot: input.screenshot, limit: 8000 });
  },
};

const snapshot: Tool = {
  name: 'browser_snapshot',
  description: 'Read the page in your browser tab as it is now: numbered elements and text. Every other browser_* action already returns one.',
  parameters: {
    type: 'object',
    properties: {
      find: { type: 'string', description: 'List only the elements containing this.' },
      text_offset: { type: 'integer', description: 'Where to read the page text from, for long pages.' },
      screenshot: SHOT,
    },
  },
  async run(input, ctx) {
    return look(ctx, await existing(ctx), { screenshot: input.screenshot, find: input.find, offset: num(input.text_offset) ?? 0, limit: 12_000 });
  },
};

const click: Tool = {
  name: 'browser_click',
  description: 'Click an element by its number from the latest snapshot (preferred), or a point x, y in page pixels as in a screenshot.',
  parameters: {
    type: 'object',
    properties: {
      ref: REF,
      x: { type: 'number' },
      y: { type: 'number' },
      double: { type: 'boolean', description: 'Double-click.' },
      screenshot: SHOT,
    },
  },
  async run(input, ctx) {
    const page = await existing(ctx);
    const ref = num(input.ref);
    let x = num(input.x);
    let y = num(input.y);
    let target: ElementInfo & { covered?: string; x?: number; y?: number };
    if (ref != null) {
      target = await run(page, 'locate', { ref });
      if (target.covered) throw new Error(`[${ref}] is covered by ${target.covered}. Close or scroll past what's over it first.`);
      x = target.x!;
      y = target.y!;
    } else {
      if (x == null || y == null) throw new Error('Pass ref, or both x and y.');
      target = await run(page, 'at', { x, y });
    }
    if (target.disabled) throw new Error(`"${target.name}" is disabled.`);
    const what = `Click “${target.name || `${x}, ${y}`}”`;
    await confirm(ctx, page, `${target.name} ${target.button ? target.submits : ''}`.trim(), what);
    await run(page, 'mark', { x, y });
    await sleep(250, ctx.signal);
    if (trusted()) {
      const count = input.double === true ? 2 : 1;
      await cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      for (let n = 1; n <= count; n++) {
        await cdp(page, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: n });
        await cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: n });
      }
    } else await run(page, 'click', { ref, x, y });
    await settle(page, ctx.signal);
    return look(ctx, page, { status: what.replace('Click', 'Clicked'), screenshot: input.screenshot });
  },
};

/** Inputs typed text doesn't go into: their value is set outright. */
const SET_OUTRIGHT = /^(date|time|datetime-local|month|week|color|range)$/;

const type: Tool = {
  name: 'browser_type',
  description:
    'Fill a field with text, replacing what is in it, or pick a dropdown option by its label. With submit, press Enter afterwards. ' +
    'A password or one-time-code field works too, but only with the text the user gave you for it (the value isn\'t shown back to you); never guess one. ' +
    'Never fill in payment card details: ask the user to type those into the browser tab.',
  parameters: {
    type: 'object',
    properties: {
      ref: { type: 'integer', description: 'The field, by its number. Left out, types where the focus is, at the cursor.' },
      text: { type: 'string' },
      submit: { type: 'boolean', description: 'Press Enter afterwards.' },
      screenshot: SHOT,
    },
    required: ['text'],
  },
  async run(input, ctx) {
    const page = await existing(ctx);
    const ref = num(input.ref);
    const text = String(input.text ?? '');
    if (/\b(?:\d[ -]?){13,19}\b/.test(text)) throw new Error('That looks like a card number. Ask the user to type payment details themselves.');
    // What kind of field it is is only asked of one named by its number. A field inside an iframe is
    // seen only as the frame, so its kind can't be told there.
    const field = await run<ElementInfo & { tag?: string; type?: string; maxLength?: number; editable?: boolean }>(page, ref == null ? 'focused' : 'describe', ref == null ? {} : { ref });
    if (field.payment) throw new Error('That field takes card details. Ask the user to type payment details themselves, in the browser tab.');
    // A password or code goes in only with the text the user handed over, and isn't shown back.
    // Sites that split a code into one box per character take a single character at a time, so a
    // lone character counts when the box holds only one and it's part of a code the user gave.
    const secretField = !!field.secret;
    const oneBox = secretField && text.length === 1 && field.maxLength === 1;
    if (secretField && !(oneBox ? givenCodeChar(ctx.conversationId, text) : givenByUser(ctx.conversationId, text))) throw new Error(NOT_GIVEN);
    const submit = input.submit === true || input.submit === 'true';
    const shown = secretField ? 'the password/code' : `“${text.slice(0, 80)}”`;
    if (submit) await confirm(ctx, page, field.submits, `Type ${shown} and submit “${field.submits}”`);
    if (ref != null && !field.editable) throw new Error(`[${ref}] isn't a field. Click it, then type without ref.`);
    if (ref != null) {
      const at = await run<{ x: number; y: number }>(page, 'locate', { ref });
      await run(page, 'mark', { x: at.x, y: at.y });
    }
    const outright = field.tag === 'SELECT' || SET_OUTRIGHT.test(field.type ?? '');
    if (outright || !trusted()) await run(page, 'set', { ref, text });
    else {
      if (ref != null) await run(page, 'focus', { ref });
      if (text) await cdp(page, 'Input.insertText', { text });
      else await press(page, 'Delete');
    }
    if (submit) {
      if (trusted()) await press(page, 'Enter');
      else await run(page, 'enter');
    }
    if (submit) await settle(page, ctx.signal);
    else await sleep(400, ctx.signal);
    return look(ctx, page, { status: `Typed ${shown}${submit ? ' and pressed Enter' : ''}.`, screenshot: input.screenshot });
  },
};

const KEYS: Record<string, [code: string, keyCode: number]> = {
  Enter: ['Enter', 13],
  Tab: ['Tab', 9],
  Escape: ['Escape', 27],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  ArrowUp: ['ArrowUp', 38],
  ArrowDown: ['ArrowDown', 40],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowRight: ['ArrowRight', 39],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  Home: ['Home', 36],
  End: ['End', 35],
  ' ': ['Space', 32],
};

/** A key or combo ("Enter", "ctrl+a", "shift+Tab") as the DevTools protocol takes it. */
export function keyEvent(combo: string) {
  const parts = combo === '+' ? ['+'] : combo.split('+').map((p) => p.trim()).filter(Boolean);
  const last = parts.pop() ?? '';
  let modifiers = 0;
  for (const p of parts) {
    const m = ({ alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, win: 4, shift: 8 } as Record<string, number>)[p.toLowerCase()];
    if (!m) throw new Error(`Unknown modifier "${p}".`);
    modifiers |= m;
  }
  const alias: Record<string, string> = { esc: 'Escape', return: 'Enter', del: 'Delete', space: ' ', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
  const lower = last.toLowerCase();
  const key = alias[lower] ?? Object.keys(KEYS).find((k) => k.toLowerCase() === lower) ?? last;
  const known = KEYS[key];
  if (!known && key.length !== 1) throw new Error(`Unknown key "${last}". Use Enter, Tab, Escape, Backspace, Delete, the arrows, PageUp, PageDown, Home, End, Space or one character.`);
  const upper = key.toUpperCase();
  const [code, keyCode] = known ?? [/[A-Z]/.test(upper) ? `Key${upper}` : /\d/.test(key) ? `Digit${key}` : '', upper.charCodeAt(0)];
  // The character the press enters: none with Ctrl, Alt or Meta held.
  const text = modifiers & 7 ? undefined : key === 'Enter' ? '\r' : key.length === 1 ? (modifiers & 8 ? upper : key) : undefined;
  // Ctrl or Cmd editing shortcuts need naming: the key alone does nothing from the protocol.
  const command = modifiers & 6 ? ({ a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' } as Record<string, string>)[lower] : undefined;
  return { key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {}), ...(command ? { commands: [command] } : {}) };
}

async function press(page: Page, combo: string) {
  const event = keyEvent(combo);
  await cdp(page, 'Input.dispatchKeyEvent', { type: event.text ? 'keyDown' : 'rawKeyDown', ...event });
  await cdp(page, 'Input.dispatchKeyEvent', { type: 'keyUp', key: event.key, code: event.code, windowsVirtualKeyCode: event.windowsVirtualKeyCode, modifiers: event.modifiers });
}

const key: Tool = {
  name: 'browser_key',
  description: 'Press a key or combo in the page, e.g. "Enter", "Escape", "Tab", "ArrowDown", "ctrl+a". Windows only, apart from Enter.',
  parameters: {
    type: 'object',
    properties: { key: { type: 'string' }, screenshot: SHOT },
    required: ['key'],
  },
  async run(input, ctx) {
    const page = await existing(ctx);
    const combo = String(input.key ?? '');
    const event = keyEvent(combo);
    // Enter carries text but doesn't write a character, so it stays allowed everywhere.
    const printable = !!event.text && event.key !== 'Enter';
    // What has the focus matters for a character (which field does it land in?) and for Enter/Space
    // (what would they set off?).
    const looks = printable || event.key === 'Enter' || event.key === ' ';
    const focused = looks ? await run<ElementInfo>(page, 'focused') : null;
    if (printable && focused?.payment) throw new Error('The field in focus takes card details. Ask the user to type payment details themselves.');
    if (printable && focused?.secret) throw new Error('The field in focus is a password or code. Put it in with browser_type, which checks it and doesn\'t show it back.');
    if (focused && (event.key === 'Enter' || event.key === ' ')) {
      const acts = focused.button ? `${focused.name} ${focused.submits}` : event.key === 'Enter' ? focused.submits : '';
      await confirm(ctx, page, acts.trim(), `Press ${combo} on “${focused.name}”`);
    }
    if (trusted()) await press(page, combo);
    else if (event.key === 'Enter') await run(page, 'enter');
    else throw new Error('Only Enter can be pressed on this system.');
    await settle(page, ctx.signal);
    return look(ctx, page, { status: `Pressed ${combo}.`, screenshot: input.screenshot });
  },
};

const scroll: Tool = {
  name: 'browser_scroll',
  description: 'Scroll the page, or the list or panel an element is in, by about a screen per step.',
  parameters: {
    type: 'object',
    properties: {
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
      amount: { type: 'number', description: 'Screens to scroll. Default 0.8.' },
      ref: { type: 'integer', description: 'Scroll what this element is in.' },
      screenshot: SHOT,
    },
    required: ['direction'],
  },
  async run(input, ctx) {
    const page = await existing(ctx);
    const direction = String(input.direction ?? '');
    if (!['up', 'down', 'left', 'right'].includes(direction)) throw new Error('direction must be up, down, left or right.');
    const size = await run<{ width: number; height: number }>(page, 'size');
    const amount = Math.min(20, Math.max(0.1, num(input.amount) ?? 0.8));
    const sign = direction === 'up' || direction === 'left' ? -1 : 1;
    const vertical = direction === 'up' || direction === 'down';
    await run(page, 'scroll', { ref: num(input.ref), dx: vertical ? 0 : sign * amount * size.width, dy: vertical ? sign * amount * size.height : 0 });
    await sleep(600, ctx.signal);
    return look(ctx, page, { status: `Scrolled ${direction}.`, screenshot: input.screenshot });
  },
};

const wait: Tool = {
  name: 'browser_wait',
  description: 'Wait for something on the page to load or change (max 30 seconds), then read it. Also use it to give the user time to act in the tab.',
  parameters: {
    type: 'object',
    properties: { seconds: { type: 'number' }, screenshot: SHOT },
    required: ['seconds'],
  },
  async run(input, ctx) {
    const page = await existing(ctx);
    const seconds = Math.min(30, Math.max(0.2, num(input.seconds) ?? 2));
    await sleep(seconds * 1000, ctx.signal);
    return look(ctx, page, { screenshot: input.screenshot });
  },
};

const close: Tool = {
  name: 'browser_close',
  description: 'Close your browser tab when you are done with it and the user has no need to see the page.',
  parameters: { type: 'object', properties: {} },
  async run(_input, ctx) {
    const tab = useWorkbench.getState().drivenTab(boardOf(ctx));
    if (!tab) return { output: 'No browser tab is open.' };
    await invoke('browser_close', { label: label(tab.id) });
    useWorkbench.getState().removeDriven(boardOf(ctx), tab.id);
    return { output: 'Closed the browser tab.' };
  },
};

export const BROWSER_TOOLS: Tool[] = [navigate, snapshot, click, type, key, scroll, wait, close].map(serial);
