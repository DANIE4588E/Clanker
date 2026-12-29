import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { createElement, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ActivityIndicator, Image, Keyboard, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { fileKind } from '@/components/FileIcon';
import { Markdown } from '@/components/Markdown';
import { hostRead, hostWrite } from '@/lib/devices/workspaceFiles';
import { base64EncodeBytes, base64UrlDecodeBytes } from '@/lib/subscriptions/pkce';
import { useTheme } from '@/lib/theme';
import { formatSize, workspaceFilesChanged } from '@/lib/workspace';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';
import { draftKey, drafts } from './hostedDrafts';
import { CodeInput } from './CodeInput';
import { IconButton, SmallButton } from './FilesTab';
import { tabFileName, tabFilePath, TOOLBAR } from './shared';
import { isProse, kindOf, type Kind } from './textFile';

const MiB = 1024 * 1024;
const MAX_READ = 8 * MiB;
const MAX_SAVE = 2 * MiB;

type Loaded = { base64: string; bytes: Uint8Array; text: string; crlf: boolean; kind: Kind; size: number };
function decodeBase64(value: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  return base64UrlDecodeBytes(value);
}

function encodeBase64(text: string, crlf: boolean) {
  return base64EncodeBytes(new TextEncoder().encode(crlf ? text.replace(/\n/g, '\r\n') : text));
}

async function readHosted(deviceId: string, chatId: string, path: string, name: string): Promise<Loaded> {
  // Keep this exact string: hostWrite compares it when saving an existing file.
  const base64 = await hostRead(deviceId, chatId, path);
  const bytes = decodeBase64(base64);
  if (bytes.length > MAX_READ) throw new Error(`${name} is too large to open here (8 MiB limit).`);
  const raw = new TextDecoder().decode(bytes);
  const text = raw.replace(/\r\n/g, '\n');
  const crlf = (raw.length - text.length) * 2 > text.split('\n').length - 1;
  const detected = kindOf(name);
  return { base64, bytes, text, crlf, kind: detected === 'text' && bytes.includes(0) ? 'binary' : detected, size: bytes.length };
}

function mimeOf(name: string, kind: Kind) {
  const ext = name.split('.').pop()?.toLowerCase();
  if (kind === 'image') {
    const types: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif' };
    return types[ext ?? ''] ?? 'image/png';
  }
  if (kind === 'pdf') return 'application/pdf';
  if (kind === 'html') return 'text/html';
  if (kind === 'video') {
    const types: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg' };
    return types[ext ?? ''] ?? 'video/mp4';
  }
  if (kind === 'audio') {
    const types: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/ogg' };
    return types[ext ?? ''] ?? 'audio/mpeg';
  }
  return 'application/octet-stream';
}

/** A file on a paired host. Local URIs are never consulted, including when the host is offline. */
export function HostedFileTab(props: { tab: WorkbenchTab; visible: boolean }) {
  const { tab } = props;
  const key = draftKey(tab.deviceId ?? '', tab.chatId ?? '', tabFilePath(tab));
  // A changed path gets fresh state; the workbench otherwise keeps each tab mounted.
  return <HostedFileTabInner key={key} {...props} />;
}

function HostedFileTabInner({ tab, visible }: { tab: WorkbenchTab; visible: boolean }) {
  const { colors } = useTheme();
  const deviceId = tab.deviceId!;
  const chatId = tab.chatId!;
  const path = tabFilePath(tab);
  const name = tabFileName(tab);
  const key = draftKey(deviceId, chatId, path);
  const [loaded, setLoaded] = useState<Loaded | null>();
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [inputRevision, setInputRevision] = useState(0);
  const [draft, setDraft] = useState<string | null>(() => drafts.get(key)?.text ?? null);
  const latestDraft = useRef(draft);
  const editVersion = useRef(0);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [forced, setForced] = useState<Kind | null>(null);
  const [preview, setPreview] = useState(() => kindOf(name) === 'markdown' || kindOf(name) === 'html');

  const refresh = () => setRevision((n) => n + 1);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await readHosted(deviceId, chatId, path, name);
        if (cancelled) return;
        const kept = drafts.get(key);
        const nextDraft = kept?.text ?? null;
        editVersion.current++;
        latestDraft.current = nextDraft;
        setLoaded(next);
        setError(null);
        setDraft(nextDraft);
        setConflict(!!kept && kept.original !== next.base64);
        setInputRevision((n) => n + 1);
      } catch (e) {
        if (cancelled) return;
        setLoaded(null);
        setError(e instanceof Error ? e.message : String(e));
        setConflict(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deviceId, chatId, path, name, visible, revision, key]);

  const discard = () => {
    drafts.delete(key);
    editVersion.current++;
    latestDraft.current = null;
    setDraft(null);
    setConflict(false);
    setError(null);
    refresh();
  };

  const edit = (text: string) => {
    if (!loaded) return;
    const next = text === loaded.text ? null : text;
    if (next === null) {
      drafts.delete(key);
      setConflict(false);
    } else {
      const previous = drafts.get(key);
      drafts.set(key, { text: next, original: previous?.original ?? loaded.base64 });
    }
    editVersion.current++;
    latestDraft.current = next;
    setDraft(next);
  };

  const save = async () => {
    const savingText = latestDraft.current;
    if (savingText === null || !loaded || saving) return;
    const version = editVersion.current;
    const base64 = encodeBase64(savingText, loaded.crlf);
    const bytes = decodeBase64(base64);
    if (bytes.length > MAX_SAVE) {
      setError(`${name} is too large to save here (2 MiB limit).`);
      return;
    }
    // Use the base64 from when editing began, not a newer base64 loaded by Refresh.
    const original = drafts.get(key)?.original ?? loaded.base64;
    setSaving(true);
    setError(null);
    try {
      await hostWrite(deviceId, chatId, path, base64, original);
      const next = { ...loaded, base64, bytes, text: savingText, size: bytes.length };
      setLoaded(next);
      if (editVersion.current !== version) {
        // The save finished after more typing (or a refresh). Keep that newer text as an unsaved
        // draft, based on the bytes just written, rather than throwing it away with the old draft.
        const pending = latestDraft.current ?? loaded.text;
        drafts.set(key, { text: pending, original: base64 });
        latestDraft.current = pending;
        setDraft(pending);
      } else {
        drafts.delete(key);
        latestDraft.current = null;
        setDraft(null);
      }
      setConflict(false);
      setInputRevision((n) => n + 1);
      workspaceFilesChanged();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setError(message);
      setConflict(/changed on the host/i.test(message));
    } finally {
      setSaving(false);
    }
  };

  if (loaded === undefined) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.textTertiary} />
        <Text style={[styles.messageText, { color: colors.textSecondary }]}>Loading {name}…</Text>
      </View>
    );
  }
  if (loaded === null) {
    return (
      <HostedMessage icon="file-alert-outline" text={error ?? `${name} is no longer on the host.`}>
        <SmallButton label="Retry" primary onPress={refresh} />
        <SmallButton label="Close tab" onPress={() => useWorkbench.getState().removeTab(tab.id)} />
      </HostedMessage>
    );
  }

  const kind = forced ?? loaded.kind;
  const text = draft ?? loaded.text;
  const source = kind === 'markdown' || kind === 'html';
  const showSource = source && !preview;
  const dataUrl = `data:${mimeOf(name, kind)};base64,${loaded.base64}`;

  const unsupported = (message: string) => (
    <HostedMessage icon={fileKind(name).icon} color={fileKind(name).color} text={`${name} · ${formatSize(loaded.size)}\n${message}`}>
      {kind === 'binary' && <SmallButton label="Open as text" primary onPress={() => setForced('text')} />}
    </HostedMessage>
  );

  return (
    <View style={styles.flex}>
      <View style={[styles.bar, { borderBottomColor: colors.border }]}>
        <MaterialCommunityIcons name={fileKind(name).icon} size={16} color={fileKind(name).color} />
        <Text numberOfLines={1} style={[styles.path, { color: colors.textTertiary }]} {...({ title: path } as object)}>
          {path}
        </Text>
        {source && <SmallButton label={preview ? 'Edit' : 'Preview'} onPress={() => { Keyboard.dismiss(); setPreview(!preview); }} />}
        <IconButton icon="refresh-cw" label="Reload from host" onPress={refresh} />
      </View>
      {(draft !== null || conflict || error) && (
        <View style={[styles.notice, { backgroundColor: conflict ? colors.dangerBg : colors.surface, borderBottomColor: colors.border }]}>
          <Text style={[styles.noticeText, { color: colors.text }]}>
            {conflict ? 'The file changed on the host while you were editing.' : error ?? 'Unsaved changes'}
          </Text>
          {conflict && <SmallButton label="Load theirs" onPress={discard} />}
          {draft !== null && <SmallButton label={saving ? 'Saving…' : 'Save'} primary onPress={() => void save()} />}
        </View>
      )}
      {kind === 'text' || showSource ? (
        <HostedEditor name={name} text={text} loadedText={loaded.text} inputRevision={inputRevision} onChange={edit} onSave={() => void save()} />
      ) : kind === 'markdown' ? (
        <ScrollView style={styles.flex} contentContainerStyle={styles.markdown}>
          <Markdown value={text} />
        </ScrollView>
      ) : kind === 'image' ? (
        <Image source={{ uri: dataUrl }} resizeMode="contain" style={styles.image} />
      ) : kind === 'pdf' || kind === 'html' ? (
        Platform.OS === 'web' ? (
          createElement('iframe', {
            src: kind === 'html' ? undefined : dataUrl,
            srcDoc: kind === 'html' ? loaded.text : undefined,
            title: name,
            style: { flex: 1, width: '100%', height: '100%', border: 'none', backgroundColor: '#fff' },
            ...(kind === 'html' ? { sandbox: 'allow-scripts' } : {}),
          })
        ) : unsupported('This file type needs the desktop workbench.')
      ) : kind === 'video' || kind === 'audio' ? (
        Platform.OS === 'web' ? (
          <View style={[styles.flex, styles.center, { backgroundColor: kind === 'video' ? '#000' : colors.background }]}>
            {createElement(kind, { src: dataUrl, controls: true, style: kind === 'video' ? { maxWidth: '100%', maxHeight: '100%' } : { width: '90%' } })}
          </View>
        ) : unsupported('This file type needs the desktop workbench.')
      ) : (
        unsupported("The workbench can't show this kind of file.")
      )}
    </View>
  );
}

