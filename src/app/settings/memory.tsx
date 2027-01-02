import Feather from '@expo/vector-icons/Feather';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Input, Row, Section, ToggleRow } from '@/components/Form';
import { SegmentedControl } from '@/components/SegmentedControl';
import * as Haptics from '@/lib/haptics';
import { sortMemories, unsorted } from '@/lib/memory';
import { resolveEmbedding } from '@/lib/memoryIndex';
import { isAlways, promptMemories, rankByWords } from '@/lib/memoryRank';
import { friendlyModelName } from '@/lib/modelNames';
import { entryOn, MEMORY_TOOLS } from '@/lib/tools/catalog';
import { DIALOG_MAX } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { useShallow } from 'zustand/react/shallow';
import { isShared, MAX_MEMORY_CHARS, MAX_TOTAL_CHARS, poolOf, useMemory, type Memory } from '@/store/memory';
import { useProjects } from '@/store/projects';
import { resolveTaskModel, useSettings } from '@/store/settings';

const SOURCES: Record<Memory['source'], string> = {
  model: 'Saved by a model',
  auto: 'Saved automatically',
  user: 'Added by you',
};

type Show = 'all' | 'sensitive' | 'shared';
const SHOW: { value: Show; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'sensitive', label: 'Sensitive' },
  { value: 'shared', label: 'Shared' },
];

/** Memories listed until asked for the rest; there can be hundreds. */
const LISTED = 60;
/** The filter box appears once there are more than this many. */
const FILTER_FROM = 12;

function when(ms: number) {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString();
}

function report(e: unknown) {
  Alert.alert('Could not save', e instanceof Error ? e.message : String(e));
}

/**
 * What the models remember about the user, and how they come to remember it. With a `project`
 * param, the memories of a project with project-only memory instead.
 */
