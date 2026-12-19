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
 * Minimize only the main window, keeping its taskbar button (Dock icon on macOS) available for a
 * quick return.
 */
export async function hideMainForRun(hide: boolean) {
  if (!hasTauri()) return;
  const cmd = hide ? 'computer_minimize_main' : 'computer_show_main';
  await invoke(cmd).catch(() => {});
}

// ---- The orb (desktop/app/src/overlay.rs) -------------------------------------------------------

let orbOn = false;

/** Whether the orb is on screen, so questions go to it instead of bringing Clanker's window back. */
export const orbShowing = () => orbOn;

/** Shows the session's orb at the top left of the screen (or where it was last dragged). */
export async function showOrb() {
  if (!hasTauri()) return;
  orbOn = true;
  try {
    await invoke('orb_show');
  } catch {
    orbOn = false;
  }
}

export async function hideOrb() {
  if (!hasTauri() || !orbOn) return;
  orbOn = false;
  await invoke('orb_hide').catch(() => {});
}
