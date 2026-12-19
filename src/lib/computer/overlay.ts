import { hasTauri, invoke } from '@/platform/tauri';
import type { MonitorInfo } from './types';

/** Shows/hides the desktop overlay windows (see desktop/app/src/overlay.rs). Desktop app only. */

export const overlayAvailable = () => hasTauri();

let shownKey: string | null = null;

const logical = (monitor: MonitorInfo) => {
  const s = monitor.scale || 1;
  return { x: monitor.x / s, y: monitor.y / s, width: monitor.width / s, height: monitor.height / s };
};

/** Places the overlay over the monitor in use; does nothing when it is already there. */
export async function syncOverlay(monitor: MonitorInfo | null | undefined) {
  if (!hasTauri() || !monitor) return;
  const box = logical(monitor);
  const key = `${Math.round(box.x)}:${Math.round(box.y)}:${Math.round(box.width)}:${Math.round(box.height)}`;
  try {
    if (shownKey === null) await invoke('overlay_show', box);
    else if (shownKey !== key) await invoke('overlay_move', box);
    shownKey = key;
  } catch {
    // Overlay is best effort: the run works without it.
  }
}

export async function hideOverlay() {
  if (!hasTauri() || shownKey === null) {
    shownKey = null;
    return;
  }
  shownKey = null;
  await invoke('overlay_hide').catch(() => {});
}

/**
 * Moves the main Clanker window out of the way around a run ("Hide Clanker while working").
 * It minimizes (the taskbar or Dock button stays, one click restores it) rather than hiding to the tray.
 */
export async function hideMainForRun(hide: boolean) {
  if (!hasTauri()) return;
  await invoke(hide ? 'computer_minimize_main' : 'computer_show_main').catch(() => {});
}
