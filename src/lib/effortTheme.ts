import type { Colors } from './theme';

/**
 * How "charged" a level looks: 0 for everyday levels (flat accent blue), rising through
 * high → xhigh → max as the fill turns from blue into a starry deep violet.
 */
export type EffortTier = 0 | 1 | 2 | 3;

const NAMED: Record<string, EffortTier> = {
  high: 1,
  xhigh: 2,
  'x-high': 2,
  'extra-high': 2,
  extra_high: 2,
  veryhigh: 2,
  'very-high': 2,
  max: 3,
  maximum: 3,
  ultra: 3,
  extreme: 3,
};

/** Levels that switch thinking on or off rather than setting an amount of it. */
const MODES = new Set(['off', 'none', 'on']);

/**
 * The tier of `level` within `levels`. The top of a model's range is that model's ceiling and
 * always gets the full look, whatever it is called, so a model that stops at `high` charges up
 * there. Known names below the ceiling keep the same look on every model; a name the app
 * doesn't know (remote backends report their own) is placed by its position past `high`.
 */
export function effortTier(levels: string[], level: string): EffortTier {
  const key = level.toLowerCase();
  if (MODES.has(key)) return 0;
  const i = levels.indexOf(level);
  if (i > 0 && i === levels.length - 1) return 3;
  const named = NAMED[key];
  if (named !== undefined) return named;
  const high = levels.findIndex((l) => NAMED[l.toLowerCase()] === 1);
  return high >= 0 && i > high ? 2 : 0;
}

/**
 * How fast the stars drift left at each tier, in track widths per second: still at everyday
 * levels, a slow drift at high, racing across at the top.
 */
export const EFFORT_DRIFT = [0, 0.18, 0.42, 0.9];

/** Left-to-right gradient stops for each tier above 0; tier 0 is the solid accent. */
export const EFFORT_GRADIENTS: Record<Exclude<EffortTier, 0>, string[]> = {
  1: ['#4A6CF0', '#6C63F2', '#9A5CF6'],
  2: ['#3A2BBF', '#6239E3', '#9F55FA'],
  3: ['#2A1288', '#4F25CF', '#8A3FF5', '#B57CFF'],
};

/** The halo colour around the slider and the tint of its outline at the higher tiers. */
export const EFFORT_GLOW = '#8B5CF6';

const WORD = {
  light: ['', '#5A4FEA', '#6A3DE3', '#7A2EDF'],
  dark: ['', '#A8A6FF', '#B796FF', '#C79DFF'],
};

/** The colour of the level's name in the slider label, matching its fill. */
export function effortWordColor(tier: EffortTier, scheme: 'light' | 'dark', colors: Colors) {
  return tier === 0 ? colors.accentText : WORD[scheme][tier];
}

/**
 * Colours for the max-effort backdrop (selector overlay, desktop effort card and the quiet
 * page glow). Light keeps a pale lavender wash so text stays readable; dark is a deep indigo
 * night sky. Both reuse the tier-3 fill stops and halo colour.
 */
export type EffortAmbientPalette = {
  /** Solid base behind the slider in the sheet and desktop card. */
  sheet: string;
  /** Outline and halo when the backdrop is lit. */
  border: string;
  glow: string;
  /** Three soft glow clouds: violet, blue and lilac. */
  glows: [string, string, string];
  star: string;
  starDim: string;
  streakHead: string;
  streakTail: string;
  /** Three-stop wash for the full-screen selector overlay. */
  selectorWash: [string, string, string];
  /** Two-stop wash for the quiet page layer. */
  pageWash: [string, string];
};

export const EFFORT_AMBIENT: Record<'light' | 'dark', EffortAmbientPalette> = {
  light: {
    sheet: '#F3EEFF',
    border: 'rgba(139,92,246,0.55)',
    glow: EFFORT_GLOW,
    glows: ['#8B5CF6', '#4A6CF0', '#C084FC'],
    star: '#6D48DD',
    starDim: '#8B6BE8',
    streakHead: '#6D28D9',
    streakTail: '#A78BFA',
    selectorWash: ['rgba(139,92,246,0)', 'rgba(124,58,237,0.06)', 'rgba(109,40,217,0.22)'],
    pageWash: ['rgba(139,92,246,0.03)', 'rgba(124,58,237,0.09)'],
  },
  dark: {
    sheet: '#0D0626',
    border: 'rgba(176,128,255,0.85)',
    glow: EFFORT_GLOW,
    glows: ['#8B5CF6', '#4A6CF0', '#C084FC'],
    star: '#FFFFFF',
    starDim: '#C4B5FD',
    streakHead: '#FFFFFF',
    streakTail: '#A78BFA',
    selectorWash: ['rgba(13,6,38,0)', 'rgba(20,9,58,0.2)', 'rgba(13,6,38,0.62)'],
    pageWash: ['rgba(76,29,149,0.10)', 'rgba(76,29,149,0.28)'],
  },
};

/** `#RRGGBB` or `rgba(r, g, b, a)` as channels and alpha. */
function parseColor(color: string): [number, number, number, number] {
  if (color.startsWith('#')) {
    const n = parseInt(color.slice(1, 7), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const [r = 0, g = 0, b = 0, a = 1] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return [r, g, b, a];
}

/** `layers` painted in turn over the solid `base`, as one solid `#RRGGBB`. */
function flatten(base: string, layers: [string, number][]) {
  let [r, g, b] = parseColor(base);
  for (const [color, alpha] of layers) {
    const [lr, lg, lb, la] = parseColor(color);
    const a = la * alpha;
    r = r * (1 - a) + lr * a;
    g = g * (1 - a) + lg * a;
    b = b * (1 - a) + lb * a;
  }
  const hex = (v: number) => Math.round(v).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * The quiet max-effort page glow's colour along the top or bottom of the page, as one solid
 * colour: the header and composer fades wash into it, so they blend into the glow instead of
 * cutting a plain-background band out of it.
 */
export function pageGlowEdgeColor(scheme: 'light' | 'dark', background: string, edge: 'top' | 'bottom') {
  const p = EFFORT_AMBIENT[scheme];
  return edge === 'top'
    ? flatten(background, [[p.pageWash[0], 1], [p.glows[0], 0.05]])
    : flatten(background, [[p.pageWash[1], 1], [p.glows[1], 0.06]]);
}
