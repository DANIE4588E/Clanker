import { isDesktop, localJson, LocalError } from '@/platform/desktop';
import type { ComputerActResult, ComputerAction, ComputerEvent, ComputerObservation, ComputerState, OrbCommand, OrbState, OrbUi } from './types';

/** Host computer endpoints (desktop/host/src/computer.rs) over the local API. */

export const computerHostAvailable = () => isDesktop();

export type HostComputerStatus = {
  supported: boolean;
  platform: string;
  armed: boolean;
  /** macOS only: whether Clanker may click, type and read other apps' controls. */
  accessibility?: boolean;
  /** macOS only: whether Clanker may see the screen. */
  screenRecording?: boolean;
};

export const hostComputerStatus = () => localJson<HostComputerStatus>('/local/computer/status', undefined, 'GET');

export type ComputerPermission = 'accessibility' | 'screen_recording';

/** Opens the macOS System Settings pane for a permission computer use needs. */
export const openComputerPermission = (kind: ComputerPermission) =>
  localJson<{ ok: true }>('/local/computer/permission/open', { kind });

/** Whether this build can control the computer (the desktop app on a supported OS). */
export async function computerSupported(): Promise<boolean> {
  if (!isDesktop()) return false;
  try {
    const status = await hostComputerStatus();
    return !!status.supported;
  } catch {
    return false;
  }
}

export type HostWindow = { windowId: number; title: string; process: string; pid: number; x: number; y: number; width: number; height: number };

export const hostComputerWindows = () => localJson<{ windows: HostWindow[] }>('/local/computer/windows', undefined, 'GET');

export const hostComputerSession = (armed: boolean) => localJson<{ ok: true; since?: number }>('/local/computer/session', { armed });

export type HostObserveOpts = { screenshot?: boolean; maxEdge?: number; quality?: number; /** After an action: skip listing the window. */ light?: boolean };

export const hostComputerObserve = (opts: HostObserveOpts = {}) =>
  localJson<ComputerObservation>('/local/computer/observe', {
    screenshot: !!opts.screenshot,
    maxEdge: opts.maxEdge ?? 1280,
    quality: opts.quality ?? 70,
  });

export type HostFrame = { seq: number; jpeg: string; width: number; height: number; originX: number; originY: number; screenWidth: number; screenHeight: number; scale: number; stopRequested: boolean; takeover: boolean };

/** Screenshot only (no element listing): the fast path for live mode's frame stream. */
export const hostComputerFrame = (maxEdge = 1024, quality = 60) => localJson<HostFrame>('/local/computer/frame', { maxEdge, quality });

export const hostComputerAct = (action: ComputerAction, observe?: HostObserveOpts) =>
  localJson<ComputerActResult>('/local/computer/act', {
    action,
    observe: { screenshot: !!observe?.screenshot, maxEdge: observe?.maxEdge ?? 1280, quality: observe?.quality ?? 70, light: !!observe?.light },
  });

export const hostComputerCaption = (text: string) => localJson<{ ok: true }>('/local/computer/caption', { text });

export const hostComputerStop = () => localJson<{ ok: true }>('/local/computer/stop', {});

export const hostComputerResume = () => localJson<{ ok: true }>('/local/computer/resume', {});

/** The session's state; `frames: false` leaves out the last screenshot (the overlay doesn't show it). */
export const hostComputerState = (frameSince = 0, frames = true) =>
  localJson<ComputerState>(`/local/computer/state?frameSince=${frameSince}${frames ? '' : '&noFrame=true'}`, undefined, 'GET');

export const hostComputerEvents = (since: number, waitMs = 20_000) =>
  localJson<{ events: ComputerEvent[]; next: number }>(`/local/computer/events?since=${since}&wait=${waitMs}`, undefined, 'GET');

/** The orb's poll (no frames). */
export const hostComputerOrb = () => localJson<OrbState>('/local/computer/orb', undefined, 'GET');

/** Publishes what the orb shows; the host clears it when the session ends. */
export const hostComputerUi = (ui: OrbUi) => localJson<{ ok: true }>('/local/computer/ui', ui);

/** Sends an orb command to the driving page (it arrives as a `command` event). */
export const hostComputerCommand = (command: OrbCommand) => localJson<{ ok: true }>('/local/computer/command', command);

export function computerErrorText(e: unknown) {
  if (e instanceof LocalError) return e.message;
  return e instanceof Error ? e.message : String(e);
}
