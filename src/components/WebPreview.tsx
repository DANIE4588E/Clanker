import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { bringPage } from '@/lib/devices/replyFiles';
import { openInWorkbench } from '@/lib/openFile';
import { useTheme } from '@/lib/theme';
import type { ReplyHost } from '@/lib/useReplyHost';
import { useUI } from '@/store/ui';
import type { Workspace } from '@/lib/workspace';
import { FileIcon } from './FileIcon';

const HEIGHT = 260;

const release = () => useUI.getState().setWebTouch(false);

/**
 * The Library's full-screen preview of a workspace file; on a desktop, the file in the workbench
 * beside the chat instead of over it.
 */
export function openWorkspacePreview(ws: Workspace, path: string) {
  try {
    if (openInWorkbench(ws.fileAt(path).uri)) return;
  } catch {
    // No such path: the Library's page says so.
  }
  router.push({ pathname: '/library/file', params: { key: `f:${ws.key}:${path}` } });
}

/**
 * A web page an agent handed over, live and usable in the chat: a game, an app, a chart. Its
 * scripts, styles and images load from beside it in the workspace; script reads of other local
 * files stay off, so the page can't read the rest of the app's data.
 */
export function WebPreview({ ws, path, onReload }: { ws: Workspace; path: string; /** Gets the page again before it's reloaded. */ onReload?: () => Promise<void> }) {
  const { colors } = useTheme();
  const [reloads, setReloads] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const name = path.split('/').pop() ?? path;

  let uri: string | undefined;
  let modified = 0;
  try {
    const file = ws.fileAt(path);
    if (file.exists) {
      uri = file.uri;
      modified = file.modificationTime ?? 0;
    }
  } catch {
    uri = undefined;
  }

  // A touch that ends while this is gone (the chat closed under it) must not keep scrolling off.
  useEffect(() => release, []);

  if (!uri) return null;
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <View
        style={styles.page}
        onTouchStart={() => useUI.getState().setWebTouch(true)}
        onTouchEnd={release}
        onTouchCancel={release}
      >
        <WebView
          // Remade when the agent changes the file, or on reload.
          key={`${modified}:${reloads}`}
          source={{ uri }}
          originWhitelist={['*']}
          allowFileAccess
          allowingReadAccessToURL={ws.dir.uri}
          javaScriptEnabled
          domStorageEnabled
          cacheEnabled={false}
          mediaPlaybackRequiresUserAction
          setSupportMultipleWindows={false}
          nestedScrollEnabled
          overScrollMode="never"
          onLoadStart={() => {
            setLoading(true);
            setFailed(false);
          }}
          onLoadEnd={() => setLoading(false)}
          onError={() => setFailed(true)}
          style={styles.web}
        />
        {loading && !failed && (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
            <ActivityIndicator color="#8F8F8F" />
          </View>
        )}
        {failed && (
          <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: colors.surface }]}>
            <Text style={{ color: colors.textSecondary }}>The page could not be shown.</Text>
          </View>
        )}
      </View>
      <View style={[styles.bar, { borderTopColor: colors.border }]}>
        <FileIcon name={name} size={28} />
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
          {name}
        </Text>
        <Pressable
          onPress={() => void Promise.resolve(onReload?.()).then(() => setReloads((n) => n + 1))}
          hitSlop={8}
          accessibilityLabel={`Reload ${name}`}
          style={({ pressed }) => [styles.icon, pressed && { opacity: 0.5 }]}
        >
          <Feather name="rotate-cw" size={18} color={colors.textSecondary} />
        </Pressable>
        <Pressable
          onPress={() => openWorkspacePreview(ws, path)}
          hitSlop={8}
          accessibilityLabel={`Open ${name} full screen`}
          style={({ pressed }) => [styles.icon, pressed && { opacity: 0.5 }]}
        >
          <Feather name="maximize-2" size={18} color={colors.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

/** A web page from the device the chat runs on, shown like any other once it's here with the files it loads. */
export function HostPreview({ host, path }: { host: ReplyHost; path: string }) {
  const { colors } = useTheme();
  const [got, setGot] = useState<{ from: string; path?: string; error?: string }>();
  const [tries, setTries] = useState(0);
  const { id, online } = host;
  const from = `${id}\n${path}`;
  useEffect(() => {
    let gone = false;
    bringPage(id, path).then(
      (at) => !gone && setGot({ from, path: at }),
      // A page that's shown stays when it can't be got again.
      (e) => !gone && setGot((old) => (old?.from === from && old.path ? old : { from, error: e instanceof Error ? e.message : String(e) }))
    );
    return () => {
      gone = true;
    };
  }, [id, path, from, online, tries]);
  const shown = got?.from === from ? got : undefined;
  if (shown?.path) {
    return <WebPreview ws={host.copies} path={shown.path} onReload={() => bringPage(id, path, true).then(() => {}, () => {})} />;
  }
  return (
    <View style={[styles.card, styles.center, styles.waiting, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      {shown?.error ? (
        <>
          <Text style={[styles.note, { color: colors.textSecondary }]}>{shown.error}</Text>
          <Pressable
            onPress={() => {
              setGot(undefined);
              setTries((n) => n + 1);
            }}
            accessibilityRole="button"
            hitSlop={8}
            style={styles.icon}
          >
            <Text style={{ color: colors.accentText }}>Try again</Text>
          </Pressable>
        </>
      ) : (
        <>
          <ActivityIndicator color={colors.textTertiary} />
          <Text style={[styles.note, { color: colors.textSecondary }]}>Getting the page from {host.name}…</Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  waiting: { height: HEIGHT, gap: 10, paddingHorizontal: 24 },
  note: { fontSize: 14, textAlign: 'center' },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  page: { height: HEIGHT, backgroundColor: '#FFFFFF' },
  web: { flex: 1, backgroundColor: '#FFFFFF' },
  center: { alignItems: 'center', justifyContent: 'center' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  name: { flex: 1, fontSize: 15, fontWeight: '600' },
  icon: { padding: 6 },
});
