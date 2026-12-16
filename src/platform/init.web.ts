/**
 * Setup for the desktop app's web build, run before anything renders (imported first by the root
 * layout). It fills in the parts of React Native's API that react-native-web leaves out and that
 * the app calls unconditionally.
 */
import { Appearance, Keyboard, Linking } from 'react-native';
import { isDesktop, isWebClient, openExternal } from './desktop';
import { installFetchProxy } from './fetchProxy';

// A PC has no on-screen keyboard: never visible, no height.
const keyboard = Keyboard as unknown as Record<string, unknown>;
keyboard.isVisible ??= () => false;
keyboard.metrics ??= () => undefined;
keyboard.scheduleLayoutAnimation ??= () => {};

// The app follows its own theme setting; the page has no system-wide override to set.
const appearance = Appearance as unknown as Record<string, unknown>;
appearance.setColorScheme ??= () => {};

/** A small rounded triangle pointing `dir`, as a CSS url(), for a scrollbar's arrow buttons. */
function arrow(dir: 'up' | 'down' | 'left' | 'right', alpha: number) {
  const points = { up: '4.5,10.5 11.5,10.5 8,6', down: '4.5,6 11.5,6 8,10.5', left: '10.5,4.5 10.5,11.5 6,8', right: '6,4.5 6,11.5 10.5,8' }[dir];
  const fill = `rgba(128,128,128,${alpha})`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">` +
    `<polygon points="${points}" fill="${fill}" stroke="${fill}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// Text boxes show they're active with their caret; the browser's focus ring would box them in
// (the composer especially, whose rounded box clips the ring into a hard rectangle). Buttons keep it.
if (typeof document !== 'undefined') {
  const style = document.createElement('style');
  const buttons = (['up', 'down', 'left', 'right'] as const).flatMap((dir) => {
    const which = dir === 'up' || dir === 'down' ? 'vertical' : 'horizontal';
    const step = dir === 'up' || dir === 'left' ? 'decrement' : 'increment';
    const sel = `::-webkit-scrollbar-button:single-button:${which}:${step}`;
    return [
      `${sel} { background-image: ${arrow(dir, 0.6)}; }`,
      `${sel}:hover { background-image: ${arrow(dir, 0.95)}; }`,
      `${sel}:active { background-image: ${arrow(dir, 1)}; background-color: rgba(128, 128, 128, 0.2); }`,
    ];
  });
  style.textContent = [
    'input:focus, input:focus-visible, textarea:focus, textarea:focus-visible { outline: none !important; }',
    // Slim rounded scrollbars on a clear track, as in a native app, with a small arrow at each
    // end to step through the content. A grey that reads on light and dark; the transparent border
    // insets the thumb from the edge. (Setting scrollbar-color would make Chromium ignore these.)
    '::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }',
    '::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }',
    '::-webkit-scrollbar-thumb { background-color: rgba(128, 128, 128, 0.4); border: 3px solid transparent;' +
      ' border-radius: 999px; background-clip: padding-box; min-height: 32px; min-width: 32px; }',
    '::-webkit-scrollbar-thumb:hover { background-color: rgba(128, 128, 128, 0.6); }',
    '::-webkit-scrollbar-thumb:active { background-color: rgba(128, 128, 128, 0.75); }',
    // One arrow at each end (Chromium's "single" layout); the doubled pairs stay hidden.
    '::-webkit-scrollbar-button { display: none; }',
    '::-webkit-scrollbar-button:single-button { display: block; background-color: transparent; border-radius: 4px;' +
      ' background-repeat: no-repeat; background-position: center; background-size: 12px 12px; }',
    '::-webkit-scrollbar-button:single-button:vertical { width: 12px; height: 14px; }',
    '::-webkit-scrollbar-button:single-button:horizontal { width: 14px; height: 12px; }',
    '::-webkit-scrollbar-button:single-button:hover { background-color: rgba(128, 128, 128, 0.12); }',
    ...buttons,
  ].join('\n');
  document.head.appendChild(style);
}

if (isDesktop() && typeof window !== 'undefined') {
  // Other sites are fetched through the host, as a phone would, since many refuse a page's origin.
  installFetchProxy();

  // Links leave for the system browser instead of opening another app window. The web version is
  // in a browser already, where they open in a tab; only files go through the host.
  const web = isWebClient();
  const open = window.open.bind(window);
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    const href = url ? String(url) : '';
    if (!web && /^(https?|mailto):/i.test(href)) {
      void openExternal(href).catch(() => open(href, target, features));
      return null;
    }
    return open(url, target, features);
  }) as typeof window.open;
  const openURL = Linking.openURL.bind(Linking);
  Linking.openURL = async (url: string) => {
    if (web ? /^file:/i.test(url) : /^(https?|mailto|file):/i.test(url)) {
      await openExternal(url);
      return;
    }
    return openURL(url);
  };
}
