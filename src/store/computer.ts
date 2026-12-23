import { create } from 'zustand';
import * as host from '@/lib/computer/host';
import { handleOrbCommand, startOrb, stopOrb } from '@/lib/computer/orb';
import { hideMainForRun, hideOrb, hideOverlay, orbShowing, showOrb, syncOverlay } from '@/lib/computer/overlay';
import { evaluate } from '@/lib/computer/policy';
import { describeAction, type ComputerAction, type ComputerEvent, type ComputerObservation } from '@/lib/computer/types';
import { NOT_GIVEN, givenByUser } from '@/lib/credentials';
import { uid } from '@/lib/storage';
import { isDesktop } from '@/platform/desktop';
import { askEverywhere } from '@/store/asks';
import { useSettings } from '@/store/settings';

/**
 * The computer-use session: one at a time, shared by the tool loop (`shell`) and live mode. It owns
 * the host session, the event loop (stop, takeover, captions, the orb's commands), the safety gate
 * and the action log. The orb stays on screen independently of the main window.
 */

export type ActionRecord = { at: number; status: string; kind: string; blocked?: boolean };
export type ComputerPhase = 'idle' | 'starting' | 'running' | 'awaiting_user' | 'paused_takeover' | 'stopped';
/** `shell`: the chat's tool loop; `live`: a realtime voice model; `voice`: the orb's dictation into the chat (lib/computer/voice). */
export type ComputerDriver = 'shell' | 'live' | 'voice';

interface ComputerSessionState {
  phase: ComputerPhase;
  driver: ComputerDriver;
  conversationId: string | null;
  sessionId: string | null;
  startedAt: number;
  caption: string;
  observation: ComputerObservation | null;
  actions: ActionRecord[];
  allowedKeys: Set<string>;
  stopReason: string | null;
  begin(conversationId: string | null, driver?: ComputerDriver): Promise<void>;
  end(): Promise<void>;
  stop(reason?: string): Promise<void>;
  resume(): Promise<void>;
  note(text: string): void;
  pushRecord(record: ActionRecord): void;
  observe(screenshot?: boolean, opts?: { conversationId?: string | null; driver?: ComputerDriver }): Promise<ComputerObservation>;
  /** `light`: more actions follow, so only the window and focus are read back, and the last listing stays. */
  run(action: ComputerAction, opts?: { screenshot?: boolean; light?: boolean; conversationId?: string | null; driver?: ComputerDriver }): Promise<{ status: string; observation: ComputerObservation }>;
}

let eventGen = 0;
let lastEventSeq = 0;
let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
let hidMain = false;
let marksTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Puts the marks overlay over the screen for as long as the marks last (computer_annotate). It is
 * a see-through window over the whole monitor, so it is only up while it has something to draw.
 */
function showMarks(action: Extract<ComputerAction, { kind: 'annotate' }>, screen: ComputerObservation['screen']) {
  void syncOverlay(screen);
  const ms = Math.max(...action.marks.map((m) => Math.min(60_000, Math.max(500, m.durationMs ?? 5000))), 500);
  if (marksTimer) clearTimeout(marksTimer);
  marksTimer = setTimeout(() => {
    marksTimer = null;
    void hideOverlay();
  }, ms + 400);
}

function restoreMain() {
  if (!hidMain) return;
  hidMain = false;
  void hideMainForRun(false);
}

