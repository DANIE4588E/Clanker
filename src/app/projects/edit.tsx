import Feather from '@expo/vector-icons/Feather';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { FolderPicker, folderName, keepInFolder } from '@/components/desktop/ProjectFolder';
import { notify } from '@/components/Dialogs';
import { Row, Section } from '@/components/Form';
import { hostOfProject } from '@/lib/devices/listing';
import { useTheme } from '@/lib/theme';
import { projectFolder } from '@/lib/workspace';
import { desktopConfig } from '@/platform/desktop';
import { useMemory } from '@/store/memory';
import { useProjects, type ProjectMemory } from '@/store/projects';

const MEMORY: { value: ProjectMemory; title: string; detail: string }[] = [
  {
    value: 'default',
    title: 'Default memory',
    detail: 'This project can access memory from outside chats, and vice versa.',
  },
  {
    value: 'project',
    title: 'Project-only memory',
    detail: 'This project can only access its own memory. Its memory and chats are hidden from outside chats, except a chat you mention there with @.',
  },
];

const PLACES = [
  {
    value: 'managed' as const,
    title: 'Managed by Clanker',
    detail: 'Clanker keeps the project’s files, and the project syncs with your paired devices.',
  },
  {
    value: 'folder' as const,
    title: 'A folder on this computer',
    detail: 'Chats work in a folder you choose. The project stays on this computer: paired devices use it through this one, while they can reach it.',
  },
];

const FOLDER_NOTE =
  "The project's chats read and write files here, run commands in it, and follow its AGENTS.md and CLAUDE.md as other coding agents do. Deleting the project never deletes the folder.";

/**
 * Creates a project (no id) or edits one's name and memory. In the desktop app a project can also be
 * kept in a folder on the computer, where its chats keep their files and run their commands.
 */
export default function EditProjectScreen() {
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const project = useProjects((s) => (id ? s.projects[id] : undefined));
  const projectMemories = useMemory((s) => (id ? s.memories.filter((m) => m.projectId === id).length : 0));
  const [name, setName] = useState(project?.name ?? '');
  const [memory, setMemory] = useState<ProjectMemory>(project?.memory ?? 'default');
  const device = desktopConfig()?.deviceId;
  // In a folder of another computer's: where its files are is for that one to say.
  const host = hostOfProject(id);
  const savedFolder = id ? projectFolder(id) : undefined;
  const [inFolder, setInFolder] = useState(!!savedFolder);
  const [folder, setFolder] = useState<string | null>(savedFolder ?? null);
  const chooseFolder = (path: string) => {
    setFolder(path);
    // The folder's name is a suggestion.
    if (!name.trim()) setName(folderName(path));
  };

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      if (device) notify('Name the project', 'A project needs a name.');
      else Alert.alert('Name the project', 'A project needs a name.');
      return;
    }
    if (inFolder && !folder) {
      notify('Choose a folder', 'Choose the folder to keep the project in (the picker can also make a new one), or let Clanker manage its files.');
      return;
    }
    const store = useProjects.getState();
    if (project) {
      store.update(project.id, { name: trimmed, memory });
      if (inFolder && folder && folder !== savedFolder && !keepInFolder(project.id, folder)) return;
      router.back();
    } else {
      const created = store.create(trimmed, memory, device && inFolder && folder ? { device, path: folder } : undefined);
      router.replace({ pathname: '/projects/[id]', params: { id: created } });
    }
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen
        options={{
          title: project ? 'Edit project' : 'New project',
          headerRight: () => (
            <Pressable onPress={save} hitSlop={10} accessibilityLabel="Save">
              <Feather name="check" size={24} color={colors.text} />
            </Pressable>
          ),
        }}
      />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={[styles.name, { backgroundColor: colors.surface }]}>
          <Feather name="folder" size={22} color={colors.textSecondary} />
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Project name"
            placeholderTextColor={colors.textTertiary}
            autoFocus={!project}
            autoCapitalize="sentences"
            returnKeyType="done"
            onSubmitEditing={save}
            maxLength={80}
            style={[styles.nameInput, { color: colors.text }]}
          />
        </View>

        {host && (
          <Text style={[styles.note, styles.hostNote, { color: colors.textTertiary }]}>This project is in a folder on {host.name}. Its chats run there.</Text>
        )}

        {!!device && !host && (
          <>
            <Text style={[styles.label, { color: colors.textSecondary }]}>Files</Text>
            {!savedFolder &&
              PLACES.map((p) => (
                <Option
                  key={p.value}
                  title={p.title}
                  detail={p.detail}
                  selected={inFolder === (p.value === 'folder')}
                  onPress={() => setInFolder(p.value === 'folder')}
                />
              ))}
            {inFolder && (
              <>
                <FolderPicker value={folder} onChange={chooseFolder} />
                <Text style={[styles.note, styles.folderNote, { color: colors.textTertiary }]}>
                  {!project
                    ? FOLDER_NOTE
                    : !savedFolder
                      ? 'The files its chats made so far move into the folder, and the project stops syncing.'
                      : folder !== savedFolder
                        ? 'Files stay where they are: the project starts using the new folder, and the old one is left as it is.'
                        : FOLDER_NOTE}
                </Text>
              </>
            )}
          </>
        )}

        <Text style={[styles.label, { color: colors.textSecondary }]}>Memory</Text>
        {MEMORY.map((m) => (
          <Option key={m.value} title={m.title} detail={m.detail} selected={memory === m.value} onPress={() => setMemory(m.value)} />
        ))}
        {project && memory !== project.memory && (
          <Text style={[styles.note, { color: colors.textTertiary }]}>
            {memory === 'project'
              ? "From now on this project's chats see only memories saved in the project. Memories saved so far stay outside it."
              : `This project's chats will see and save your shared memories.${
                  projectMemories ? ` Its ${projectMemories} project-only memor${projectMemories === 1 ? 'y is' : 'ies are'} kept for if you switch back.` : ''
                }`}
          </Text>
        )}

        {project && project.memory === 'project' && memory === 'project' && (
          <Section style={styles.memories}>
            <Row
              icon="bookmark"
              title="Project memories"
              value={String(projectMemories)}
              onPress={() => router.push({ pathname: '/settings/memory', params: { project: project.id } })}
            />
          </Section>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** One of a set of choices, as a card. */
function Option({ title, detail, selected, onPress }: { title: string; detail: string; selected: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      style={({ pressed }) => [
        styles.option,
        { borderColor: selected ? colors.text : colors.border, borderWidth: selected ? 1.5 : 1 },
        pressed && { backgroundColor: colors.surface },
      ]}
    >
      <Text style={[styles.optionTitle, { color: colors.text }]}>{title}</Text>
      <Text style={[styles.optionDetail, { color: colors.textSecondary }]}>{detail}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 28, paddingHorizontal: 20, minHeight: 64 },
  nameInput: { flex: 1, fontSize: 17, paddingVertical: 14 },
  label: { fontSize: 15, marginTop: 28, marginBottom: 12, marginLeft: 4 },
  option: { borderRadius: 24, paddingHorizontal: 20, paddingVertical: 16, marginBottom: 12, gap: 4 },
  optionTitle: { fontSize: 17 },
  optionDetail: { fontSize: 15, lineHeight: 21 },
  note: { fontSize: 13, lineHeight: 18, marginHorizontal: 8, marginBottom: 12 },
  folderNote: { marginTop: 10, marginBottom: 0 },
  hostNote: { marginTop: 16, marginBottom: 0 },
  memories: { marginTop: 16 },
});
