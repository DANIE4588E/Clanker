import { File } from 'expo-file-system';
import { useState } from 'react';
import { Platform } from 'react-native';
import { notify } from '@/components/Dialogs';
import { formatSize, workspaceFilesChanged } from '@/lib/workspace';
import { nameOf } from './shared';

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i;
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;
const AUDIO = /\.(mp3|wav|ogg|oga|m4a|flac|aac|opus)$/i;
const PDF = /\.pdf$/i;
const HTML = /\.x?html?$/i;
const MARKDOWN = /\.(md|markdown|mdx)$/i;
/** Formats that are never text, so aren't read to find out. */
const BINARY =
  /\.(exe|dll|msi|zip|7z|rar|gz|tgz|tar|bz2|xz|iso|img|bin|dat|db|sqlite3?|docx?|xlsx?|pptx?|odt|ods|odp|psd|ai|sketch|fig|woff2?|ttf|otf|eot|class|jar|o|obj|so|dylib|lib|a|pyc|wasm|gguf|safetensors|onnx|pt|pth|ckpt|mkv|avi|wmv|flv|heic|tiff?|raw|cr2|nef|apk|ipa|dmg|pkg|deb|rpm)$/i;

export type Kind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'markdown' | 'text' | 'binary';

export function kindOf(name: string): Kind {
  if (IMAGE.test(name)) return 'image';
  if (VIDEO.test(name)) return 'video';
  if (AUDIO.test(name)) return 'audio';
  if (PDF.test(name)) return 'pdf';
  if (HTML.test(name)) return 'html';
  if (MARKDOWN.test(name)) return 'markdown';
  if (BINARY.test(name)) return 'binary';
  return 'text';
}

/** Writing rather than code: long lines wrap. */
export const isProse = (name: string) => MARKDOWN.test(name) || /\.(txt|text|rst|adoc)$/i.test(name) || !name.includes('.');

const PHONE = Platform.OS !== 'web';
/** The largest file opened as text. A phone's text field slows down far sooner. */
const MAX_TEXT = PHONE ? 512 * 1024 : 5 * 1024 * 1024;

type Loaded = { text: string; crlf: boolean; loadedAt: number } | { error: string };

/** A text file's contents and when they were read, or why it can't be opened as text. */
function read(uri: string): Loaded {
  try {
    const file = new File(uri);
    if (file.size > MAX_TEXT) return { error: `${nameOf(uri)} is ${formatSize(file.size)}: too large to open here.` };
    const raw = file.textSync();
    // The desktop sniffs the file before it gets here, and can open one as text regardless.
    if (PHONE && raw.includes('\0')) return { error: `${nameOf(uri)} isn't a text file.` };
    // Text fields only keep \n, so the file's own line endings are put back as it's saved.
    const text = raw.replace(/\r\n/g, '\n');
    const crlf = (raw.length - text.length) * 2 > text.split('\n').length - 1;
    return { text, crlf, loadedAt: file.modificationTime ?? 0 };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Unsaved edits by file, while the app runs: a tab built again (another chat shown, then this one
 * again) keeps them. `base` is when the file was read as the edits began.
 */
const drafts = new Map<string, { text: string; base: number }>();

/** A file's unsaved edits, if it has any. */
export const draftOf = (uri: string) => drafts.get(uri)?.text;

/**
 * A text file being edited. When the file changes on disk (the agent edited it) and there are no
 * unsaved changes here, it reloads; with unsaved changes, `conflict` is set for the user to pick.
 * `revision` changes when the text was read from disk again, rather than typed or saved here.
 */
export function useTextFile(uri: string, mtime: number) {
  const [state, setState] = useState(() => read(uri));
  const [revision, setRevision] = useState(0);
  const [draft, setDraftShown] = useState<string | null>(() => draftOf(uri) ?? null);
  // Edits kept from before, on a file that has changed on disk since they began.
  const [conflict, setConflict] = useState(() => {
    const kept = drafts.get(uri);
    return !!kept && 'text' in state && kept.base !== state.loadedAt;
  });

  const setDraft = (text: string | null) => {
    if (text === null) drafts.delete(uri);
    else if ('text' in state) drafts.set(uri, { text, base: drafts.get(uri)?.base ?? state.loadedAt });
    setDraftShown(text);
  };

  const reload = () => {
    setState(read(uri));
    setRevision((n) => n + 1);
  };

  const discard = () => {
    reload();
    setDraft(null);
    setConflict(false);
  };

  // Changed on disk since it was loaded or saved here: taken in when there are no edits here,
  // otherwise the user picks.
  const [seen, setSeen] = useState(mtime);
  if (mtime !== seen) {
    setSeen(mtime);
    if ('text' in state && mtime !== state.loadedAt) {
      if (draft === null) reload();
      else setConflict(true);
    }
  }

  const save = () => {
    if (draft === null || !('text' in state)) return;
    try {
      const file = new File(uri);
      file.writeSync(state.crlf ? draft.replace(/\n/g, '\r\n') : draft);
      setState({ text: draft, crlf: state.crlf, loadedAt: file.modificationTime ?? 0 });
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

  const edit = (text: string) => setDraft('text' in state && text === state.text ? null : text);

  return { state, draft, conflict, revision, edit, save, discard, keepMine };
}