function HostedEditor({ name, text, loadedText, inputRevision, onChange, onSave }: {
  name: string;
  text: string;
  loadedText: string;
  inputRevision: number;
  onChange: (text: string) => void;
  onSave: () => void;
}) {
  const { colors } = useTheme();
  if (Platform.OS === 'web') {
    const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        onSave();
        return;
      }
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        const el = e.target as HTMLTextAreaElement;
        const { selectionStart: start, selectionEnd: end } = el;
        const indent = /^\t/m.test(loadedText) ? '\t' : '  ';
        if (!e.shiftKey) document.execCommand('insertText', false, indent);
        else if (el.value.slice(Math.max(0, start - indent.length), start) === indent) {
          el.setSelectionRange(start - indent.length, end);
          document.execCommand('delete');
        }
      }
    };
    return <CodeInput name={name} value={text} wrap={isProse(name)} onChange={onChange} onKeyDown={onKeyDown} />;
  }
  const prose = isProse(name);
  return (
    <TextInput
      key={inputRevision}
      defaultValue={text}
      onChangeText={onChange}
      multiline
      accessibilityLabel={name}
      autoCapitalize={prose ? 'sentences' : 'none'}
      autoCorrect={prose}
      spellCheck={prose}
      textAlignVertical="top"
      style={[styles.flex, styles.input, { color: colors.text }, !prose && styles.code]}
    />
  );
}

function HostedMessage({ icon, color, text, children }: { icon: keyof typeof MaterialCommunityIcons.glyphMap; color?: string; text: string; children?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.flex, styles.center, styles.message]}>
      <MaterialCommunityIcons name={icon} size={40} color={color ?? colors.textTertiary} />
      <Text style={[styles.messageText, { color: colors.textSecondary }]}>{text}</Text>
      <View style={styles.buttons}>{children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 1, paddingLeft: 12, paddingRight: 4, height: TOOLBAR, borderBottomWidth: StyleSheet.hairlineWidth },
  path: { flex: 1, fontSize: 12.5, marginLeft: 6, marginRight: 4 },
  message: { gap: 12, padding: 24 },
  messageText: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
  markdown: { padding: 20, paddingBottom: 48, maxWidth: 860, width: '100%', alignSelf: 'center' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  noticeText: { flex: 1, fontSize: 13 },
  image: { flex: 1, width: '100%', height: '100%' },
  input: { padding: 16, fontSize: 16, lineHeight: 23 },
  code: { fontFamily: 'monospace', fontSize: 13, lineHeight: 19 },
});
