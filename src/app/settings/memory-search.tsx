import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Input, Row, Section } from '@/components/Form';
import { buildIndex, listEmbeddingModels, resolveEmbedding, tryEmbedding } from '@/lib/memoryIndex';
import { canEmbed, looksLikeEmbedding } from '@/lib/providers';
import { useTheme } from '@/lib/theme';
import { useSettings, type ModelRef } from '@/store/settings';

type Status = { busy?: boolean; ok?: boolean; text: string };

const keyOf = (ref: ModelRef) => `${ref.endpointId}/${ref.model}`;

/** Settings → Memory → Search by meaning: picks the embedding model, trying it before it's used. */
export default function MemorySearchScreen() {
  const { colors } = useTheme();
  const endpoints = useSettings((s) => s.endpoints);
  const chosen = useSettings((s) => s.embeddingModel);
  const valid = resolveEmbedding(endpoints, chosen) ? chosen : null;
  const usable = endpoints.filter((e) => canEmbed(e.type));
  const ids = usable.map((e) => e.id).join(' ');

  // What each provider lists, looked up when the screen opens; one that can't be reached lists none.
  const [listed, setListed] = useState<Record<string, string[]>>({});
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Status | null>(null);
  const [trying, setTrying] = useState<string | null>(null);

  useEffect(() => {
    let open = true;
    for (const id of ids.split(' ').filter(Boolean)) {
      listEmbeddingModels(id)
        .catch(() => [])
        .then((models) => open && setListed((l) => ({ ...l, [id]: models })));
    }
    return () => {
      open = false;
    };
  }, [ids]);

  const choose = async (ref: ModelRef) => {
    if (trying) return;
    setTrying(keyOf(ref));
    setStatus({ busy: true, text: `Trying ${ref.model}. A server that loads models when they’re asked for can take a minute.` });
    try {
      await tryEmbedding(ref);
      useSettings.getState().setEmbeddingModel(ref);
      setStatus({ busy: true, text: 'It works. Going through your memories…' });
      const count = await buildIndex();
      setStatus({ ok: true, text: `Ready: ${count} ${count === 1 ? 'memory' : 'memories'} can be found by meaning.` });
    } catch (e) {
      setStatus({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTrying(null);
    }
  };

  const off = () => {
    useSettings.getState().setEmbeddingModel(null);
    setStatus(null);
  };

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={[styles.intro, { color: colors.textTertiary }]}>
        An embedding model finds memories by what they mean, so “graphics card” also finds the one about your Radeon. Your memories
        and the text of each message are sent to the provider you pick. If it can’t be reached, memories are found by words.
      </Text>

      {status && (
        <View style={styles.status} accessibilityLiveRegion="polite">
          {status.busy && <ActivityIndicator size="small" color={colors.textTertiary} />}
          <Text style={[styles.statusText, { color: status.busy ? colors.textSecondary : status.ok ? colors.success : colors.danger }]}>
            {status.text}
          </Text>
        </View>
      )}

      <Section footer={usable.length ? undefined : 'Add an OpenAI-compatible, Ollama or Gemini provider to search by meaning.'}>
        <Row
          icon="type"
          title="By words only"
          detail="Works offline and sends nothing anywhere"
          selected={!valid}
          accessibilityRole="radio"
          accessibilityState={{ checked: !valid }}
          onPress={off}
          disabled={!!trying}
        />
      </Section>

      {usable.map((e) => {
        const own = valid?.endpointId === e.id ? [valid.model] : [];
        const models = [...new Set([...own, ...e.models.filter(looksLikeEmbedding), ...(listed[e.id] ?? [])])];
        const name = (typed[e.id] ?? '').trim();
        return (
          <Section
            key={e.id}
            title={e.name}
            footer={
              listed[e.id] && !models.length ? 'No embedding models found. If it has one, type its model ID.' : undefined
            }
          >
            {models.map((model) => {
              const ref = { endpointId: e.id, model };
              const selected = !!valid && keyOf(valid) === keyOf(ref);
              return (
                <Row
                  key={model}
                  icon="cpu"
                  title={model}
                  selected={selected}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => void choose(ref)}
                  disabled={!!trying}
                />
              );
            })}
            <View style={styles.other}>
              <Input
                value={typed[e.id] ?? ''}
                onChangeText={(text) => setTyped((t) => ({ ...t, [e.id]: text }))}
                placeholder="Other model ID"
                accessibilityLabel={`Embedding model ID for ${e.name}`}
                editable={!trying}
                returnKeyType="done"
                onSubmitEditing={() => name && void choose({ endpointId: e.id, model: name })}
              />
            </View>
            {!!name && (
              <Row icon="check-circle" title={`Use ${name}`} tint="link" onPress={() => void choose({ endpointId: e.id, model: name })} disabled={!!trying} />
            )}
          </Section>
        );
      })}

      <Text style={[styles.intro, { color: colors.textTertiary }]}>
        With llama-swap, put the embedding model in a group that stays loaded. Otherwise each message may unload your chat model to run it.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  intro: { fontSize: 13, lineHeight: 18, marginHorizontal: 16, marginBottom: 24 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 16, marginBottom: 20 },
  statusText: { flex: 1, fontSize: 14, lineHeight: 20 },
  other: { paddingHorizontal: 4, paddingVertical: 2 },
});
