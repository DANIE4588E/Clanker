import { callInProgress } from '@/lib/live/microphone';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { speechRuntime } from '@/lib/speech';
import { buildSpeechPrompt } from '@/lib/speech/context';
import { SPEECH_MODELS, modelForLanguage, modelOfferedOn, type SpeechModelId } from '@/lib/speech/models';
import { polishTerms, polishTranscript } from '@/lib/speech/polish';
import { anchorFor, applyDictation, cleanTranscript, joinTranscript } from '@/lib/speech/text';
import { SPEECH_SAMPLE_RATE, type Recorder, type SpeechSlice, type Transcriber } from '@/lib/speech/types';
import { Slicer } from '@/lib/speech/vad';
import { pcmFromBase64 } from '@/lib/speech/wav';
import { useSettings } from './settings';

/** How often the recorder is polled for new PCM. */
const POLL_MS = 200;

export type DictationPhase = 'idle' | 'requesting' | 'recording' | 'finishing' | 'review' | 'error';

export type DictationStart = {
  /** Which composer owns the session (only that one shows the bar). */
  owner: string;
  conversationId?: string | null;
  getText: () => string;
  getSelection: () => { start: number; end: number } | null;
  setText: (text: string) => void;
};

type Session = {
  opts: DictationStart;
  recorder: Recorder;
  transcriber: Transcriber;
  model: SpeechModelId;
  language: string;
  promptOn: boolean;
  polishOn: boolean;
  /** Insert each finished slice while still recording (off: one insert when done). */
  live: boolean;
  slicer: Slicer;
  /** Draft with any selected range removed, and where dictation inserts into it. */
  base: string;
  anchor: number;
  /** Text inserted so far at base/anchor (raw, or the polished version after polish). */
  rendered: string;
  /** Every raw slice transcript, for polish and undo. */
  rawParts: string[];
  /** The whole draft as we last wrote it, to notice edits made by the user mid-dictation. */
  lastEmitted: string;
  /** The draft before dictation started, restored on Cancel. */
  original: string;
  since: number;
  elapsedMs: number;
  aborted: boolean;
  stopping: boolean;
  /** Serial transcription chain; slices arrive in order and are written in order. */
  queue: Promise<void>;
  inflight: number;
  polishController: AbortController | null;
};

let session: Session | null = null;
let reviewSession: { s: Session; raw: string } | null = null;
let lastStart: DictationStart | null = null;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface DictationState {
  phase: DictationPhase;
  owner: string | null;
  level: number;
  elapsedMs: number;
  model: SpeechModelId | null;
  /** Last slice's real-time factor (audio ms / inference ms). */
  rtf: number | null;
  /** Non-fatal notes while recording, or the reason dictation couldn't start. */
  error: string | null;
  /** Slices waiting to be transcribed. */
  busy: boolean;
  polishing: boolean;
  review: { raw: string; polished: string } | null;
  start: (opts: DictationStart) => Promise<void>;
  stop: () => void;
  cancel: () => void;
  dismiss: () => void;
  undoPolish: () => void;
  retry: () => Promise<void>;
  /** A composer going away: finish cleanly and keep the text. */
  release: (owner: string) => void;
}

function emit(s: Session, text: string) {
  s.lastEmitted = text;
  s.opts.setText(text);
}

/** If the user edited the draft mid-dictation, continue appending at its new end. */
function rebase(s: Session) {
  const current = s.opts.getText();
  if (current === s.lastEmitted) return;
  s.base = current;
  s.anchor = current.length;
  s.rendered = '';
}

async function transcribeSlice(s: Session, slice: SpeechSlice) {
  try {
    // Under 100 ms is too short to hold a word.
    if (s.aborted || slice.pcm.length < 1600) return;
    const prompt = s.promptOn ? buildSpeechPrompt({ conversationId: s.opts.conversationId, draft: s.opts.getText() }) : '';
    const res = await s.transcriber.transcribe(slice.pcm, { model: s.model, language: s.language, prompt });
    if (s.aborted) return;
    if (res.ms > 0 && res.audioMs > 0) useDictation.setState({ rtf: res.audioMs / res.ms });
    const text = cleanTranscript(res.text);
    if (!text) return;
    s.rawParts.push(text);
    rebase(s);
    s.rendered = joinTranscript([s.rendered, text]);
    if (s.live) emit(s, applyDictation(s.base, s.anchor, s.rendered));
  } catch (e) {
    if (!s.aborted) useDictation.setState({ error: `Couldn't transcribe a part: ${msg(e)}` });
  } finally {
    s.inflight = Math.max(0, s.inflight - 1);
    if (s.inflight === 0 && session === s) useDictation.setState({ busy: false });
  }
}