export default function MemoryScreen() {
  const { colors } = useTheme();
  const { project: projectId } = useLocalSearchParams<{ project?: string }>();
  const project = useProjects((s) => (projectId ? s.projects[projectId] : undefined));
  const memories = useMemory(useShallow((s) => poolOf(s.memories, projectId)));
  const memory = useSettings((s) => s.memory);
  const setMemory = useSettings((s) => s.setMemory);
  const memoryAuto = useSettings((s) => s.memoryAuto);
  const setMemoryAuto = useSettings((s) => s.setMemoryAuto);
  const memoryAll = useSettings((s) => s.memoryAll);
  const setMemoryAll = useSettings((s) => s.setMemoryAll);
  const memoryModel = useSettings((s) => resolveTaskModel(s.endpoints, s.memoryModel)?.model);
  const embeddingModel = useSettings((s) => resolveEmbedding(s.endpoints, s.embeddingModel)?.model);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const tools = useSettings((s) => s.tools);
  const disabled = useSettings((s) => s.disabledTools);
  const setToolsEnabled = useSettings((s) => s.setToolsEnabled);

  // The memory being edited; an empty id is a new one. `always` and `sensitive` are set once their switch is touched.
  const [editing, setEditing] = useState<{ id: string; text: string; always?: boolean; sensitive?: boolean } | null>(null);
  const [show, setShow] = useState<Show>('all');
  const [sorting, setSorting] = useState(false);
  const [filter, setFilter] = useState('');
  const [listAll, setListAll] = useState(false);

  const save = () => {
    if (!editing) return;
    const store = useMemory.getState();
    try {
      if (editing.id) store.update(editing.id, editing.text, editing.always, editing.sensitive);
      else store.add(editing.text, 'user', undefined, projectId, editing.always, editing.sensitive);
      setEditing(null);
      // Left to be decided. Until it is, or when that fails, it counts as sensitive.
      if (!projectId && editing.sensitive === undefined && memory) void sortMemories().catch(() => {});
    } catch (e) {
      report(e);
    }
  };

  const remove = (id: string) => {
    useMemory.getState().remove(id);
    setEditing(null);
  };

  const sort = async () => {
    setSorting(true);
    try {
      await sortMemories();
    } catch (e) {
      Alert.alert('Could not sort memories', e instanceof Error ? e.message : String(e));
    } finally {
      setSorting(false);
    }
  };

  const flip = (m: Memory) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    useMemory.getState().setSensitive({ [m.id]: isShared(m) });
  };

  const clearAll = () =>
    Alert.alert(
      'Delete all memories?',
      project ? `New chats in "${project.name}" will start without its memories.` : 'New chats will start without knowing anything about you.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete all', style: 'destructive', onPress: () => useMemory.getState().clear(projectId) },
      ]
    );

  const used = memories.reduce((n, m) => n + m.text.length, 0);
  const full = used / MAX_TOTAL_CHARS;
  const every = new Set((memoryAll ? memories : promptMemories(memories)).map((m) => m.id));
  const byId = new Map(memories.map((m) => [m.id, m]));
  const sought = filter.trim().toLowerCase();
  // What holds the text as typed, then what shares words with it.
  const found = sought
    ? [...new Set([...memories.filter((m) => m.text.toLowerCase().includes(sought)).map((m) => m.id), ...rankByWords(sought, memories).map((s) => s.id)])].flatMap((id) => byId.get(id) ?? [])
    : [...memories].sort((a, b) => b.updatedAt - a.updatedAt);
  const matching = show === 'all' || projectId ? found : found.filter((m) => isShared(m) === (show === 'shared'));
  const waiting = projectId ? 0 : unsorted(memories).length;
  const shown = listAll ? matching : matching.slice(0, LISTED);
  const editingAlways = editing ? isAlways(editing) : false;

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      {project && <Stack.Screen options={{ title: `${project.name} memory` }} />}
      <Text style={[styles.intro, { color: colors.textTertiary }]}>
        {project
          ? `"${project.name}" keeps its own memory: only chats in it use these, and they don't use your other memories. Changes apply to open chats from your next message.`
          : "Memories are short facts about you, so you don't have to repeat yourself. " +
            (memoryAll ? 'All of them go to every chat. ' : 'Preferences go to every chat; the rest are looked up when they fit what you ask. ') +
            'Changes apply to open chats from your next message. Projects with project-only memory keep theirs apart.'}
      </Text>

      {!project && (
        <Section footer="Saving automatically sends one short extra request to the chat's model after each reply. Start a temporary chat from the eye button on a new chat to leave memory out of it.">
          <ToggleRow icon="bookmark" title="Use memory" detail="Chats see your saved memories" value={memory} onValueChange={setMemory} />
          <ToggleRow
            icon="zap"
            title="Save from chats automatically"
            detail={
              memoryModel
                ? `After each reply, with ${friendly ? friendlyModelName(memoryModel) || memoryModel : memoryModel}`
                : "After each reply, with the chat's model"
            }
            value={memoryAuto && memory}
            onValueChange={setMemoryAuto}
            onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'memory' } })}
            disabled={!memory}
          />
          <ToggleRow
            icon="layers"
            title="Send all memories to every chat"
            detail={
              memoryAll
                ? `Adds about ${Math.max(100, Math.round(used / 400) * 100).toLocaleString()} tokens to each chat`
                : 'Off: only preferences, and what fits your message'
            }
            value={memoryAll && memory}
            onValueChange={setMemoryAll}
            disabled={!memory}
          />
          {MEMORY_TOOLS.map((entry) => (
            <ToggleRow
              key={entry.title}
              icon={entry.names.includes('memory_save') ? 'edit-3' : 'search'}
              title={entry.title}
              detail={tools ? entry.detail : 'Needs files & code'}
              value={entryOn(entry, disabled) && memory && tools}
              onValueChange={(on) => setToolsEnabled(entry.names, on)}
              disabled={!memory || !tools}
            />
          ))}
          <Row
            icon="compass"
            title="Search by meaning"
            detail={
              embeddingModel
                ? `With ${embeddingModel}`
                : 'Off: memories are found by the words they share with your message'
            }
            onPress={() => router.push('/settings/memory-search')}
            disabled={!memory}
          />
        </Section>
      )}

      {waiting > 0 && (
        <Section footer="Until they’re sorted they count as sensitive. This also happens by itself after a reply, when saving automatically is on.">
          <Row
            icon="shield"
            title={sorting ? 'Sorting…' : `Sort ${waiting} ${waiting === 1 ? 'memory' : 'memories'}`}
            detail="A model decides which are sensitive"
            tint="link"
            onPress={() => void sort()}
            disabled={!memory || sorting}
            trailing={() => (sorting ? <ActivityIndicator size="small" color={colors.textTertiary} /> : null)}
          />
        </Section>
      )}

      {full >= 0.9 && (
        <Text style={[styles.intro, { color: colors.danger }]}>
          {full >= 1 ? 'Memory is full, so nothing new can be saved.' : 'Memory is almost full.'} Delete or shorten memories you no longer need.
        </Text>
      )}

      {memories.length > FILTER_FROM && (
        <Input
          value={filter}
          onChangeText={setFilter}
          placeholder="Search memories"
          accessibilityLabel="Search memories"
          style={styles.filter}
        />
      )}

      {!projectId && memories.length > 0 && (
        <View style={styles.filter}>
          <SegmentedControl options={SHOW} value={show} onChange={setShow} />
        </View>
      )}

      <Section
        title={`${memories.length} saved · ${Math.min(100, Math.ceil(full * 100))}% full`}
        footer={memories.length ? projectId
              ? 'Tap a memory to edit or delete it, or to choose whether every chat gets it.'
              : 'Sensitive memories are kept out of the always-on agent’s WhatsApp replies; it can use shared ones there. A model decides when one is saved, and the lock switches it. Tap a memory to edit or delete it, or to choose whether every chat gets it.'
            : undefined}
        inset={16}
      >
        {shown.map((m) => (
          <Pressable
            key={m.id}
            onPress={() => setEditing({ id: m.id, text: m.text, always: m.always, sensitive: m.sensitive })}
            style={({ pressed }) => [styles.memory, pressed && { backgroundColor: colors.surfaceHover }]}
          >
            <View style={styles.memoryBody}>
              <Text style={[styles.memoryText, { color: colors.text }]}>{m.text}</Text>
              <Text style={[styles.memoryMeta, { color: colors.textTertiary }]}>
                {projectId ? '' : isShared(m) ? 'Shared · ' : m.sensitive ? 'Sensitive · ' : 'Not sorted yet · '}
                {every.has(m.id) ? 'In every chat · ' : ''}
                {SOURCES[m.source]} · {when(m.updatedAt)}
              </Text>
            </View>
            {!projectId && (
              <Pressable
                onPress={() => flip(m)}
                hitSlop={8}
                accessibilityRole="switch"
                accessibilityLabel="Sensitive"
                accessibilityState={{ checked: !isShared(m) }}
                style={({ pressed }) => [styles.lock, pressed && { opacity: 0.5 }]}
              >
                <Feather name={isShared(m) ? 'unlock' : 'lock'} size={17} color={isShared(m) ? colors.textTertiary : colors.text} />
              </Pressable>
            )}
          </Pressable>
        ))}
        {!memories.length && (
          <View style={styles.empty}>
            <Feather name="bookmark" size={24} color={colors.textTertiary} />
            <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
              Nothing saved yet. Tell a model something about yourself, or ask it to remember something.
            </Text>
          </View>
        )}
        {memories.length > 0 && !shown.length && (
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: colors.textTertiary }]}>{sought ? `No memory matches “${filter.trim()}”.` : show === 'shared' ? 'No memories are shared.' : 'No memories are sensitive.'}</Text>
          </View>
        )}
        {matching.length > shown.length && (
          <Row icon="chevron-down" title={`Show all ${matching.length}`} tint="link" onPress={() => setListAll(true)} />
        )}
        <Row icon="plus" title="Add memory" tint="link" onPress={() => setEditing({ id: '', text: '' })} />
      </Section>

      {memories.length > 0 && (
        <Pressable onPress={clearAll} style={styles.clear} hitSlop={6}>
          <Text style={{ color: colors.danger, fontSize: 16 }}>Delete all memories</Text>
        </Pressable>
      )}

      <Modal visible={!!editing} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <Pressable style={[styles.backdrop, { backgroundColor: colors.overlay }]} onPress={() => setEditing(null)}>
          <Pressable style={[styles.dialog, { backgroundColor: colors.background }]}>
            <Text style={[styles.dialogTitle, { color: colors.text }]}>{editing?.id ? 'Edit memory' : 'Add memory'}</Text>
            <TextInput
              value={editing?.text ?? ''}
              onChangeText={(text) => editing && setEditing({ ...editing, text })}
              placeholder="e.g. Prefers metric units"
              placeholderTextColor={colors.textTertiary}
              autoFocus
              multiline
              maxLength={MAX_MEMORY_CHARS}
              style={[styles.input, { color: colors.text, borderColor: colors.border }]}
            />
            <View style={[styles.always, { backgroundColor: colors.surface }]}>
              <ToggleRow
                title="In every chat"
                detail={
                  memoryAll
                    ? 'All memories go to every chat now; this counts once that is off'
                    : editingAlways
                      ? 'Every chat is told this'
                      : 'Looked up when it fits what you ask'
                }
                value={editingAlways}
                onValueChange={(always) => editing && setEditing({ ...editing, always })}
              />
              {!projectId && (
                <ToggleRow
                  title="Sensitive"
                  detail={
                    editing?.sensitive === undefined
                      ? 'Decided for you after saving, unless you switch it'
                      : editing.sensitive
                        ? 'Kept out of WhatsApp replies'
                        : 'The agent can use it in WhatsApp replies'
                  }
                  value={editing?.sensitive ?? true}
                  onValueChange={(sensitive) => editing && setEditing({ ...editing, sensitive })}
                />
              )}
            </View>
            <View style={styles.buttons}>
              {!!editing?.id && (
                <Pressable onPress={() => remove(editing.id)} style={[styles.button, styles.delete]}>
                  <Text style={{ color: colors.danger, fontSize: 16 }}>Delete</Text>
                </Pressable>
              )}
              <Pressable onPress={() => setEditing(null)} style={styles.button}>
                <Text style={{ color: colors.textSecondary, fontSize: 16 }}>Cancel</Text>
              </Pressable>
              <Pressable onPress={save} style={[styles.button, { backgroundColor: colors.sendBg }]}>
                <Text style={{ color: colors.sendFg, fontSize: 16, fontWeight: '600' }}>Save</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  intro: { fontSize: 13, lineHeight: 18, marginHorizontal: 16, marginBottom: 24 },
  memory: { paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
  memoryBody: { flex: 1, gap: 4 },
  lock: { padding: 8, marginRight: -8 },
  memoryText: { fontSize: 16, lineHeight: 22 },
  memoryMeta: { fontSize: 13 },
  empty: { alignItems: 'center', gap: 10, paddingVertical: 28, paddingHorizontal: 28 },
  emptyText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  clear: { alignSelf: 'center', marginTop: 4, padding: 8 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 32 },
  dialog: { width: '100%', maxWidth: DIALOG_MAX, alignSelf: 'center', borderRadius: 20, padding: 20, gap: 16 },
  dialogTitle: { fontSize: 18, fontWeight: '600' },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    minHeight: 96,
    textAlignVertical: 'top',
  },
  filter: { marginBottom: 20 },
  always: { borderRadius: 12, overflow: 'hidden' },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  button: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999 },
  delete: { marginRight: 'auto', paddingLeft: 0 },
});
