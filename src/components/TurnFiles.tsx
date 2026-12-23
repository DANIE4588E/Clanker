import { memo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { looksScratch, presentedIn, touchedIn } from '@/lib/library';
import { openWorkspaceFile, shareWorkspaceFile } from '@/lib/openFile';
import type { ContentPart } from '@/lib/providers';
import { useTheme } from '@/lib/theme';
import { reachFile, useHostFiles, useReplyHost } from '@/lib/useReplyHost';
import { useWorkspace } from '@/lib/useWorkspace';
import { formatSize, type Workspace } from '@/lib/workspace';
import { FileIcon } from './FileIcon';
import { OpenWithButton } from './OpenWithButton';
import { HostPreview, openWorkspacePreview, WebPreview } from './WebPreview';

// A script or shell command can touch many files; past this many the rest wait behind a toggle.
const SHOWN = 4;

/**
 * The workspace files a reply made for the user: the ones it handed over with present_files, or,
 * when it handed over none, every file its tool calls created or changed, in the order first touched.
 */
export const filesOf = (content: ContentPart[]) => presentedIn(content) ?? touchedIn(content);

const isPage = (path: string) => /\.html?$/i.test(path);

/** The page a set of files opens with: an index page when there is one, else the first page. */
function mainPage(paths: string[]) {
  const pages = paths.filter((p) => isPage(p) && !looksScratch(p));
  return pages.find((p) => /(^|\/)index\.html?$/i.test(p)) ?? pages[0];
}

function uriOf(ws: Workspace | null, path: string) {
  try {
    return ws?.fileAt(path).uri;
  } catch {
    return undefined;
  }
}

function detail(ws: Workspace | null, path: string, bytes?: number) {
  const name = path.split('/').pop() ?? path;
  const ext = name.includes('.') ? name.split('.').pop()!.toUpperCase() : 'File';
  const folder = path.includes('/') ? `${path.slice(0, path.lastIndexOf('/'))}/ · ` : '';
  let size = bytes === undefined ? '' : ` · ${formatSize(bytes)}`;
  if (!size) try {
    const file = ws?.fileAt(path);
    if (file?.exists) size = ` · ${formatSize(file.size)}`;
  } catch {
    // Unreadable stats only cost the size.
  }
  return `${folder}${ext}${size}`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether the reply's text already shows the page, as a markdown image (see ChatImage). */
const embeds = (text: string, path: string) => new RegExp(`\\]\\((\\.?/)?${escapeRe(path)}\\)`).test(text);

/**
 * Cards for the files a reply produced, under its answer: tap to open (on a desktop, in the
 * workbench beside the chat), long-press to share, and the button at the right to open in another
 * app. A web
 * page among them also shows live above them, to use in place, unless the reply's text (`text`)
 * already shows it. In a chat that runs on another device, files that aren't here are listed as they
 * are there, and brought over when they're opened.
 */
export const TurnFiles = memo(function TurnFiles({ files, text = '', autoPreview }: { files: string[]; text?: string; autoPreview: boolean }) {
  const { colors } = useTheme();
  const ws = useWorkspace();
  const host = useReplyHost();
  const [bringing, setBringing] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState<boolean>();
  // Desktop file stats are synchronous host requests. Slice BEFORE checking the disk, even
  // when all paths are gone. A tool can report thousands of temporary browser files.
  const start = offset < files.length ? offset : 0;
  const end = Math.min(start + SHOWN, files.length);
  const here = (p: string) => {
    try {
      return !ws || ws.fileAt(p).exists;
    } catch {
      return false;
    }
  };
  const main = ws ? mainPage(files) : undefined;
  const listed = files.slice(start, end);
  const away = host ? [...new Set(main ? [...listed, main] : listed)].filter((p) => !here(p)) : [];
  const there = useHostFiles(host, away);
  const exists = (p: string) => (away.includes(p) ? !!there(p) : here(p));
  const shown = listed.filter(exists);
  const page = main && !embeds(text, main) && exists(main) ? main : undefined;
  const live = preview ?? autoPreview;
  if (!shown.length && !page && files.length <= SHOWN) return null;

  /** The file, brought here first if it's on another device; its card says so meanwhile. */
  const reach = async (path: string) => {
    if (away.includes(path)) setBringing(path);
    try {
      return await reachFile(ws, host, path);
    } finally {
      setBringing((p) => (p === path ? undefined : p));
    }
  };
  const run = (fn: (ws: Workspace, p: string) => void | Promise<void>, path: string) =>
    reach(path)
      .then((at) => fn(at.ws, at.path))
      .catch((e) => Alert.alert('Could not open file', e instanceof Error ? e.message : String(e)));

  return (
    <View style={styles.list}>
      {page && ws && (
        <>
          {live && (host && away.includes(page) ? <HostPreview host={host} path={page} /> : <WebPreview ws={ws} path={page} />)}
          <Pressable accessibilityRole="button" onPress={() => setPreview(!live)} style={styles.more}>
            <Text style={[styles.moreText, { color: colors.accentText }]}>{live ? 'Close preview' : `Preview ${page}`}</Text>
          </Pressable>
        </>
      )}
      {!shown.length && files.length > SHOWN && <Text style={{ color: colors.textSecondary }}>Files on this page are no longer available.</Text>}
      {shown.map((path) => {
        const name = path.split('/').pop() ?? path;
        const remote = away.includes(path);
        const uri = remote ? undefined : uriOf(ws, path);
        const busy = bringing === path;
        return (
          <View key={path} style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Pressable
              // Pages open in the app's own viewer, where their scripts and styles load; the
              // system's would show them without.
              onPress={() => void run(isPage(path) ? openWorkspacePreview : openWorkspaceFile, path)}
              disabled={busy}
              onLongPress={() => void run(shareWorkspaceFile, path)}
              accessibilityRole="button"
              accessibilityLabel={`Open ${name}`}
              accessibilityHint="Long-press to share"
              style={({ pressed }) => [
                styles.open,
                pressed && { backgroundColor: colors.surfaceHover },
              ]}
            >
              <FileIcon name={name} uri={uri} size={44} />
              <View style={styles.text}>
                <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
                  {name}
                </Text>
                <Text numberOfLines={1} style={[styles.detail, { color: colors.textSecondary }]}>
                  {busy ? `Getting it from ${host?.name}…` : detail(ws, path, remote ? there(path)?.size : undefined)}
                </Text>
              </View>
            </Pressable>
            {(uri || remote) && (
              <View style={styles.actions}>
                {busy ? (
                  <ActivityIndicator color={colors.textTertiary} style={styles.busy} />
                ) : (
                  <OpenWithButton uri={uri} name={name} bring={remote ? () => reach(path).then((at) => at.ws.fileAt(at.path).uri) : undefined} />
                )}
              </View>
            )}
          </View>
        );
      })}
      {files.length > SHOWN && (
        <View style={styles.pager}>
          <Pressable accessibilityRole="button" disabled={!start} onPress={() => setOffset(start - SHOWN)} style={styles.more}>
            <Text style={{ color: start ? colors.accentText : colors.textTertiary }}>Previous</Text>
          </Pressable>
          <Text style={{ color: colors.textSecondary }}>{start + 1}–{end} of {files.length}</Text>
          <Pressable accessibilityRole="button" disabled={end === files.length} onPress={() => setOffset(end)} style={styles.more}>
            <Text style={{ color: end < files.length ? colors.accentText : colors.textTertiary }}>Next</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  list: { gap: 8, marginTop: 8, marginBottom: 4 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  open: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
  },
  actions: { paddingLeft: 2, paddingRight: 10 },
  busy: { width: 36, height: 36 },
  text: { flex: 1, gap: 2 },
  name: { fontSize: 16, fontWeight: '600' },
  detail: { fontSize: 13 },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' },
  more: { alignSelf: 'flex-start', paddingVertical: 10, marginLeft: 2 },
  moreText: { fontSize: 14, fontWeight: '500' },
});
