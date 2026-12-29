import Feather from '@expo/vector-icons/Feather';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { useTheme } from '@/lib/theme';
import { useUI } from '@/store/ui';
import { shell, shellAvailable } from '@/lib/tools';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';
import { toAddress } from './BrowserTab';
import { HostedFileTab } from './HostedFileTab';
import { NativeFileTab } from './NativeFileTab';
import { useScreenWorkspace } from './shared';

export const terminalDetail = 'Run individual commands on Android';

// A finger on the page holds the drawer swipes off, so the page gets the drag (see store/ui webTouch).
const release = () => useUI.getState().setWebTouch(false);

export function PlatformTab({ tab, visible }: { tab: WorkbenchTab; visible: boolean }) {
  if (tab.kind === 'file') return tab.deviceId ? <HostedFileTab tab={tab} visible={visible} /> : <NativeFileTab tabId={tab.id} uri={tab.uri ?? ''} visible={visible} />;
  return tab.kind === 'browser' ? <Browser tab={tab} /> : <CommandLine />;
}

function Browser({ tab }: { tab: WorkbenchTab }) {
  const { colors } = useTheme();
  const ref = useRef<WebView<object>>(null);
  const [address, setAddress] = useState(tab.url ?? '');
  const [url, setUrl] = useState(tab.url);
  const [back, setBack] = useState(false);
  // A touch that ends while this is gone must not keep the swipes off.
  useEffect(() => release, []);
  const go = () => {
    const next = toAddress(address);
    if (next && /^https?:\/\//i.test(next)) {
      if (url === next) ref.current?.reload();
      else setUrl(next);
      useWorkbench.getState().updateTab(tab.id, { url: next });
    }
  };
  return (
    <View style={styles.flex}>
      <View style={styles.row}>
        <Pressable accessibilityLabel="Previous page" disabled={!back} onPress={() => ref.current?.goBack()} style={styles.button}>
          <Feather name="chevron-left" size={20} color={back ? colors.text : colors.textTertiary} />
        </Pressable>
        <TextInput style={[styles.input, { color: colors.text, backgroundColor: colors.surface }]} value={address}
          placeholder="Search or enter address" placeholderTextColor={colors.textTertiary} selectTextOnFocus
          autoCapitalize="none" autoCorrect={false} returnKeyType="go" onChangeText={setAddress} onSubmitEditing={go} />
        <Pressable accessibilityLabel="Go" onPress={go} style={styles.button}>
          <Feather name="arrow-right" size={20} color={colors.text} />
        </Pressable>
      </View>
      {url && (
        <View style={styles.flex} onTouchStart={() => useUI.getState().setWebTouch(true)} onTouchEnd={release} onTouchCancel={release}>
          <WebView<object> ref={ref} source={{ uri: url }} allowFileAccess={false} startInLoadingState
            onNavigationStateChange={(state) => {
              setBack(state.canGoBack);
              setAddress(state.url);
              if (!state.loading) useWorkbench.getState().updateTab(tab.id, { title: state.title, url: state.url });
            }} />
        </View>
      )}
    </View>
  );
}

function CommandLine() {
  const { colors } = useTheme();
  const screen = useScreenWorkspace();
  const [command, setCommand] = useState('');
  const [log, setLog] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  if (!shellAvailable() || !screen) {
    return <Text style={{ padding: 24, color: colors.textSecondary }}>{!shellAvailable()
      ? 'Local commands require the Android build with shell support.'
      : 'Open a chat or project to run commands in its workspace.'}</Text>;
  }
  const run = async () => {
    if (!command.trim() || running.current) return;
    running.current = new AbortController();
    setBusy(true);
    setCommand('');
    setLog((prev) => prev + '$ ' + command + '\n');
    try {
      const result = await shell(screen.workspace, command, 60000, running.current.signal);
      setLog((prev) => (prev + result.output + '\n').slice(-64000));
    } catch (error) {
      setLog((prev) => prev + String(error) + '\n');
    } finally {
      running.current = null;
      setBusy(false);
    }
  };
  return (
    <View style={styles.flex}>
      <ScrollView style={styles.flex} contentContainerStyle={{ padding: 16 }}>
        <Text style={{ color: colors.textSecondary }}>Each command starts in the local workspace and runs for up to 60 seconds.</Text>
        <Text selectable style={{ color: colors.text, fontFamily: 'monospace', marginTop: 16 }}>{log}</Text>
      </ScrollView>
      <View style={styles.row}>
        <TextInput style={[styles.input, { color: colors.text, backgroundColor: colors.surface }]} value={command}
          autoCapitalize="none" autoCorrect={false} placeholder="Command" placeholderTextColor={colors.textTertiary}
          onChangeText={setCommand} onSubmitEditing={run} />
        <Pressable accessibilityLabel={busy ? 'Stop command' : 'Run command'} onPress={busy ? () => running.current?.abort() : run} style={styles.button}>
          <Feather name={busy ? 'square' : 'arrow-up'} size={20} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', padding: 8 },
  input: { flex: 1, borderRadius: 12, paddingHorizontal: 12, height: 44, fontSize: 15 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
