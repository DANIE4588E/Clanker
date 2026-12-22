import { AppState } from 'react-native';

/** Longest wait for a frame, should the page be hidden or the app left just as it starts. */
const FRAME_WAIT_MS = 100;

/**
 * Resolves once what was just put in the stores has had time to reach the screen, for work that then
 * holds the JS thread: two frames, as a list may lay out a new row before it shows it. Nothing is
 * drawn while the app isn't in front, so then it resolves at once.
 */
export function painted(): Promise<void> {
  if (AppState.currentState !== 'active' || typeof requestAnimationFrame !== 'function') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, FRAME_WAIT_MS);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timer);
        // After the frame is drawn, rather than just before.
        setTimeout(resolve, 0);
      })
    );
  });
}
