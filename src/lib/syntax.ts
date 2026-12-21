import type { Root } from 'hast';
import type { createLowlight } from 'lowlight';

let lowlightInstance: ReturnType<typeof createLowlight> | null = null;

// The grammars load, and register, the first time code is highlighted rather than at launch.
export function getLowlight() {
  if (!lowlightInstance) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { common, createLowlight } = require('lowlight') as typeof import('lowlight');
    lowlightInstance = createLowlight(common);
  }
  return lowlightInstance;
}

// highlight.js scopes → colors (GitHub light / One Dark).
export const palettes = {
  light: {
    base: '#24292E',
    keyword: '#D73A49',
    built_in: '#E36209',
    type: '#6F42C1',
    literal: '#005CC5',
    number: '#005CC5',
    string: '#032F62',
    regexp: '#032F62',
    comment: '#6A737D',
    title: '#6F42C1',
    params: '#24292E',
    attr: '#005CC5',
    attribute: '#005CC5',
    variable: '#E36209',
    tag: '#22863A',
    name: '#22863A',
    meta: '#6A737D',
    symbol: '#005CC5',
    property: '#005CC5',
    section: '#005CC5',
    addition: '#22863A',
    deletion: '#B31D28',
  },
  dark: {
    base: '#ABB2BF',
    keyword: '#C678DD',
    built_in: '#E6C07B',
    type: '#E6C07B',
    literal: '#56B6C2',
    number: '#D19A66',
    string: '#98C379',
    regexp: '#98C379',
    comment: '#7F848E',
    title: '#61AFEF',
    params: '#ABB2BF',
    attr: '#D19A66',
    attribute: '#D19A66',
    variable: '#E06C75',
    tag: '#E06C75',
    name: '#E06C75',
    meta: '#61AFEF',
    symbol: '#61AFEF',
    property: '#E06C75',
    section: '#E06C75',
    addition: '#98C379',
    deletion: '#E06C75',
  },
};

export type Palette = (typeof palettes)['light'];

export function colorFor(classNames: unknown, palette: Palette): string | undefined {
  if (!Array.isArray(classNames)) return undefined;
  for (const cls of classNames) {
    // "hljs-title" and compound scopes like "hljs-title function_" → "title".
    const key = String(cls).replace(/^hljs-/, '').replace(/_+$/, '') as keyof Palette;
    if (key in palette) return palette[key];
  }
  return undefined;
}

// Past these sizes code stays plain: guessing its language runs every grammar over it, and
// highlighting much more than that stalls the app for long enough to notice.
const AUTO_MAX = 2000;
const HIGHLIGHT_MAX = 20_000;

export function highlight(code: string, language?: string, maxLength = HIGHLIGHT_MAX): Root | null {
  try {
    if (code.length > maxLength) return null;
    if (language && getLowlight().registered(language)) return getLowlight().highlight(language, code);
    if (!language && code.length <= AUTO_MAX) return getLowlight().highlightAuto(code);
  } catch {}
  return null;
}
