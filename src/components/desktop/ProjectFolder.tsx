import Feather from '@expo/vector-icons/Feather';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { notify } from '@/components/Dialogs';
import { setProjectFolder } from '@/lib/projects';
import { useTheme } from '@/lib/theme';
import { desktopConfig, openExternal, pickPaths } from '@/platform/desktop';

/**
 * Lets the user pick a project's folder on this computer, or null if they cancel. The system's
 * folder picker also makes new folders, so one made for the project is chosen the same way.
 */
export async function pickFolder(): Promise<string | null> {
  const [picked] = await pickPaths({ kind: 'folder', title: "Choose the project's folder" });
  return picked?.path ?? null;
}

/** A folder path's last part ("C:\Code\my-app" → "my-app"), to name a project after its folder. */
export const folderName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';

export type NewProjectFolder = { path: string; name: string; device: string };

/**
 * The first step of making a project. On a desktop a project lives in a folder, so the system's
 * folder picker opens straight away and the form that follows starts with that folder, named after
 * it. Resolves to the folder, to `undefined` where projects have no folder (a phone) or the picker
 * couldn't open (the form has its own button to try again), or to null if the user cancelled, when
 * nothing should open.
 */
export async function pickNewProjectFolder(): Promise<NewProjectFolder | undefined | null> {
  const device = desktopConfig()?.deviceId;
  if (!device) return undefined;
  try {
    const path = await pickFolder();
    return path ? { path, name: folderName(path), device } : null;
  } catch {
    return undefined;
  }
}

/**
 * Asks for an existing project's folder and moves the files its chats made so far into it. For a
 * project made before projects had folders, or on another device.
 */
export async function chooseFolderFor(projectId: string) {
  try {
    const path = await pickFolder();
    if (!path) return false;
    const renamed = setProjectFolder(projectId, path);
    if (renamed.length) {
      notify(
        'Some files were renamed',
        `These names were taken in the folder, so the project's files got new ones:\n${renamed.map(([a, b]) => `${a} → ${b}`).join('\n')}`
      );
    }
    return true;
  } catch (e) {
    notify("Couldn't use that folder", e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** The project form's folder row: the chosen folder (or none yet) and a button to choose one. */
export function FolderPicker({ value, onChange }: { value: string | null; onChange: (path: string) => void }) {
  const { colors } = useTheme();
  const choose = async () => {
    try {
      const path = await pickFolder();
      if (path) onChange(path);
    } catch (e) {
      notify("Couldn't open the folder picker", e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <View style={[styles.box, { borderColor: colors.border }]}>
      <Feather name="folder" size={20} color={value ? colors.text : colors.textTertiary} />
      <Text
        numberOfLines={2}
        style={[styles.path, { color: value ? colors.text : colors.textTertiary }]}
        {...({ title: value ?? undefined } as object)}
      >
        {value ?? 'No folder chosen'}
      </Text>
      {value && (
        <Pressable
          onPress={() => void openExternal(value).catch(() => {})}
          accessibilityLabel="Open in file explorer"
          {...({ title: 'Open in file explorer' } as object)}
          style={({ hovered }: { hovered?: boolean }) => [styles.icon, hovered && { backgroundColor: colors.surfaceHover }]}
        >
          <Feather name="external-link" size={16} color={colors.textSecondary} />
        </Pressable>
      )}
      <Pressable
        onPress={() => void choose()}
        accessibilityRole="button"
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          styles.button,
          value
            ? { backgroundColor: hovered || pressed ? colors.surfaceHover : colors.surface }
            : { backgroundColor: colors.sendBg, opacity: pressed ? 0.8 : 1 },
        ]}
      >
        <Text style={[styles.buttonText, { color: value ? colors.text : colors.sendFg }]}>{value ? 'Change…' : 'Choose folder…'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 20, paddingVertical: 12, paddingLeft: 16, paddingRight: 12 },
  path: { flex: 1, fontSize: 15 },
  icon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  button: { height: 36, borderRadius: 18, paddingHorizontal: 16, justifyContent: 'center' },
  buttonText: { fontSize: 14, fontWeight: '500' },
});