/** Takes the session's things off screen: the orb, the overlay, and Clanker's window back. */
function clearScreen() {
  if (marksTimer) clearTimeout(marksTimer);
  marksTimer = null;
  stopOrb();
  void hideOrb();
  void hideOverlay();
  restoreMain();
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function clearDeadline() {
  if (deadlineTimer) clearTimeout(deadlineTimer);
  deadlineTimer = null;
}

const pauseMessage = 'Paused. Choose Resume in Clanker to continue. Esc Esc stops the session.';

function resumed() {
  // Input during the pause can change both the foreground app and every element number.
  useComputerSession.setState({ phase: 'running', caption: 'Resumed.', observation: null });
}

async function eventLoop(gen: number) {
  while (gen === eventGen) {
    let res: { events: ComputerEvent[]; next: number };
    try {
      res = await host.hostComputerEvents(lastEventSeq, 20_000);
    } catch {
      if (gen !== eventGen) return;
      await sleep(800);
      continue;
    }
    if (gen !== eventGen) return;
    lastEventSeq = Math.max(lastEventSeq, res.next);
    for (const ev of res.events) {
      if (gen !== eventGen) return;
      const st = useComputerSession.getState();
      if (ev.kind === 'stop') {
        await st.stop(st.stopReason ?? 'Stopped by the user (Stop button or Esc Esc).');
        return;
      }
      if (ev.kind === 'takeover' && (st.phase === 'running' || st.phase === 'awaiting_user')) {
        useComputerSession.setState({ phase: 'paused_takeover', caption: pauseMessage });
      } else if (ev.kind === 'resume' && st.phase === 'paused_takeover') {
        resumed();
      } else if (ev.kind === 'caption' && ev.data?.text && st.phase === 'running') {
        useComputerSession.setState({ caption: ev.data.text });
      } else if (ev.kind === 'command' && ev.data) {
        handleOrbCommand(ev.data);
      }
    }
  }
}

export const useComputerSession = create<ComputerSessionState>()((set, get) => ({
  phase: 'idle',
  driver: 'shell',
  conversationId: null,
  sessionId: null,
  startedAt: 0,
  caption: '',
  observation: null,
  actions: [],
  allowedKeys: new Set<string>(),
  stopReason: null,

  begin: async (conversationId, driver = 'shell') => {
    const settings = useSettings.getState().computer;
    if (settings.mode === 'off') throw new Error('Computer use is off. Turn it on in Settings → Computer.');
    if (!isDesktop()) throw new Error('Computer use needs the Clanker desktop app.');
    if (get().phase !== 'idle' && get().phase !== 'stopped') return;
    set({
      phase: 'starting',
      driver,
      conversationId: conversationId ?? null,
      sessionId: uid(),
      startedAt: Date.now(),
      caption: 'Starting…',
      observation: null,
      actions: [],
      allowedKeys: new Set<string>(),
      stopReason: null,
    });
    try {
      const armed = await host.hostComputerSession(true);
      lastEventSeq = armed.since ?? (await host.hostComputerEvents(0, 0)).next;
    } catch (e) {
      set({ phase: 'idle', sessionId: null, caption: '', stopReason: host.computerErrorText(e) });
      throw new Error(host.computerErrorText(e));
    }
    const gen = ++eventGen;
    set({ phase: 'running' });
    void eventLoop(gen);
    startOrb();
    await showOrb();
    // Keep the main controls available if the orb could not open or the session already ended.
    if (eventGen !== gen) return;
    if (settings.minimize && orbShowing()) {
      hidMain = true;
      await hideMainForRun(true);
      // Give the system a moment to activate the window behind Clanker, so the first observation
      // (and the overlay's screen) is the window the task is really about, not Clanker itself.
      await sleep(350);
      if (eventGen !== gen) return;
    }
    clearDeadline();
    const minutes = Math.max(1, settings.limitMinutes);
    deadlineTimer = setTimeout(() => {
      if (eventGen === gen && useComputerSession.getState().phase !== 'idle') {
        void useComputerSession.getState().stop(`Stopped itself after ${minutes} minutes.`);
      }
    }, minutes * 60_000);
  },

  end: async () => {
    eventGen++;
    clearDeadline();
    try {
      await host.hostComputerSession(false);
    } catch {
      // The host may already be gone; nothing else to clean up.
    }
    clearScreen();
    set({ phase: 'idle', sessionId: null, caption: '', observation: null, actions: [], allowedKeys: new Set<string>(), stopReason: null });
  },

  stop: async (reason = 'Stopped by the user.') => {
    if (get().phase === 'idle') return;
    eventGen++;
    clearDeadline();
    try {
      await host.hostComputerStop();
      await host.hostComputerSession(false);
    } catch {
      // Keep the local state consistent even if the host isn't answering.
    }
    clearScreen();
    set({ phase: 'stopped', stopReason: reason, caption: reason });
  },

  resume: async () => {
    if (get().phase !== 'paused_takeover') return;
    const id = get().sessionId;
    try {
      await host.hostComputerResume();
      if (get().sessionId === id && get().phase === 'paused_takeover') resumed();
    } catch (e) {
      if (get().sessionId === id && get().phase === 'paused_takeover') set({ caption: host.computerErrorText(e) });
    }
  },

  note: (text) => {
    set({ caption: text });
    if (isDesktop()) void host.hostComputerCaption(text).catch(() => {});
  },

  pushRecord: (record) => set({ actions: [...get().actions, record].slice(-120) }),

  observe: async (screenshot = false, opts) => {
    if (get().phase === 'idle') await get().begin(opts?.conversationId ?? null, opts?.driver ?? 'shell');
    const { phase, sessionId } = get();
    if (phase === 'stopped') throw new Error(get().stopReason ?? 'Stopped by the user.');
    let obs: ComputerObservation;
    try {
      obs = await host.hostComputerObserve({ screenshot });
    } catch (e) {
      throw new Error(host.computerErrorText(e));
    }
    if (get().sessionId !== sessionId || get().phase === 'stopped') throw new Error('Computer session ended.');
    if (obs.takeover || get().phase === 'paused_takeover') {
      set({ phase: 'paused_takeover', observation: obs, caption: pauseMessage });
    } else set({ observation: obs, caption: `Looking at ${obs.app.title || obs.app.process || 'the screen'}` });
    if (obs.stopRequested) await get().stop('Stopped by the user (Stop button or Esc Esc).');
    return obs;
  },

  run: async (action, opts) => {
    if (get().phase === 'idle') await get().begin(opts?.conversationId ?? null, opts?.driver ?? 'shell');
    const before = get();
    if (before.phase === 'stopped') throw new Error(before.stopReason ?? 'Stopped by the user.');
    if (before.phase === 'paused_takeover') throw new Error(pauseMessage);
    if (before.phase !== 'running') throw new Error('Wait for the current computer action to finish.');
    if (!before.observation && !['open_app', 'focus', 'wait', 'annotate'].includes(action.kind)) {
      throw new Error('Observe the screen first. Use the new listing for input.');
    }
    const settings = useSettings.getState().computer;
    const obs = before.observation;
    const gate = evaluate(action, obs, { mode: settings.mode, allowedKeys: before.allowedKeys });
    if (gate.verdict === 'block') {
      get().pushRecord({ at: Date.now(), status: gate.reason, kind: action.kind, blocked: true });
      throw new Error(`Not done: ${gate.reason}`);
    }
    if (gate.verdict === 'confirm') {
      const previous = get().phase;
      // The question shows in the orb, which opens for it; without the orb it is only in
      // Clanker's window, so that comes back.
      if (!orbShowing()) restoreMain();
      const summary = describeAction(action, obs);
      set({ phase: 'awaiting_user', caption: `Waiting for you: ${summary}` });
      if (isDesktop()) void host.hostComputerCaption(`Waiting for you: ${summary}`).catch(() => {});
      const answer = await askEverywhere({
        source: 'computer',
        title: 'Allow this computer action?',
        message: `${gate.reason}\n\n${summary}${obs?.app.title ? `\nIn: ${obs.app.title}` : ''}`,
        choices: [
          { label: 'Allow', icon: 'check', value: 'yes' },
          { label: 'Allow for this session', icon: 'check-circle', value: 'always' },
          { label: "Don't allow", icon: 'x', value: 'no' },
        ],
      });
      if (get().sessionId !== before.sessionId || get().phase !== 'awaiting_user') {
        throw new Error('Computer control changed while waiting. Observe again before continuing.');
      }
      set({ phase: previous });
      if (answer !== 'yes' && answer !== 'always') {
        get().pushRecord({ at: Date.now(), status: `You declined: ${summary}`, kind: action.kind, blocked: true });
        throw new Error("The user didn't allow that action. Ask them what they would prefer, or do something else.");
      }
      if (answer === 'always') set({ allowedKeys: new Set([...get().allowedKeys, gate.key]) });
    }
    // A password field: only what the user handed over goes in, and the value stays off the captions.
    const secretField = action.kind === 'type' && !!obs?.focused?.isPassword;
    if (secretField && action.kind === 'type' && !givenByUser(opts?.conversationId ?? before.conversationId, action.text)) {
      get().pushRecord({ at: Date.now(), status: NOT_GIVEN, kind: action.kind, blocked: true });
      throw new Error(NOT_GIVEN);
    }
    const sent: ComputerAction = secretField && action.kind === 'type' && !action.secret ? { ...action, secret: true } : action;
    // The host says so too once it's rebuilt; until then the text it returns is kept out of here.
    const said = (raw: string) => (secretField ? 'Typed the password or code.' : raw);
    try {
      const res = await host.hostComputerAct(sent, { screenshot: !!opts?.screenshot, light: !!opts?.light });
      const st = get();
      if (st.sessionId !== before.sessionId || st.phase === 'stopped') throw new Error('Computer session ended.');
      const status = said(res.status);
      // A glance has no listing: the last one still numbers this window's elements, but no other's.
      const seen: ComputerObservation =
        res.observation.light && obs?.app.windowId === res.observation.app.windowId
          ? { ...res.observation, listing: obs.listing, elements: obs.elements }
          : res.observation;
      if (res.observation.takeover || st.phase === 'paused_takeover') {
        set({ phase: 'paused_takeover', observation: seen, caption: pauseMessage });
      } else set({ caption: status, observation: seen });
      if (action.kind === 'annotate') showMarks(action, res.observation.screen);
      st.pushRecord({ at: Date.now(), status, kind: action.kind });
      if (res.observation.stopRequested) await st.stop('Stopped by the user (Stop button or Esc Esc).');
      return { status, observation: seen };
    } catch (e) {
      const message = host.computerErrorText(e);
      get().pushRecord({ at: Date.now(), status: message, kind: action.kind, blocked: true });
      throw new Error(message);
    }
  },
}));
