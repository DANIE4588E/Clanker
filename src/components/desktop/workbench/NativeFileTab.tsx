import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { Keyboard, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { notify } from '@/components/Dialogs';
import { Markdown } from '@/components/Markdown';
import { openFileExternally } from '@/lib/openFile';
import { useTheme } from '@/lib/theme';
import { useWorkbench } from '@/store/workbench';
import { IconButton, SmallButton } from './FilesTab';
import { displayPath, nameOf, TOOLBAR } from './shared';
import { draftOf, isProse, kindOf, useTextFile } from './textFile';

/** When the file last changed, checked while its tab shows: null once it's gone. */
function useModified(uri: string, visible: boolean) {
  const check = () => {
    const file = new File(uri);
    return file.exists ? (file.modificationTime ?? 0) : null;
  };
  const [mtime, setMtime] = useState(check);
  useEffect(() => {
    if (!visible) return;
    const timer = setInterval(() => setMtime(check()), 1500);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uri, visible]);
  return mtime;
}

/** A text file in a phone's workbench: Markdown rendered until Edit is tapped, anything else in an editor. */
export function NativeFileTab({ tabId, uri, visible }: { tabId: string; uri: string; visible: boolean }) {
  const { colors } = useTheme();
  const mtime = useModified(uri, visible);
  if (mtime === null) {
    return (
      <View style={styles.message}>
        <Text style={[styles.messageText, { color: colors.textSecondary }]}>{nameOf(uri)} is no longer here. It was moved, renamed or deleted.</Text>
        <SmallButton label="Close tab" onPress={() => useWorkbench.getState().removeTab(tabId)} />
      </View>
    );
  }
  return <Editor uri={uri} mtime={mtime} />;
}

function Editor({ uri, mtime }: { uri: string; mtime: number }) {
  const { colors } = useTheme();
  const name = nameOf(uri);
  const { state, draft, conflict, revision, edit, save, discard, keepMine } = useTextFile(uri, mtime);
  const markdown = kindOf(name) === 'markdown';
  // An empty note has nothing to show, and one with unsaved edits was being edited.
  const [editing, setEditing] = useState(() => !markdown || draftOf(uri) !== undefined || ('text' in state && !state.text));
  const openElsewhere = () =>
    void openFileExternally(new File(uri)).catch((e) => notify("Couldn't open the file", e instanceof Error ? e.message : String(e)));

  if ('error' in state) {
    return (
      <View style={styles.message}>
        <Text style={[styles.messageText, { color: colors.textSecondary }]}>{state.error}</Text>
        <SmallButton label="Open in another app" primary onPress={openElsewhere} />
      </View>
    );
  }
  const text = draft ?? state.text;
  const prose = isProse(name);

  return (
    <View style={styles.flex}>
      <View style={[styles.bar, { borderBottomColor: colors.border }]}>
        <Text numberOfLines={1} ellipsizeMode="head" style={[styles.path, { color: conflict ? colors.text : colors.textTertiary }]}>
          {conflict ? 'Changed on disk while you were editing' : draft !== null ? 'Unsaved changes' : displayPath(uri)}
        </Text>
        {conflict ? (
          <>
            <SmallButton label="Load theirs" onPress={discard} />
            <SmallButton label="Keep mine" primary onPress={keepMine} />
          </>
        ) : (
          draft !== null && <SmallButton label="Save" primary onPress={save} />
        )}
        {markdown && (
          <IconButton
            icon={editing ? 'eye' : 'edit-2'}
            label={editing ? 'Preview' : 'Edit'}
            onPress={() => {
              Keyboard.dismiss();
              setEditing(!editing);
            }}
          />
        )}
        <IconButton icon="external-link" label="Open in another app" onPress={openElsewhere} />
      </View>
      {editing ? (
        // Uncontrolled, so typing never waits for React; built again when the file is read again.
        <TextInput
          key={revision}
          defaultValue={text}
          onChangeText={edit}
          multiline
          accessibilityLabel={name}
          autoCapitalize={prose ? 'sentences' : 'none'}
          autoCorrect={prose}
          spellCheck={prose}
          textAlignVertical="top"
          style={[styles.flex, styles.input, { color: colors.text }, !prose && styles.code]}
        />
      ) : (
        <ScrollView style={styles.flex} contentContainerStyle={styles.markdown}>
          <Markdown value={text} />
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 16, paddingRight: 4, height: TOOLBAR, borderBottomWidth: StyleSheet.hairlineWidth },
  path: { flex: 1, fontSize: 13 },
  input: { padding: 16, fontSize: 16, lineHeight: 23 },
  code: { fontFamily: 'monospace', fontSize: 13, lineHeight: 19 },
  markdown: { padding: 16, paddingBottom: 48 },
  message: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  messageText: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
});