function enqueue(s: Session, slice: SpeechSlice) {
  if (s.aborted) return;
  s.inflight++;
  useDictation.setState({ busy: true });
  s.queue = s.queue.then(() => transcribeSlice(s, slice));
}

async function pollLoop(s: Session) {
  while (!s.aborted && session === s) {
    let r;
    try {
      r = await s.recorder.poll(s.since);
    } catch (e) {
      if (s.aborted || session !== s) return;
      s.aborted = true;
      session = null;
      useDictation.setState({ phase: 'error', owner: s.opts.owner, level: 0, error: `Recording stopped: ${msg(e)}`, busy: false });
      void s.recorder.cancel().catch(() => {});
      return;
    }
    if (s.aborted || session !== s) return;
    useDictation.setState({ level: r.level });
    if (r.pcm) {
      const pcm = pcmFromBase64(r.pcm);
      s.since = r.total;
      s.elapsedMs = Math.round((r.total / SPEECH_SAMPLE_RATE) * 1000);
      useDictation.setState({ elapsedMs: s.elapsedMs });
      for (const slice of s.slicer.push(pcm)) enqueue(s, slice);
    }
    if (r.error) useDictation.setState({ error: r.error });
    if (!r.recording) {
      // The recorder ended on its own: the time cap (no error), or a microphone error.
      if (useDictation.getState().phase === 'recording') void finish(s, r.error);
      return;
    }
    await sleep(POLL_MS);
  }
}

async function finish(s: Session, fatal?: string) {
  if (s.aborted || s.stopping || session !== s) return;
  s.stopping = true;
  useDictation.setState({ phase: 'finishing', level: 0, busy: true, polishing: false });
  try {
    await s.recorder.stop();
  } catch {
    // The samples already polled are enough to finish with.
  }
  const tail = s.slicer.flush();
  if (tail) enqueue(s, tail);
  await s.queue;
  if (s.aborted || session !== s) return;
  useDictation.setState({ busy: false });

  const raw = joinTranscript(s.rawParts);
  // Without live insertion, everything is written now, in one go.
  if (!s.live && raw) {
    rebase(s);
    s.rendered = raw;
    emit(s, applyDictation(s.base, s.anchor, raw));
  }
  if (s.polishOn && raw && s.opts.getText() === s.lastEmitted) {
    useDictation.setState({ polishing: true });
    const controller = new AbortController();
    s.polishController = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const terms = polishTerms(s.opts.conversationId, s.opts.getText());
      const polished = await polishTranscript({ conversationId: s.opts.conversationId, raw, terms, signal: controller.signal });
      clearTimeout(timer);
      if (s.aborted || session !== s) return;
      if (s.opts.getText() === s.lastEmitted && polished !== raw) {
        s.rendered = polished;
        emit(s, applyDictation(s.base, s.anchor, polished));
        session = null;
        if (fatal) {
          // The words that arrived were tidied; the error still shows so it isn't lost.
          useDictation.setState({ phase: 'error', owner: s.opts.owner, level: 0, elapsedMs: 0, busy: false, polishing: false, error: fatal });
          return;
        }
        reviewSession = { s, raw };
        useDictation.setState({ phase: 'review', owner: s.opts.owner, polishing: false, review: { raw, polished } });
        return;
      }
    } catch {
      // Polish is a bonus: a failure or timeout leaves the raw transcript, which is always safe.
      clearTimeout(timer);
    }
    useDictation.setState({ polishing: false });
  }
  session = null;
  if (fatal) {
    // Keep the message on the bar (with Try again) instead of going quietly idle.
    useDictation.setState({ phase: 'error', owner: s.opts.owner, level: 0, elapsedMs: 0, busy: false, polishing: false, error: fatal });
    return;
  }
  useDictation.setState({ phase: 'idle', owner: null, level: 0, elapsedMs: 0, busy: false });
}

