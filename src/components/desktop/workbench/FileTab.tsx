import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { File } from 'expo-file-system';
import { createElement, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { notify } from '@/components/Dialogs';
import { fileKind } from '@/components/FileIcon';
import { Markdown } from '@/components/Markdown';
import { useTheme } from '@/lib/theme';
import { formatSize, workspaceFilesChanged } from '@/lib/workspace';
import { desktopConfig, displayUrl, folderUrl, localFetch, localJson, openExternal } from '@/platform/desktop';
import { useWorkbench } from '@/store/workbench';
import { IconButton, SmallButton } from './FilesTab';
import { displayPath, nameOf, TOOLBAR } from './shared';

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;
const AUDIO = /\.(mp3|wav|ogg|oga|m4a|flac|aac|opus)$/i;
const PDF = /\.pdf$/i;
const HTML = /\.x?html?$/i;
const MARKDOWN = /\.(md|markdown|mdx)$/i;
/** Formats that are never text, so aren't read to find out. */
const BINARY =
  /\.(exe|dll|msi|zip|7z|rar|gz|tgz|tar|bz2|xz|iso|img|bin|dat|db|sqlite3?|docx?|xlsx?|pptx?|odt|ods|odp|psd|ai|sketch|fig|woff2?|ttf|otf|eot|class|jar|o|obj|so|dylib|lib|a|pyc|wasm|gguf|safetensors|onnx|pt|pth|ckpt|mkv|avi|wmv|flv|heic|tiff?|raw|cr2|nef|apk|ipa|dmg|pkg|deb|rpm)$/i;
/** The largest file opened as text. */
const MAX_TEXT = 5 * 1024 * 1024;

type Kind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'markdown' | 'text' | 'binary';

function kindOf(name: string): Kind {
  if (IMAGE.test(name)) return 'image';
  if (VIDEO.test(name)) return 'video';
  if (AUDIO.test(name)) return 'audio';
  if (PDF.test(name)) return 'pdf';
  if (HTML.test(name)) return 'html';
  if (MARKDOWN.test(name)) return 'markdown';
  if (BINARY.test(name)) return 'binary';
  return 'text';
}

// Read only the prefix for format detection. bytesSync().subarray(...) used to transfer
// the entire file to the UI thread even for binaries larger than the editor's size limit.
async function looksLikeText(uri: string, size: number) {
  if (!size) return true;
  const response = await localFetch(`/local/fs/read?path=${encodeURIComponent(uri)}`, {
    headers: { Range: 'bytes=0-8191' },
  });
  if (response.status !== 206 && size > 8192) {
    await response.body?.cancel();
    return false;
  }
  return !new Uint8Array(await response.arrayBuffer()).includes(0);
}

type FileInfo = { mtime: number; size: number; isText: boolean };

/** Only check visible tabs. Never overlap polls or treat a transient host error as deletion. */
function useFileInfo(uri: string, visible: boolean, sniff: boolean) {
  const [info, setInfo] = useState<FileInfo | null>();
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let isText: boolean | undefined = sniff ? undefined : true;
    async function check() {
      try {
        const { exists, dir, size, mtime } = await localJson<{ exists: boolean; dir: boolean; size: number; mtime: number }>(
          '/local/fs/stat', { path: uri }
        );
        if (cancelled) return;
        if (!exists || dir) {
          setInfo(null);
          if (sniff) isText = undefined;
        } else {
          const text = isText ??= await looksLikeText(uri, size).catch(() => false);
          if (cancelled) return;
          setInfo((prev) => prev?.mtime === mtime && prev.size === size && prev.isText === text ? prev : { mtime, size, isText: text });
        }
      } catch {
        if (!cancelled) setInfo((prev) => prev === undefined ? null : prev);
      }
      if (!cancelled) timer = setTimeout(check, 1500);
    }
    void check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [uri, visible, sniff]);
  return info;
}

/**
 * A file opened in the workbench, shown by what it is: PDFs in the system's PDF viewer, web pages
 * live (with their scripts, styles and images), Markdown rendered, images, video and audio, and
 * text and code in an editor. Views follow changes to the file, so a page the agent rewrites
 * reloads by itself.
 */
