import { stopStreaming, submitMessage } from '@/lib/chat';
import { orbMuted, orbSignal } from '@/lib/computer/orb';
import { isDesktop } from '@/platform/desktop';
import { speechRuntime } from '@/lib/speech';
import { buildSpeechPrompt } from '@/lib/speech/context';
import { SPEECH_MODELS, modelForLanguage, modelOfferedOn } from '@/lib/speech/models';
import { cleanTranscript } from '@/lib/speech/text';
import { SPEECH_SAMPLE_RATE, type SpeechSlice } from '@/lib/speech/types';
import { rmsLevel, Slicer } from '@/lib/speech/vad';
import { pcmFromBase64, wavBase64 } from '@/lib/speech/wav';
import { useAsks } from '@/store/asks';
import { isWorking, messageText, useChats } from '@/store/chats';
import { useComputerSession } from '@/store/computer';
import { useSettings } from '@/store/settings';
import { useUI } from '@/store/ui';

/**
 * Voice computer use without a realtime model: the orb listens, the on-device dictation model
 * (Settings → Voice) writes down each thing the user says, and it goes to the chat's own model as a
 * `/computeruse` task, which works the computer with the computer_* tools. Said while a reply runs,
 * it goes as a plain message (an answer to the model's question, or a follow-up for it). Nothing is
 * spoken back: the orb shows the reply's latest words, and the whole exchange is in the chat.
 */

const POLL_MS = 150;
/** Microphone level above which the orb shows the user talking. */
const VOICE_LEVEL = 0.02;
const VOICE_HOLD_MS = 500;
/** Frames (50 ms) at speech level a slice needs to be worth transcribing. */
const MIN_VOICED_FRAMES = 5;
const FRAME = Math.round(SPEECH_SAMPLE_RATE * 0.05);
const SPEECH_THRESHOLD = 0.015;

