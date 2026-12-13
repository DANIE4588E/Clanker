import { Platform } from 'react-native';
import { checkPage, type CheckAction } from '../pageCheck';
import { formatReport } from '../pageCheck/format';
import { clip } from './text';
import type { Tool } from './index';

const MAX_ACTIONS = 40;
const MAX_SHOT_ACTIONS = 3;
/** How long the page's actions may take, after it has loaded. */
const BUDGET_MS = 45_000;

/** Whether pages can be checked here: the desktop app's web build has no WebView to run them in. */
export const pageCheckSupported = () => Platform.OS !== 'web';

const num = (v: unknown, fallback: number, min: number, max: number) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Math.min(Math.max(Number.isFinite(n) ? n : fallback, min), max);
};

function actionsOf(value: unknown): CheckAction[] {
  if (value == null) return [];
  let list = value;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      throw new Error('actions must be a list of objects, e.g. [{"key": "Enter"}, {"wait": 500}].');
    }
  }
  if (!Array.isArray(list)) throw new Error('actions must be a list of objects, e.g. [{"key": "Enter"}, {"wait": 500}].');
  if (list.length > MAX_ACTIONS) throw new Error(`At most ${MAX_ACTIONS} actions per check; split the test into several checks.`);
  if (list.filter((a) => a?.screenshot).length > MAX_SHOT_ACTIONS) {
    throw new Error(`At most ${MAX_SHOT_ACTIONS} screenshot actions per check (the final screenshot comes on its own).`);
  }
  return list.map((a, i) => {
    if (!a || typeof a !== 'object') throw new Error(`Action ${i + 1} is not an object.`);
    return a as CheckAction;
  });
}

export const checkPageTool: Tool = {
  name: 'check_page',
  description:
    'Run a workspace HTML page in a phone-sized WebView, optionally act on it, and report uncaught errors with file:line, files that failed to load, console output, canvas contents, visible text and screenshots. ' +
    'Actions run in order after load: {"wait": ms}, {"key": name, "hold_ms"?}, {"tap": [x, y]}, {"click": selector}, {"type": text}, {"eval": expression}, {"screenshot": true}. ' +
    'Sound is muted, dialogs are answered and storage is restored afterwards.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Workspace-relative path of the .html page.' },
      actions: {
        type: 'array',
        description: `Up to ${MAX_ACTIONS} steps to perform, in order. Leave out to just load the page and look.`,
        items: {
          type: 'object',
          properties: {
            wait: { type: 'number', description: 'Milliseconds to let the page run (max 10000).' },
            key: { type: 'string', description: 'Key to press: a key name ("Enter", "Escape", "ArrowLeft", "Space", "Shift") or a character ("w", "1").' },
            hold_ms: { type: 'number', description: 'With key or tap: how long to hold it down. Default 80 ms.' },
            tap: { type: 'array', items: { type: 'number' }, description: '[x, y] in CSS pixels of the viewport.' },
            click: { type: 'string', description: 'CSS selector of the element to tap.' },
            type: { type: 'string', description: 'Text to type into the focused field.' },
            eval: { type: 'string', description: 'JavaScript expression to evaluate in the page; its value is reported.' },
            screenshot: { type: 'boolean', description: `true: take a screenshot here (at most ${MAX_SHOT_ACTIONS}).` },
          },
        },
      },
      wait_seconds: { type: 'number', description: 'How long the page runs after loading before the first action. Default 1.5, max 15.' },
      width: { type: 'number', description: 'Viewport width in CSS pixels. Default 400 (a phone).' },
      height: { type: 'number', description: 'Viewport height in CSS pixels. Default 760.' },
      screenshot: { type: 'boolean', description: 'Take a screenshot at the end. Default true.' },
    },
    required: ['path'],
  },
  async run(input, { signal, workspace: ws }) {
    if (!pageCheckSupported()) throw new Error('Pages cannot be checked on this device.');
    const raw = typeof input.path === 'string' ? input.path : '';
    if (!raw) throw new Error('Missing required argument "path".');
    const path = ws.normalizePath(raw);
    if (!/\.html?$/i.test(path)) throw new Error(`"${path}" is not an HTML page. Pass the .html file that loads the app.`);
    if (!ws.fileAt(path).exists) throw new Error(`No such file: "${path}".`);
    const size = { width: Math.round(num(input.width, 400, 240, 1600)), height: Math.round(num(input.height, 760, 240, 2000)) };
    const plan = {
      wait_ms: Math.round(num(input.wait_seconds, 1.5, 0, 15) * 1000),
      actions: actionsOf(input.actions),
      screenshot: input.screenshot !== false,
      max_edge: 800,
      budget_ms: BUDGET_MS,
    };
    const { report, images, inlined, originalLine } = await checkPage(ws, path, plan, size, signal);
    const output = formatReport(report, { path, inlined, originalLine, screenshots: images.length, screenWidth: size.width });
    return { output: clip(output), images, isError: !!report.fatal };
  },
};