export function FileTab({ tabId, uri, visible }: { tabId: string; uri: string; visible: boolean }) {
  const { colors } = useTheme();
  const name = nameOf(uri);
  const [forced, setForced] = useState<Kind | null>(null);
  const detected = kindOf(name);
  const info = useFileInfo(uri, visible, detected === 'text');
  // Pages and Markdown show rendered, with their source a click away.
  const [source, setSource] = useState(false);
  const [reloads, setReloads] = useState(0);

  if (info === undefined) return <View style={styles.flex} />;
  if (info === null) {
    return (
      <Message icon="file-remove-outline" text={`${name} is no longer here. It was moved, renamed or deleted.`}>
        <SmallButton label="Close tab" onPress={() => useWorkbench.getState().removeTab(tabId)} />
      </Message>
    );
  }

  const { mtime, isText } = info;
  const kind = forced ?? (detected === 'text' && !isText ? 'binary' : detected);
  const version = `${mtime}-${reloads}`;
  const canSource = kind === 'html' || kind === 'markdown';
  const showSource = canSource && source;

  return (
    <View style={styles.flex}>
      <View style={[styles.bar, { borderBottomColor: colors.border }]}>
        <MaterialCommunityIcons name={fileKind(name).icon} size={16} color={fileKind(name).color} />
        {/* The folders it's in, then its name: the end of the path, which is the part that tells
            files apart. The whole path is in the tooltip. */}
        <Text numberOfLines={1} style={[styles.path, { color: colors.textTertiary }]} {...({ title: displayPath(uri) } as object)}>
          {crumbs(uri).map((folder) => `${folder}  ›  `)}
          <Text style={{ color: colors.text, fontWeight: '500' }}>{name}</Text>
        </Text>
        {canSource && (
          <IconButton icon={source ? 'eye' : 'code'} label={source ? 'Show it rendered' : 'Show the source'} onPress={() => setSource((s) => !s)} />
        )}
        {kind === 'html' && !source && (
          <IconButton
            icon="globe"
            label="Open in a browser tab"
            onPress={() => {
              const url = folderUrl(uri);
              if (url) useWorkbench.getState().openTab({ kind: 'browser', url });
            }}
          />
        )}
        {kind !== 'text' && !showSource && <IconButton icon="refresh-cw" label="Reload" onPress={() => setReloads((n) => n + 1)} />}
        <IconButton icon="external-link" label="Open with default app" onPress={() => void openExternal(uri).catch(() => {})} />
        <IconButton icon="folder" label="Show in file explorer" onPress={() => void openExternal(uri, true).catch(() => {})} />
      </View>
      {kind === 'text' || showSource ? (
        <TextEditor uri={uri} mtime={mtime} />
      ) : kind === 'markdown' ? (
        <MarkdownView uri={uri} version={version} />
      ) : kind === 'image' ? (
        <ImageView uri={uri} version={version} />
      ) : kind === 'pdf' ? (
        <Frame key={version} src={withVersion(displayUrl(uri), version)} title={name} />
      ) : kind === 'html' ? (
        <Frame key={version} src={withVersion(folderUrl(uri) ?? displayUrl(uri), version)} title={name} page />
      ) : kind === 'video' || kind === 'audio' ? (
        <View style={[styles.flex, styles.center, { backgroundColor: kind === 'video' ? '#000' : colors.background }]}>
          {createElement(kind, {
            key: version,
            src: withVersion(displayUrl(uri), version),
            controls: true,
            style: kind === 'video' ? { maxWidth: '100%', maxHeight: '100%' } : { width: '90%' },
          })}
        </View>
      ) : (
        <Message icon={fileKind(name).icon} color={fileKind(name).color} text={`${name} · ${formatSize(info.size)}\nThe workbench can't show this kind of file.`}>
          <SmallButton label="Open with default app" primary onPress={() => void openExternal(uri).catch(() => {})} />
          <SmallButton label="Open as text" onPress={() => setForced('text')} />
        </Message>
      )}
    </View>
  );
}

const withVersion = (url: string, version: string) => `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(version)}`;