/** What Whisper tends to write for silence or noise. */
const NOISE = /^(?:\[[^\]]*\]|\([^)]*\)|thank you\.?|thanks for watching!?|you\.?|bye\.?|\.+)$/i;
const YES = /^(?:yes|yeah|yep|allow|allow it|ok(?:ay)?|sure|go ahead|do it|confirm)[.!]?$/i;
const NO = /^(?:no|nope|don'?t|do not|deny|cancel|stop)[.!]?$/i;

export type VoiceSession = { ended: Promise<string>; conversationId: () => string | null };

function voicedFrames(pcm: Int16Array) {
  let n = 0;
  for (let i = 0; i + FRAME <= pcm.length; i += FRAME) if (rmsLevel(pcm, i, i + FRAME) >= SPEECH_THRESHOLD) n++;
  return n;
}

/** Drops the quiet before the first word (the slicer keeps it), leaving a little lead-in. */
function trimLeading(pcm: Int16Array) {
  for (let i = 0; i + FRAME <= pcm.length; i += FRAME) {
    if (rmsLevel(pcm, i, i + FRAME) >= SPEECH_THRESHOLD) return pcm.slice(Math.max(0, i - FRAME * 4));
  }
  return pcm;
}

export async function startVoiceSession(opts: { conversationId: string | null; signal: AbortSignal }): Promise<VoiceSession> {
  const settings = useSettings.getState();
  if (settings.computer.mode === 'off') throw new Error('Computer use is off. Turn it on in Settings → Computer.');
  if (!isDesktop()) throw new Error('Computer use needs the Clanker desktop app.');
  const phase = useComputerSession.getState().phase;
  if (phase !== 'idle' && phase !== 'stopped') throw new Error('A computer session is already running. Stop it first.');
  const runtime = speechRuntime();
  if (!runtime) throw new Error("Voice input isn't available in this build.");
  const voice = settings.voice;
  const model = modelForLanguage(voice.model, voice.language);
  if (!modelOfferedOn(model, 'desktop')) throw new Error(`${SPEECH_MODELS[model].name} isn't available on this computer. Choose another model in Settings → Voice.`);
  if (!(await runtime.transcriber.installed(model).catch(() => false))) {
    throw new Error(`Download ${SPEECH_MODELS[model].name} in Settings → Voice first: it writes down what you say.`);
  }
  if (!(await runtime.recorder.permission().catch(() => false))) throw new Error('Microphone permission is needed to talk to Clanker.');

  let chatId = opts.conversationId;
  let finished = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveEnded: (reason: string) => void = () => {};
  const ended = new Promise<string>((resolve) => {
    resolveEnded = resolve;
  });
  const store = () => useComputerSession.getState();
  let unsubscribeChat: (() => void) | null = null;

  const finish = async (reason: string) => {
    if (finished) return;
    finished = true;
    if (pollTimer) clearTimeout(pollTimer);
    unsubscribeChat?.();
    await runtime.recorder.cancel().catch(() => {});
    // Stopping the session stops the task too: a reply still running would only hit "stopped".
    const chat = chatId ? useChats.getState().conversations[chatId] : undefined;
    if (chatId && chat && isWorking(chat)) {
      try {
        stopStreaming(chatId);
      } catch {
        // Already over.
      }
    }
    await store()
      .end()
      .catch(() => {});
    resolveEnded(reason);
  };

  await store().begin(chatId, 'voice');
  orbSignal({ connecting: true });

  // The reply's progress and latest words, for the orb.
  let lastSaid = '';
  let saidAt = 0;
  const watchChat = () => {
    if (!chatId) return;
    const chat = useChats.getState().conversations[chatId];
    if (!chat) return;
    const working = isWorking(chat);
    const last = [...chat.messages].reverse().find((m) => m.role === 'assistant');
    const said = last ? messageText(last).replace(/\s+/g, ' ').trim().slice(-200) : '';
    // Throttled: the text changes with every token.
    const now = Date.now();
    if (said !== lastSaid && (now - saidAt > 400 || !working)) {
      lastSaid = said;
      saidAt = now;
      orbSignal({ said });
    }
    orbSignal({ acting: working });
  };
  unsubscribeChat = useChats.subscribe(watchChat);

  // Transcribe and send, one phrase at a time and in order.
  let chain: Promise<void> = Promise.resolve();
  let transcribing = 0;
  const handleSlice = (slice: SpeechSlice) => {
    if (voicedFrames(slice.pcm) < MIN_VOICED_FRAMES) return;
    transcribing++;
    orbSignal({ thinking: true });
    chain = chain.then(async () => {
      try {
        if (finished) return;
        const prompt = voice.bias ? buildSpeechPrompt({ conversationId: chatId, draft: '' }) : '';
        const res = await runtime.transcriber.transcribe(wavBase64(trimLeading(slice.pcm)), { model, language: voice.language, prompt });
        if (finished) return;
        const text = cleanTranscript(res.text).trim();
        if (!text || NOISE.test(text)) return;
        orbSignal({ heard: text.slice(-200) });
        deliver(text);
      } catch (e) {
        if (!finished) store().note(`Couldn't hear that: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        transcribing--;
        if (transcribing === 0) orbSignal({ thinking: false });
      }
    });
  };

  const deliver = (text: string) => {
    // A pending "allow this?" question takes a spoken yes or no.
    const ask = useAsks.getState().asks.find((a) => a.source === 'computer');
    if (ask) {
      if (YES.test(text)) return useAsks.getState().answer(ask.id, 'yes');
      if (NO.test(text)) return useAsks.getState().answer(ask.id, 'no');
    }
    const chat = chatId ? useChats.getState().conversations[chatId] : undefined;
    // A new task goes as /computeruse; mid-reply it answers or follows up as typed words would.
    const message = chat && isWorking(chat) ? text : `/computeruse ${text}`;
    try {
      const id = submitMessage(chatId, message, []);
      if (id !== chatId) {
        chatId = id;
        useComputerSession.setState({ conversationId: id });
        // When Clanker comes back, it opens on this chat.
        useUI.getState().open(id);
      }
      watchChat();
    } catch (e) {
      store().note(`Couldn't send that: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  try {
    await runtime.recorder.start();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await finish(message);
    throw new Error(message);
  }
  orbSignal({ connecting: false });
  store().note('Say what you want done.');

  // Microphone → phrases. Muted from the orb, the audio is read and dropped.
  const slicer = new Slicer({ minSliceMs: 700, silenceMs: 1000, maxSliceMs: 15_000 });
  let since = 0;
  let voiceAt = 0;
  const tick = async () => {
    if (finished) return;
    if (store().phase === 'stopped' || store().phase === 'idle') {
      await finish(store().stopReason ?? 'Stopped.');
      return;
    }
    try {
      const r = await runtime.recorder.poll(since);
      if (r.pcm) {
        since = r.total;
        if (!orbMuted()) {
          for (const slice of slicer.push(pcmFromBase64(r.pcm))) handleSlice(slice);
        } else {
          slicer.reset();
        }
      }
      if (!orbMuted() && r.level > VOICE_LEVEL) voiceAt = Date.now();
      orbSignal({ hearing: !orbMuted() && Date.now() - voiceAt < VOICE_HOLD_MS });
      if (r.error) store().note(r.error);
      if (!r.recording && since > 0) {
        if (r.error) {
          await finish(r.error);
          return;
        }
        // One recording holds ten minutes at most: start another and keep listening.
        await runtime.recorder.start();
        since = 0;
        slicer.reset();
      }
    } catch {
      // A dropped poll is not fatal; try again.
    }
    if (!finished) pollTimer = setTimeout(() => void tick(), POLL_MS);
  };
  void tick();

  const onAbort = () => void finish('Stopped.');
  opts.signal.addEventListener('abort', onAbort, { once: true });
  if (opts.signal.aborted) onAbort();

  return { ended, conversationId: () => chatId };
}
