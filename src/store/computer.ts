import { create } from 'zustand';
import * as host from '@/lib/computer/host';
import { hideMainForRun, hideOverlay, syncOverlay } from '@/lib/computer/overlay';
import { evaluate } from '@/lib/computer/policy';
import { describeAction, type ComputerAction, type ComputerEvent, type ComputerObservation } from '@/lib/computer/types';
import { uid } from '@/lib/storage';
import { isDesktop } from '@/platform/desktop';
import { askEverywhere } from '@/store/asks';
import { useSettings } from '@/store/settings';

/**
 * The computer-use session: one at a time, shared by the tool loop (`shell`) and live mode. It owns
 * the host session, the event loop (stop, takeover, captions), the safety gate and the action log.
 */

export type ActionRecord = { at: number; status: string; kind: string; blocked?: boolean };
export type ComputerPhase = 'idle' | 'starting' | 'running' | 'awaiting_user' | 'paused_takeover' | 'stopped';
export type ComputerDriver = 'shell' | 'live';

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
  run(action: ComputerAction, opts?: { screenshot?: boolean; conversationId?: string | null; driver?: ComputerDriver }): Promise<{ status: string; observation: ComputerObservation }>;
}

let eventGen = 0;
let lastEventSeq = 0;
let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
let hidMain = false;

function restoreMain() {
  if (!hidMain) return;
  hidMain = false;
  void hideMainForRun(false);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function clearDeadline() {
  if (deadlineTimer) clearTimeout(deadlineTimer);
  deadlineTimer = null;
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
      if (ev.kind === 'takeover' && st.phase === 'running') {
        useComputerSession.setState({ phase: 'paused_takeover', caption: 'Paused: you took the mouse or keyboard. Resume when ready.' });
      } else if (ev.kind === 'resume' && st.phase === 'paused_takeover') {
        useComputerSession.setState({ phase: 'running' });
      } else if (ev.kind === 'caption' && ev.data?.text && st.phase !== 'awaiting_user') {
        useComputerSession.setState({ caption: ev.data.text });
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
      await host.hostComputerSession(true);
      // Read the event log's newest sequence number and ignore anything older (earlier sessions).
      const latest = await host.hostComputerEvents(0, 0);
      lastEventSeq = latest.next;
    } catch (e) {
      set({ phase: 'idle', sessionId: null, caption: '', stopReason: host.computerErrorText(e) });
      throw new Error(host.computerErrorText(e));
    }
    const gen = ++eventGen;
    set({ phase: 'running' });
    void eventLoop(gen);
    if (settings.minimize) {
      hidMain = true;
      await hideMainForRun(true);
      // Give the system a moment to activate the window behind Clanker, so the first observation
      // (and the overlay's screen) is the window the task is really about, not Clanker itself.
      await sleep(350);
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
    void hideOverlay();
    restoreMain();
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
    void hideOverlay();
    restoreMain();
    set({ phase: 'stopped', stopReason: reason, caption: reason });
  },

  resume: async () => {
    if (get().phase !== 'paused_takeover') return;
    try {
      await host.hostComputerResume();
    } catch {
      // Resume locally anyway; the next action will report any host problem.
    }
    set({ phase: 'running', caption: 'Resumed.' });
  },

  note: (text) => {
    set({ caption: text });
    if (isDesktop()) void host.hostComputerCaption(text).catch(() => {});
  },

  pushRecord: (record) => set({ actions: [...get().actions, record].slice(-120) }),

  observe: async (screenshot = false, opts) => {
    if (get().phase === 'idle') await get().begin(opts?.conversationId ?? null, opts?.driver ?? 'shell');
    const phase = get().phase;
    if (phase === 'stopped') throw new Error(get().stopReason ?? 'Stopped by the user.');
    let obs: ComputerObservation;
    try {
      obs = await host.hostComputerObserve({ screenshot });
    } catch (e) {
      throw new Error(host.computerErrorText(e));
    }
    set({ observation: obs, caption: `Looking at ${obs.app.title || obs.app.process || 'the screen'}` });
    void syncOverlay(obs.screen);
    if (obs.stopRequested) await get().stop('Stopped by the user (Stop button or Esc Esc).');
    return obs;
  },

  run: async (action, opts) => {
    if (get().phase === 'idle') await get().begin(opts?.conversationId ?? null, opts?.driver ?? 'shell');
    const before = get();
    if (before.phase === 'stopped') throw new Error(before.stopReason ?? 'Stopped by the user.');
    if (before.phase === 'paused_takeover') throw new Error('The user took over the mouse or keyboard. Wait for them to resume (or stop).');
    const settings = useSettings.getState().computer;
    const obs = before.observation;
    const gate = evaluate(action, obs, { mode: settings.mode, allowedKeys: before.allowedKeys });
    if (gate.verdict === 'block') {
      get().pushRecord({ at: Date.now(), status: gate.reason, kind: action.kind, blocked: true });
      throw new Error(`Not done: ${gate.reason}`);
    }
    if (gate.verdict === 'confirm') {
      const previous = get().phase;
      // The confirmation card lives in Clanker's window: bring it back before asking.
      restoreMain();
      const summary = describeAction(action, obs);
      set({ phase: 'awaiting_user', caption: `Waiting for you: ${summary}` });
      if (isDesktop()) void host.hostComputerCaption(`Waiting for you: ${summary}`).catch(() => {});
      const answer = await askEverywhere({
        title: 'Allow this computer action?',
        message: `${gate.reason}\n\n${summary}${obs?.app.title ? `\nIn: ${obs.app.title}` : ''}`,
        choices: [
          { label: 'Allow', icon: 'check', value: 'yes' },
          { label: 'Allow for this session', icon: 'check-circle', value: 'always' },
          { label: "Don't allow", icon: 'x', value: 'no' },
        ],
      });
      if (get().phase === 'awaiting_user') set({ phase: previous === 'starting' ? 'running' : previous });
      if (answer !== 'yes' && answer !== 'always') {
        get().pushRecord({ at: Date.now(), status: `You declined: ${summary}`, kind: action.kind, blocked: true });
        throw new Error("The user didn't allow that action. Ask them what they would prefer, or do something else.");
      }
      if (answer === 'always') set({ allowedKeys: new Set([...get().allowedKeys, gate.key]) });
    }
    try {
      const res = await host.hostComputerAct(action, { screenshot: !!opts?.screenshot });
      const st = get();
      set({ caption: res.status, observation: res.observation });
      void syncOverlay(res.observation.screen);
      st.pushRecord({ at: Date.now(), status: res.status, kind: action.kind });
      if (res.observation.stopRequested) await st.stop('Stopped by the user (Stop button or Esc Esc).');
      return res;
    } catch (e) {
      const message = host.computerErrorText(e);
      get().pushRecord({ at: Date.now(), status: message, kind: action.kind, blocked: true });
      throw new Error(message);
    }
  },
}));
