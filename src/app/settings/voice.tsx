import { LiveModelSettings } from '@/components/LiveModelSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DictationBar } from '@/components/DictationBar';
import { confirm } from '@/components/Dialogs';
import { Chip, Input, Row, Section, ToggleRow } from '@/components/Form';
import { formatSpeechBytes, modelHandlesLanguage, modelOfferedOn, SPEECH_LANGUAGES, SPEECH_MODELS, SPEECH_MODEL_IDS, type SpeechModelId } from '@/lib/speech/models';
import { getTranscriber, speechOffered } from '@/lib/speech';
import { useTheme } from '@/lib/theme';
import { useDictation } from '@/store/dictation';
import { useSettings } from '@/store/settings';

const TEST_OWNER = 'voice-settings-test';

/** Settings → Voice: on-device dictation, its model, language, vocabulary and accuracy options. */
export default function VoiceScreen() {
  const { colors } = useTheme();
  const voice = useSettings((s) => s.voice);
  const setVoice = useSettings((s) => s.setVoice);
  const platform: 'phone' | 'desktop' = Platform.OS === 'web' ? 'desktop' : 'phone';
  const offered = speechOffered();
  const transcriber = getTranscriber();

  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const [progress, setProgress] = useState<Record<string, { received: number; total: number } | null>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  const refresh = useCallback(async () => {
    if (!transcriber) return;
    const entries = await Promise.all(
      SPEECH_MODEL_IDS.map(async (id) => [id, await transcriber.installed(id).catch(() => false)] as const)
    );
    setInstalled(Object.fromEntries(entries));
  }, [transcriber]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const download = async (id: SpeechModelId) => {
    if (!transcriber) return;
    setBusy((b) => ({ ...b, [id]: true }));
    setErrors((e) => ({ ...e, [id]: undefined }));
    try {
      await transcriber.install(id, (received, total) => setProgress((p) => ({ ...p, [id]: { received, total } })));
      await refresh();
    } catch (e) {
      setErrors((e2) => ({ ...e2, [id]: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy((b) => ({ ...b, [id]: false }));
      setProgress((p) => ({ ...p, [id]: null }));
    }
  };

  const remove = (id: SpeechModelId) => {
    const def = SPEECH_MODELS[id];
    confirm({
      title: 'Delete speech model?',
      message: `${def.name} will be removed from this ${platform === 'phone' ? 'phone' : 'computer'}. You can download it again later.`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        void (async () => {
          await transcriber?.remove(id).catch(() => {});
          await refresh();
        })();
      },
    });
  };

  // The custom word list is edited as text and saved after a short pause.
  const [vocab, setVocab] = useState(voice.vocabulary.join(', '));
  useEffect(() => {
    const timer = setTimeout(() => {
      setVoice({ vocabulary: vocab.split(/[,\n]+/).map((w) => w.trim()).filter(Boolean) });
    }, 400);
    return () => clearTimeout(timer);
  }, [vocab, setVoice]);

  // "Try it": records through the same dictation store into a scratch box below.
  const [testText, setTestText] = useState('');
  const testRef = useRef('');
  const startTest = () => {
    testRef.current = '';
    setTestText('');
    void useDictation.getState().start({
      owner: TEST_OWNER,
      getText: () => testRef.current,
      getSelection: () => null,
      setText: (text) => {
        testRef.current = text;
        setTestText(text);
      },
    });
  };
  useEffect(() => () => useDictation.getState().release(TEST_OWNER), []);

  const chosenModel = voice.model;
  const effectiveLanguageOk = modelHandlesLanguage(chosenModel, voice.language);
  const whisperOffered = modelOfferedOn('whisper-large-v3-turbo', platform);

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      {offered && <LiveModelSettings />}
      {!offered && (
        <Text style={[styles.notice, { color: colors.textTertiary }]}>
          Dictation isn&apos;t available in this build. Rebuild the app with the speech module to use it.
        </Text>
      )}

      {platform === 'desktop' && (
        <Text style={[styles.notice, { color: colors.textTertiary }]}>
          On this computer dictation uses ONNX engines (Parakeet, Nemotron). Whisper needs extra build tools and is offered on the phone for now.
        </Text>
      )}

      {SPEECH_MODEL_IDS.filter((id) => modelOfferedOn(id, platform)).map((id) => {
        const def = SPEECH_MODELS[id];
        const isInstalled = installed[id];
        const isBusy = busy[id];
        const p = progress[id];
        const selected = chosenModel === id;
        return (
          <Section key={id} title={def.name} footer={def.note}>
            <Row
              icon={selected ? 'check-circle' : 'circle'}
              title={selected ? 'Selected' : 'Use this model'}
              detail={`${def.languages} · ${def.quant[platform] ?? ''}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              onPress={() => setVoice({ model: id })}
            />
            {isInstalled ? (
              <>
                <Row icon="hard-drive" title="Installed on this device" value={formatSpeechBytes(def.bytes[platform] ?? 0)} />
                <Row icon="trash-2" title={`Delete ${def.name}`} detail="Removes the model from this computer" tint="danger" onPress={() => remove(id)} />
              </>
            ) : isBusy ? (
              <Row
                icon="download"
                title="Downloading…"
                value={p ? `${Math.round((p.received / Math.max(1, p.total)) * 100)}%` : undefined}
                detail={p ? `${formatSpeechBytes(p.received)} of ${formatSpeechBytes(p.total)}` : 'Starting the download…'}
              />
            ) : (
              <Row
                icon="download"
                title="Download"
                detail={`${formatSpeechBytes(def.bytes[platform] ?? 0)} · stays on this device`}
                onPress={() => void download(id)}
              />
            )}
            {!!errors[id] && (
              <Row icon="alert-circle" title="Download failed" detail={errors[id]} />
            )}
          </Section>
        );
      })}

      <Section
        title="Language"
        footer={
          !effectiveLanguageOk
            ? !whisperOffered
              ? `${SPEECH_MODELS[chosenModel].name} doesn't cover this language, and Whisper isn't available on this computer yet. Choose another language or a model that covers it.`
              : `${SPEECH_MODELS[chosenModel].name} doesn't cover this language. Dictation will use Whisper large-v3-turbo for it.`
            : 'The language you speak. Auto lets Whisper and Nemotron detect it; Parakeet works best with the right language set.'
        }
      >
        <View style={styles.chips}>
          {SPEECH_LANGUAGES.map((lang) => (
            <Chip key={lang.code} label={lang.label} selected={voice.language === lang.code} onPress={() => setVoice({ language: lang.code })} />
          ))}
        </View>
      </Section>

      <Section
        title="Words it should know"
        footer="Names, products and jargon, separated by commas. They bias recognition toward these spellings."
      >
        <View style={styles.vocab}>
          <Input
            multiline
            value={vocab}
            onChangeText={setVocab}
            placeholder="Clanker, Parakeet, whisper.rn, kubectl…"
            accessibilityLabel="Words dictation should know"
            style={styles.vocabInput}
          />
        </View>
      </Section>

      <Section
        title="Accuracy"
        footer="Dictation audio stays on this device. Voice chat streams audio to your selected provider. With Tidy transcripts on, the finished text (not the audio) goes to your chat's model to fix punctuation and the spelling of names, and Undo is offered right after."
      >
        <ToggleRow
          title="Learn names from this chat"
          detail="Bias recognition with the project, skills, memories, recent words and your draft"
          value={voice.bias}
          onValueChange={(bias) => setVoice({ bias })}
        />
        <ToggleRow
          title="Insert words while you speak"
          detail="Each finished phrase lands in the composer as you pause. Off: everything appears when you stop."
          value={voice.liveInsert}
          onValueChange={(liveInsert) => setVoice({ liveInsert })}
        />
        <ToggleRow
          title="Tidy transcripts"
          detail="After you stop, fix punctuation and technical terms with the chat's text model (raw text kept for Undo)"
          value={voice.polish}
          onValueChange={(polish) => setVoice({ polish })}
        />
      </Section>

      <Section title="Try it" footer="Records a short sample on this device and inserts the text below. Nothing is sent anywhere unless Tidy transcripts is on.">
        <Row icon="mic" title="Dictate a sentence" detail="Tap, speak, then tap Done" onPress={startTest} />
      </Section>
      <View style={[styles.testBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <DictationBar owner={TEST_OWNER} />
        <Text selectable style={[styles.testText, { color: testText ? colors.text : colors.textTertiary }]}>
          {testText || 'What you say appears here.'}
        </Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  notice: { fontSize: 13, lineHeight: 18, marginHorizontal: 4, marginBottom: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 14 },
  vocab: { padding: 12 },
  vocabInput: { minHeight: 76, textAlignVertical: 'top', paddingTop: 10 },
  testBox: { gap: 8, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  testText: { fontSize: 15, lineHeight: 21, minHeight: 44 },
});