function Message({
  icon,
  color,
  text,
  children,
}: {
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  color?: string;
  text: string;
  children?: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.flex, styles.center, styles.message]}>
      <MaterialCommunityIcons name={icon} size={40} color={color ?? colors.textTertiary} />
      <Text style={[styles.messageText, { color: colors.textSecondary }]}>{text}</Text>
      <View style={styles.buttons}>{children}</View>
    </View>
  );
}

/** An iframe filling the view. Pages get scripts and forms, but can't take over the app's window. */
function Frame({ src, title, page }: { src: string; title: string; page?: boolean }) {
  return createElement('iframe', {
    src,
    title,
    style: { flex: 1, width: '100%', height: '100%', border: 'none', backgroundColor: '#fff' },
    ...(page
      ? {
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock',
          allow: 'fullscreen; clipboard-read; clipboard-write',
        }
      : {}),
  });
}

function ImageView({ uri, version }: { uri: string; version: string }) {
  const { scheme } = useTheme();
  const [actual, setActual] = useState(false);
  const checker = scheme === 'dark' ? ['#1c1c1c', '#262626'] : ['#ffffff', '#ececec'];
  return (
    <View
      style={[
        styles.flex,
        {
          overflow: 'auto',
          backgroundImage: `conic-gradient(${checker[0]} 25%, ${checker[1]} 0 50%, ${checker[0]} 0 75%, ${checker[1]} 0)`,
          backgroundSize: '20px 20px',
        } as object,
      ]}
    >
      <View style={[styles.center, { minHeight: '100%', minWidth: '100%', padding: 12 } as object]}>
        {createElement('img', {
          src: withVersion(displayUrl(uri), version),
          alt: nameOf(uri),
          onClick: () => setActual((a) => !a),
          title: actual ? 'Click to fit' : 'Click for actual size',
          style: actual
            ? { cursor: 'zoom-out' }
            : { maxWidth: '100%', maxHeight: 'calc(100vh - 200px)', objectFit: 'contain', cursor: 'zoom-in' },
        })}
      </View>
    </View>
  );
}

function MarkdownView({ uri, version }: { uri: string; version: string }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    new File(uri)
      .text()
      .then((t) => live && setText(t))
      .catch(() => live && setText(''));
    return () => {
      live = false;
    };
  }, [uri, version]);
  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.markdown}>
      {text !== null && <Markdown value={text} />}
    </ScrollView>
  );
}

