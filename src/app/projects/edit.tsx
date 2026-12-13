import Feather from '@expo/vector-icons/Feather';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { FolderPicker, folderName } from '@/components/desktop/ProjectFolder';
import { notify } from '@/components/Dialogs';
import { Row, Section } from '@/components/Form';
import { setProjectFolder } from '@/lib/projects';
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
    detail: 'This project can only access its own memory. Its memory and chats are hidden from outside chats.',
  },
];

/**
 * Creates a project (no id) or edits one's name and memory. In the desktop app a project also needs
 * a folder on the computer, where its chats keep their files and run their commands.
 */
export default function EditProjectScreen() {
  const { colors } = useTheme();
  // A new project's folder comes from the picker that opened before this form (pickNewProjectFolder).
  const { id, folder: pickedFolder } = useLocalSearchParams<{ id?: string; folder?: string }>();
  const project = useProjects((s) => (id ? s.projects[id] : undefined));
  const projectMemories = useMemory((s) => (id ? s.memories.filter((m) => m.projectId === id).length : 0));
  const startFolder = id ? undefined : pickedFolder || undefined;
  const [name, setName] = useState(project?.name ?? (startFolder ? folderName(startFolder) : ''));
  const [memory, setMemory] = useState<ProjectMemory>(project?.memory ?? 'default');
  const device = desktopConfig()?.deviceId;
  const savedFolder = id ? projectFolder(id) : undefined;
  const [folder, setFolder] = useState<string | null>(savedFolder ?? startFolder ?? null);

  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      if (device) notify('Name the project', 'A project needs a name.');
      else Alert.alert('Name the project', 'A project needs a name.');
      return;
    }
    if (device && !folder) {
      notify('Choose a folder', "On a computer, a project's files live in a folder of yours. Choose one (the picker can also make a new one).");
      return;
    }
    const store = useProjects.getState();
    if (project) {
      store.update(project.id, { name: trimmed, memory });
      if (folder && folder !== savedFolder) {
        try {
          setProjectFolder(project.id, folder);
        } catch (e) {
          notify("Couldn't use that folder", e instanceof Error ? e.message : String(e));
          return;
        }
      }
      router.back();
    } else {
      const created = store.create(trimmed, memory, device && folder ? { device, path: folder } : undefined);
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
            // The folder's name is a suggestion: typing replaces it.
            selectTextOnFocus={!project && !!startFolder}
            autoCapitalize="sentences"
            returnKeyType="done"
            onSubmitEditing={save}
            maxLength={80}
            style={[styles.nameInput, { color: colors.text }]}
          />
        </View>

        {!!device && (
          <>
            <Text style={[styles.label, { color: colors.textSecondary }]}>Folder</Text>
            <FolderPicker value={folder} onChange={setFolder} />
            <Text style={[styles.note, styles.folderNote, { color: colors.textTertiary }]}>
              {project && savedFolder && folder && folder !== savedFolder
                ? 'Files stay where they are: the project starts using the new folder, and the old one is left as it is.'
                : "The project's chats read and write files here, and run commands in it. Deleting the project never deletes the folder."}
            </Text>
          </>
        )}

        <Text style={[styles.label, { color: colors.textSecondary }]}>Memory</Text>
        {MEMORY.map((m) => {
          const selected = memory === m.value;
          return (
            <Pressable
              key={m.value}
              onPress={() => setMemory(m.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              style={({ pressed }) => [
                styles.option,
                { borderColor: selected ? colors.text : colors.border, borderWidth: selected ? 1.5 : 1 },
                pressed && { backgroundColor: colors.surface },
              ]}
            >
              <Text style={[styles.optionTitle, { color: colors.text }]}>{m.title}</Text>
              <Text style={[styles.optionDetail, { color: colors.textSecondary }]}>{m.detail}</Text>
            </Pressable>
          );
        })}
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
  memories: { marginTop: 16 },
});
