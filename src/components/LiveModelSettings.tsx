import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Chip, Input, Row, Section, ToggleRow } from '@/components/Form';
import { defaultLiveModel, liveModelDef, realtimeEndpoint, realtimeProvider } from '@/lib/live/models';
import { useTheme } from '@/lib/theme';
import { useSettings, type ComputerLive } from '@/store/settings';

export function LiveModelSettings({ computer = false }: { computer?: boolean }) {
  const endpoints = useSettings(s => s.endpoints).filter(realtimeEndpoint);
  const selected = useSettings(s => s.computer.live);
  const setComputer = useSettings(s => s.setComputer);
  const live = endpoints.some(e => e.id === selected?.endpointId && realtimeProvider(e) === selected.provider) ? selected : null;
  return (
    <Section title="Speech-to-speech model" footer={computer
      ? 'Computer use sends microphone audio and screen frames to this model. Without a selection, the orb uses local dictation and your chat model.'
      : 'Hold or right-click the mic to start a voice chat. Audio and tool results go to this model, not your dictation engine. The desktop computer button also uses this model and shares the screen.'}>
      {endpoints.length > 0 && <View style={styles.chips}>
        {endpoints.map(e => {
          const provider = realtimeProvider(e)!;
          const local = provider === 'vllm';
          return <Chip key={e.id} label={local ? `${e.name} · vLLM-Omni` : e.name} selected={live?.endpointId === e.id}
            onPress={() => {
              if (live?.endpointId === e.id) return;
              const served = local ? e.models.find(m => /minicpm[-_]o[-_]5[._]5/i.test(m)) : undefined;
              setComputer({ live: { endpointId: e.id, provider, model: served ?? defaultLiveModel(provider), speak: live?.speak ?? true } });
            }} />;
        })}
      </View>}
      {live && <ModelField key={`${live.endpointId}:${live.model}`} live={live} />}
      <Row icon="server" title="Manage providers" onPress={() => router.push('/settings/providers')}
        detail="Use OpenAI or Gemini with an API key. For MiniCPM-o-5.5 add an OpenAI-compatible provider with https://api.modelbest.ai/v1 and a key, or a trusted vLLM-Omni duplex server without a key. A chat-only server won’t work." />
      {live && computer && <ToggleRow title="Speak the steps" detail="Ask for spoken progress updates during computer use" value={live.speak}
        onValueChange={speak => setComputer({ live: { ...live, speak } })} />}
      {live && <Row icon="x-circle" title="Clear speech-to-speech model" detail="Turn off voice chat and use dictation for computer use" onPress={() => setComputer({ live: null })} />}
    </Section>
  );
}

function ModelField({ live }: { live: ComputerLive }) {
  const { colors } = useTheme();
  const [draft, setDraft] = useState(live.model);
  const fallback = defaultLiveModel(live.provider);
  const commit = () => {
    const { computer, setComputer } = useSettings.getState();
    const model = draft.trim() || fallback;
    setDraft(model);
    if (computer.live?.endpointId === live.endpointId && model !== computer.live.model) setComputer({ live: { ...computer.live, model } });
  };
  return <View style={styles.model}>
    <Text style={{ color: colors.textSecondary, fontWeight: '600' }}>Realtime model</Text>
    <Input value={draft} onChangeText={setDraft} onBlur={commit} onSubmitEditing={commit} autoCapitalize="none" autoCorrect={false} placeholder={fallback} accessibilityLabel="Realtime model name" />
    <Text style={{ color: colors.textTertiary, fontSize: 13 }}>{liveModelDef(live.model)?.note ?? `Custom model ID for ${live.provider}.`}</Text>
  </View>;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 14 },
  model: { padding: 14, gap: 8 },
});