/** A text file's contents and when they were read, or why it can't be opened as text. */
function read(uri: string): { text: string; loadedAt: number } | { error: string } {
  try {
    const file = new File(uri);
    if (file.size > MAX_TEXT) return { error: `${nameOf(uri)} is ${formatSize(file.size)}: too large to open here.` };
    return { text: file.textSync(), loadedAt: file.modificationTime ?? 0 };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Unsaved edits by file, while the app runs: a tab built again (another chat shown, then this one
 * again) keeps them. `base` is when the file was read as the edits began.
 */
const drafts = new Map<string, { text: string; base: number }>();

/**
 * Text and code: a plain editor. Ctrl+S saves. When the file changes on disk (the agent edited it)
 * and there are no unsaved changes here, it reloads; with unsaved changes, it asks.
 */
function TextEditor({ uri, mtime }: { uri: string; mtime: number }) {
  const { colors } = useTheme();
  const [state, setState] = useState(() => read(uri));
  const [draft, setDraftShown] = useState<string | null>(() => drafts.get(uri)?.text ?? null);
  // Edits kept from before, on a file that has changed on disk since they began.
  const [conflict, setConflict] = useState(() => {
    const kept = drafts.get(uri);
    return !!kept && 'text' in state && kept.base !== state.loadedAt;
  });
  const area = useRef<HTMLTextAreaElement | null>(null);

  const setDraft = (text: string | null) => {
    if (text === null) drafts.delete(uri);
    else if ('text' in state) drafts.set(uri, { text, base: drafts.get(uri)?.base ?? state.loadedAt });
    setDraftShown(text);
  };

  const load = () => {
    setState(read(uri));
    setDraft(null);
    setConflict(false);
  };

  // Changed on disk since it was loaded or saved here: taken in when there are no edits here,
  // otherwise the user picks.
  const [seen, setSeen] = useState(mtime);
  if (mtime !== seen) {
    setSeen(mtime);
    if ('text' in state && mtime !== state.loadedAt) {
      if (draft === null) setState(read(uri));
      else setConflict(true);
    }
  }

  const save = () => {
    if (draft === null) return;
    try {
      const file = new File(uri);
      file.writeSync(draft);
      setState({ text: draft, loadedAt: file.modificationTime ?? 0 });
      setDraft(null);
      setConflict(false);
      workspaceFilesChanged();
    } catch (e) {
      notify(`Couldn't save ${nameOf(uri)}`, e instanceof Error ? e.message : String(e));
    }
  };

  // The edits stand against the file as it is now: it isn't asked about again.
  const keepMine = () => {
    const kept = drafts.get(uri);
    if (kept) drafts.set(uri, { ...kept, base: mtime });
    setConflict(false);
  };

  if ('error' in state) {
    return (
      <Message icon="file-alert-outline" text={state.error}>
        <SmallButton label="Open with default app" primary onPress={() => void openExternal(uri).catch(() => {})} />
      </Message>
    );
  }
  const value = draft ?? state.text;
  const indent = /^\t/m.test(state.text) ? '\t' : '  ';

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      save();
      return;
    }
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      const el = e.target as HTMLTextAreaElement;
      const { selectionStart: start, selectionEnd: end } = el;
      // Lets the browser keep its undo history for the edit.
      if (!e.shiftKey) document.execCommand('insertText', false, indent);
      else if (el.value.slice(Math.max(0, start - indent.length), start) === indent) {
        el.setSelectionRange(start - indent.length, end);
        document.execCommand('delete');
      }
    }
  };

  return (
    <View style={styles.flex}>
      {(draft !== null || conflict) && (
        <View style={[styles.notice, { backgroundColor: conflict ? colors.dangerBg : colors.surface, borderBottomColor: colors.border }]}>
          <Text style={[styles.noticeText, { color: colors.text }]}>
            {conflict ? 'The file changed on disk while you were editing it.' : 'Unsaved changes'}
          </Text>
          {conflict && <SmallButton label="Load theirs" onPress={load} />}
          <SmallButton
            label={conflict ? 'Keep mine' : `Save (${desktopConfig()?.os === 'macos' ? 'Cmd' : 'Ctrl'}+S)`}
            primary
            onPress={conflict ? keepMine : save}
          />
        </View>
      )}
      {createElement('textarea', {
        ref: area,
        value,
        spellCheck: false,
        wrap: 'off',
        autoCapitalize: 'off',
        autoComplete: 'off',
        'aria-label': nameOf(uri),
        onChange: (e: { target: HTMLTextAreaElement }) => setDraft(e.target.value === state.text ? null : e.target.value),
        onKeyDown,
        style: {
          flex: 1,
          width: '100%',
          resize: 'none',
          border: 'none',
          outline: 'none',
          padding: '10px 12px',
          margin: 0,
          boxSizing: 'border-box',
          fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace',
          fontSize: 13,
          lineHeight: '19px',
          tabSize: 4,
          whiteSpace: 'pre',
          overflow: 'auto',
          color: colors.text,
          backgroundColor: colors.background,
        },
      })}
    </View>
  );
}

/** The last two folders a file is in, with an ellipsis for any above them. */
function crumbs(uri: string) {
  const parts = displayPath(uri).split(/[\\/]/).filter(Boolean);
  parts.pop();
  return parts.length > 2 ? ['…', ...parts.slice(-2)] : parts;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 1, paddingLeft: 12, paddingRight: 4, height: TOOLBAR, borderBottomWidth: StyleSheet.hairlineWidth },
  path: { flex: 1, fontSize: 12.5, marginLeft: 6, marginRight: 4 },
  message: { gap: 12, padding: 24 },
  messageText: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  markdown: { padding: 20, paddingBottom: 48, maxWidth: 860, width: '100%', alignSelf: 'center' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  noticeText: { flex: 1, fontSize: 13 },
});