export const useDictation = create<DictationState>()((set, get) => ({
  phase: 'idle',
  owner: null,
  level: 0,
  elapsedMs: 0,
  model: null,
  rtf: null,
  error: null,
  busy: false,
  polishing: false,
  review: null,

  start: async (opts) => {
    const current = get();
    if (current.phase === 'recording' || current.phase === 'requesting' || current.phase === 'finishing') get().cancel();
    lastStart = opts;
    const base = { owner: opts.owner, level: 0, elapsedMs: 0, rtf: null, error: null, busy: false, polishing: false, review: null };
    if (callInProgress()) {
      set({ ...base, phase: 'error', model: null, error: 'End the voice session before dictating.' });
      return;
    }
    const runtime = speechRuntime();
    if (!runtime) {
      set({ ...base, phase: 'error', model: null, error: "Dictation isn't available in this build." });
      return;
    }
    const voice = useSettings.getState().voice;
    const platform = Platform.OS === 'web' ? 'desktop' : 'phone';
    const model = modelForLanguage(voice.model, voice.language);
    if (!modelOfferedOn(model, platform)) {
      set({ ...base, phase: 'error', model, error: `${SPEECH_MODELS[model].name} isn't available on this ${platform === 'phone' ? 'phone' : 'computer'}. Choose another model in Settings → Voice.` });
      return;
    }
    set({ ...base, phase: 'requesting', model });
    let installed = false;
    try {
      installed = await runtime.transcriber.installed(model);
    } catch {
      installed = false;
    }
    if (get().phase !== 'requesting') return;
    if (!installed) {
      set({ phase: 'error', error: `Download ${SPEECH_MODELS[model].name} in Settings → Voice to start dictating.` });
      return;
    }
    let allowed = false;
    try {
      allowed = await runtime.recorder.permission();
    } catch {
      allowed = false;
    }
    if (get().phase !== 'requesting') return;
    if (!allowed) {
      const error = Platform.OS === 'android'
        ? 'Allow microphone access in Android Settings → Apps → Clanker → Permissions.'
        : 'Microphone permission is needed to dictate.';
      set({ phase: 'error', error });
      return;
    }
    const draft = opts.getText();
    const { base: stripped, anchor } = anchorFor(draft, opts.getSelection());
    const s: Session = {
      opts,
      recorder: runtime.recorder,
      transcriber: runtime.transcriber,
      model,
      language: voice.language,
      promptOn: voice.bias,
      polishOn: voice.polish,
      live: voice.liveInsert,
      slicer: new Slicer(),
      base: stripped,
      anchor,
      rendered: '',
      rawParts: [],
      lastEmitted: draft,
      original: draft,
      since: 0,
      elapsedMs: 0,
      aborted: false,
      stopping: false,
      queue: Promise.resolve(),
      inflight: 0,
      polishController: null,
    };
    session = s;
    try {
      await runtime.recorder.start();
    } catch (e) {
      session = null;
      set({ phase: 'error', error: msg(e) });
      return;
    }
    if (session !== s) return;
    // Load the model while the first words are spoken. If this fails, the first slice reports it.
    void runtime.transcriber.prepare?.(model).catch(() => {});
    // A selected range was removed: show the draft without it while dictation takes its place.
    if (stripped !== draft) emit(s, stripped);
    set({ phase: 'recording' });
    void pollLoop(s);
  },

  stop: () => {
    const s = session;
    if (!s) return;
    if (get().phase === 'requesting') {
      get().cancel();
      return;
    }
    if (s.stopping) return;
    void finish(s);
  },

  cancel: () => {
    const s = session;
    session = null;
    reviewSession = null;
    if (s) {
      s.aborted = true;
      s.polishController?.abort();
      void s.recorder.cancel().catch(() => {});
      if (s.opts.getText() !== s.original) {
        s.lastEmitted = s.original;
        s.opts.setText(s.original);
      }
    }
    set({ phase: 'idle', owner: null, level: 0, elapsedMs: 0, busy: false, polishing: false, error: null, review: null });
  },

  dismiss: () => {
    const phase = get().phase;
    if (phase === 'review') {
      reviewSession = null;
      set({ phase: 'idle', owner: null, review: null });
    } else if (phase === 'error') {
      set({ phase: 'idle', owner: null, error: null });
    }
  },

  undoPolish: () => {
    const r = reviewSession;
    reviewSession = null;
    if (r) {
      if (r.s.opts.getText() === r.s.lastEmitted) emit(r.s, applyDictation(r.s.base, r.s.anchor, r.raw));
      else if (r.s.opts.getText() === applyDictation(r.s.base, r.s.anchor, r.s.rendered)) {
        // Nothing changed since polish: restore the raw transcript.
        emit(r.s, applyDictation(r.s.base, r.s.anchor, r.raw));
      }
    }
    set({ phase: 'idle', owner: null, review: null });
  },

  retry: async () => {
    const opts = lastStart;
    if (opts) await get().start(opts);
  },

  release: (owner) => {
    const s = session;
    if (s && s.opts.owner === owner) {
      if (get().phase === 'recording') void finish(s);
      else if (get().phase === 'requesting') get().cancel();
    }
    if (get().owner === owner && (get().phase === 'review' || get().phase === 'error')) {
      set({ phase: 'idle', owner: null, review: null, error: null });
    }
  },
}));
