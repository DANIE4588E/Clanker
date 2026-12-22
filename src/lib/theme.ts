import { useSyncExternalStore } from 'react';
import { Appearance, Platform } from 'react-native';
import { useSettings, type ThemePreference } from '@/store/settings';

// Palettes sampled from the ChatGPT apps.
const light = {
  background: '#FFFFFF',
  sidebar: '#F9F9F9',
  surface: '#F4F4F4',
  surfaceHover: '#ECECEC',
  userBubble: '#F4F4F4',
  text: '#0D0D0D',
  textSecondary: '#5D5D5D',
  textTertiary: '#8F8F8F',
  border: '#E5E5E5',
  composer: '#F2F2F2',
  chrome: '#F4F4F4',
  chromeBorder: '#E6E6E6',
  segmentTrack: '#E8E8E8',
  segmentThumb: '#FFFFFF',
  toggleTrack: '#DADADA',
  accent: '#3C6CF0',
  accentFg: '#FFFFFF',
  accentText: '#3C6CF0',
  sendBg: '#000000',
  sendFg: '#FFFFFF',
  codeBg: '#F9F9F9',
  codeHeader: '#F0F0F0',
  inlineCode: '#ECECEC',
  link: '#2964AA',
  success: '#1A7F37',
  danger: '#E02E2A',
  dangerBg: '#FDECEC',
  overlay: 'rgba(0,0,0,0.4)',
  // Menus, popovers and dialogs: lifted off the page, with a faint ring so they read on any surface.
  popover: '#FFFFFF',
  popoverHover: '#F0F0F0',
  popoverBorder: 'rgba(0,0,0,0.1)',
  // Find in chat: every match, and the matches in the message being shown (with their text color).
  findMatch: 'rgba(255, 200, 0, 0.35)',
  findCurrent: '#FFB020',
  findCurrentText: '#0D0D0D',
};

export type Colors = typeof light;

const dark: Colors = {
  background: '#000000',
  sidebar: '#171717',
  surface: '#2F2F2F',
  surfaceHover: '#3A3A3A',
  userBubble: '#303030',
  text: '#ECECEC',
  textSecondary: '#B4B4B4',
  textTertiary: '#8E8E8E',
  border: '#3A3A3A',
  composer: '#2F2F2F',
  chrome: '#232323',
  chromeBorder: '#333333',
  segmentTrack: '#3A3A3A',
  segmentThumb: '#1E1E1E',
  toggleTrack: '#4A4A4A',
  accent: '#3C6CF0',
  accentFg: '#FFFFFF',
  accentText: '#93B1FF',
  sendBg: '#FFFFFF',
  sendFg: '#000000',
  codeBg: '#171717',
  codeHeader: '#2F2F2F',
  inlineCode: '#424242',
  link: '#7AB7FF',
  success: '#4ADE80',
  danger: '#F87171',
  dangerBg: '#3B1F1F',
  overlay: 'rgba(0,0,0,0.6)',
  popover: '#212121',
  popoverHover: '#303030',
  popoverBorder: 'rgba(255,255,255,0.1)',
  findMatch: 'rgba(255, 200, 0, 0.3)',
  findCurrent: '#FFB020',
  findCurrentText: '#0D0D0D',
};

type Theme = { readonly scheme: 'light' | 'dark'; readonly colors: Colors };
const LIGHT: Theme = { scheme: 'light', colors: light };
const DARK: Theme = { scheme: 'dark', colors: dark };

/**
 * The theme in Settings, or the system's when that's the setting. It's read from the setting
 * itself: React Native only reports a chosen theme back once the system has applied it (and says
 * nothing until then), and on the web there is nothing to apply it to.
 */
function currentTheme(): Theme {
  const chosen = useSettings.getState().theme;
  return (chosen === 'system' ? Appearance.getColorScheme() : chosen) === 'dark' ? DARK : LIGHT;
}

// Nearly every component reads the theme, so they share one subscription to each source.
const listeners = new Set<() => void>();
let shown: Theme | undefined;
let stop: (() => void) | undefined;

function check() {
  const next = currentTheme();
  if (next === shown) return;
  shown = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!stop) {
    const system = Appearance.addChangeListener(check);
    const setting = useSettings.subscribe((s, before) => {
      if (s.theme !== before.theme) check();
    });
    stop = () => {
      system.remove();
      setting();
    };
    shown = currentTheme();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    stop?.();
    stop = undefined;
  };
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, currentTheme);
}

/** Has the phone's own controls (keyboard, dialogs, pickers) follow the theme in Settings. */
export function applyTheme(chosen: ThemePreference) {
  if (Platform.OS === 'web') return;
  const apply = () => Appearance.setColorScheme(chosen === 'system' ? 'unspecified' : chosen);
  apply();
  if (chosen !== 'system') return;
  // The system's theme is read as this is called, a moment before the last choice is lifted, so it's
  // read again once it has been.
  const timer = setTimeout(() => {
    apply();
    check();
  }, 250);
  return () => clearTimeout(timer);
}

/**
 * Corner radii for what floats over a desktop window: one family of curves, each nested one
 * smaller than its container by the gap between them, so corners stay concentric.
 */
export const popupRadius = {
  /** Dialogs and pages shown as dialogs. */
  dialog: 14,
  /** Menus and popovers. */
  menu: 12,
  /** Rows and buttons inside a menu, inset `menuPad` from its edge. */
  row: 7,
  menuPad: 5,
} as const;

export const fonts = {
  mono: Platform.select({ ios: 'Menlo', default: 'monospace' }),
};
