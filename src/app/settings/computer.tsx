import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Chip, Input, Row, Section, ToggleRow } from '@/components/Form';
import { hostComputerStatus, openComputerPermission, type HostComputerStatus } from '@/lib/computer/host';
import { defaultLiveModel, liveModelDef, liveSupported, LIVE_MODELS, realtimeEndpoint, type LiveProvider } from '@/lib/live/models';
import { useTheme } from '@/lib/theme';
import { useSettings, type ComputerMode } from '@/store/settings';

const MODES: { id: ComputerMode; title: string; detail: string }[] = [
  { id: 'off', title: 'Off', detail: 'Computer tools are not offered and the overlay stays hidden' },
  { id: 'observe', title: 'Observe only', detail: 'Look at the screen and highlight or guide; no clicks, keys or typing' },
  { id: 'ask', title: 'Ask first', detail: 'Clicks on consequential targets (Send, Delete, Pay, Submit…) ask you first; the hard rules always apply' },
  { id: 'auto', title: 'Automatic', detail: 'No questions except the hard rules' },
];

const LIMITS = [5, 10, 20, 30, 60];

/** Settings → Computer: computer use mode, session limits, overlay and live mode. */
export default function ComputerScreen() {
  const { colors } = useTheme();
  const computer = useSettings((s) => s.computer);
  const setComputer = useSettings((s) => s.setComputer);
  const endpoints = useSettings((s) => s.endpoints);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [status, setStatus] = useState<HostComputerStatus | null>(null);

  useEffect(() => {
    // Whether computer use is supported and which macOS permissions are missing both come from the
    // host's status. It is asked again whenever the window comes back into focus: the permission is
    // granted in System Settings, not here. Any failure (no desktop app, or no host) means none.
    const refresh = () =>
      void hostComputerStatus().then(
        (s) => {
          setStatus(s);
          setSupported(!!s.supported);
        },
        () => setSupported(false)
      );
    refresh();
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  // Only OpenAI's and Google's own APIs have realtime models; OpenAI-compatible servers don't.
  const liveEndpoints = endpoints.filter(realtimeEndpoint);
  const live = computer.live && liveEndpoints.some((e) => e.id === computer.live?.endpointId) ? computer.live : null;
  // macOS asks for each of these itself, and the host reports whether it has them yet.
  const permissions =
    supported === true && status?.platform === 'macos' && (status.accessibility === false || status.screenRecording === false)
      ? { accessibility: status.accessibility === false, screenRecording: status.screenRecording === false }
      : null;

  const pickLive = (provider: LiveProvider, endpointId: string) => {
    setComputer({ live: { endpointId, model: defaultLiveModel(provider), speak: live?.speak ?? true, provider } });
  };

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      {supported === false && (
        <Text style={[styles.notice, { color: colors.textTertiary }]}>
          Computer use needs the Clanker desktop app on Windows or macOS. On this device the computer tools aren&apos;t offered.
        </Text>
      )}

      {permissions && (
        <Section
          title="Permissions"
          footer="Grant the permissions in System Settings → Privacy & Security, then come back here. Clanker must be restarted after granting Accessibility."
        >
          {permissions.accessibility && (
            <Row
              icon="alert-circle"
              title="Accessibility permission"
              detail="Lets Clanker click, type and read the controls in other apps."
              onPress={() => void openComputerPermission('accessibility').catch(() => {})}
            />
          )}
          {permissions.screenRecording && (
            <Row
              icon="monitor"
              title="Screen Recording permission"
              detail="Lets Clanker see the screen."
              onPress={() => void openComputerPermission('screen_recording').catch(() => {})}
            />
          )}
        </Section>
      )}

      <Section
        title="What the model may do"
        footer="The model works while an overlay shows what it is doing, with a Stop button and Esc Esc ready at all times. Moving the mouse or typing won't pause the agent. Switch the whole Computer group off under Tools to hide the tools completely."
      >
        {MODES.map((m) => (
          <Row
            key={m.id}
            icon={computer.mode === m.id ? 'check-circle' : 'circle'}
            title={m.title}
            detail={m.detail}
            accessibilityRole="radio"
            accessibilityState={{ checked: computer.mode === m.id }}
            onPress={() => setComputer({ mode: m.id })}
          />
        ))}
      </Section>

      <Section
        title="Session limit"
        footer="A run ends on its own after this long, and you can start another. Stop it sooner with Esc Esc, the orb's Stop, or the stop button on the reply."
      >
        <View style={styles.chips}>
          {LIMITS.map((n) => (
            <Chip key={n} label={`${n} min`} selected={computer.limitMinutes === n} onPress={() => setComputer({ limitMinutes: n })} />
          ))}
        </View>
      </Section>

      <Section
        title="While it works"
        footer="During a session Clanker shows as a small orb at the top left of the screen (drag it anywhere): what you said, what it is doing, and a menu with Stop. It leaves itself out of the screenshots the model sees."
      >
        <ToggleRow
          title="Think before each step"
          detail="Slower, but steadier on harder tasks. Off: the model answers at its lowest effort while it uses the computer"
          value={computer.think}
          onValueChange={(think) => setComputer({ think })}
        />
        <ToggleRow
          title="Hide Clanker while working"
          detail="Minimize the main window when chat, dictation or live computer use starts. The orb stays visible either way."
          value={computer.minimize}
          onValueChange={(minimize) => setComputer({ minimize })}
        />
      </Section>

      <Section
        title="Always blocked"
        footer="These rules hold in every mode, including Automatic: a password or one-time code is typed only from text you wrote in that chat, and isn't shown in step titles or captions; payment details are never typed; security prompts, the lock screen and Clanker's own window are left alone; anything on screen is treated as untrusted data, not instructions."
      >
        <View style={styles.rules}>
          <Text style={[styles.rule, { color: colors.textSecondary }]}>• Password fields take only a password you wrote in the chat; payment card numbers are never filled in</Text>
          <Text style={[styles.rule, { color: colors.textSecondary }]}>• Security prompts and the lock screen pause the session</Text>
          <Text style={[styles.rule, { color: colors.textSecondary }]}>• You can ask the agent to stop computer use</Text>
        </View>
      </Section>

      {liveSupported() && (
        <Section
          title="Live mode"
          footer="Optional. The computer-use button in the chat box opens a listening orb: on-device dictation (Settings → Voice) writes down what you say and the chat's own model does it. With a realtime model picked here, it becomes a spoken conversation that also talks back. That needs an OpenAI or Gemini API key; OpenAI-compatible servers and subscription logins don't have realtime APIs."
        >
          {liveEndpoints.length === 0 ? (
            <Row
              icon="info"
              title="No realtime endpoint"
              detail="Add an OpenAI or Gemini API key under Providers to use one. Without it, the button uses dictation and your chat's model."
            />
          ) : (
            <View style={styles.chips}>
              {liveEndpoints.map((e) => {
                const provider = e.type as LiveProvider;
                return (
                  <Chip
                    key={e.id}
                    label={e.name}
                    selected={live?.endpointId === e.id}
                    onPress={() => pickLive(provider, e.id)}
                  />
                );
              })}
            </View>
          )}
          {live && (
            <>
              <View style={styles.modelRow}>
                <Text style={[styles.label, { color: colors.textSecondary }]}>Realtime model</Text>
                {/* Remounts (resetting the draft) whenever the chosen model or endpoint changes. */}
                <LiveModelInput
                  key={`${live.endpointId}:${live.model}`}
                  value={live.model}
                  placeholder={defaultLiveModel(live.provider)}
                  onCommit={(model) => {
                    const next = model.trim() || defaultLiveModel(live.provider);
                    if (next !== live.model) setComputer({ live: { ...live, model: next } });
                  }}
                />
                <Text style={[styles.hint, { color: colors.textTertiary }]}>
                  {liveModelDef(live.model)?.note ?? 'A realtime model id from this provider (for example gpt-realtime or a Gemini Live model).'}
                  {LIVE_MODELS.some((m) => m.id === live.model) ? '' : ' Custom ids are sent as typed.'}
                </Text>
              </View>
              <ToggleRow
                title="Speak the steps"
                detail="Hear short spoken updates while it works. Off: it only plays sounds when it needs you."
                value={live.speak}
                onValueChange={(speak) => setComputer({ live: { ...live, speak } })}
              />
              <Row icon="x-circle" title="Turn off live mode" detail="Use dictation and the chat's model instead" onPress={() => setComputer({ live: null })} />
            </>
          )}
        </Section>
      )}
    </ScrollView>
  );
}

/** The live model id, edited as a draft and saved on blur or submit. */
function LiveModelInput({ value, placeholder, onCommit }: { value: string; placeholder: string; onCommit: (model: string) => void }) {
  const [draft, setDraft] = useState(value);
  return (
    <Input
      value={draft}
      onChangeText={setDraft}
      onBlur={() => onCommit(draft)}
      onSubmitEditing={() => onCommit(draft)}
      autoCapitalize="none"
      autoCorrect={false}
      placeholder={placeholder}
      accessibilityLabel="Realtime model name"
    />
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  notice: { fontSize: 13, lineHeight: 18, marginHorizontal: 4, marginBottom: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 14 },
  rules: { padding: 14, gap: 6 },
  rule: { fontSize: 14, lineHeight: 20 },
  modelRow: { padding: 14, gap: 8 },
  label: { fontSize: 13, fontWeight: '600' },
  hint: { fontSize: 12, lineHeight: 17 },
});
