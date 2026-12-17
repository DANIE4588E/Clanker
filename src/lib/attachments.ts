import * as Clipboard from 'expo-clipboard';
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { ClankerPhone } from '../../modules/clanker-phone';
import type { FilePart, ImagePart } from './providers';
import { uid } from './storage';
import { workspaceFilesChanged, type Workspace } from './workspace';

// Anthropic recommends a long edge of at most 1568px; other providers downscale anyway.
export const MAX_EDGE = 1568;
// Inline text cap for picked documents; beyond it the model gets the head plus a truncation note.
const MAX_TEXT_CHARS = 80_000;
// Binary files above this are rejected rather than ballooned to base64 into a request body.
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

const dir = new Directory(Paths.document, 'attachments');

function ensureDir() {
  if (!dir.exists) dir.create({ intermediates: true });
}

/** Only the file name is stored, because the document path can change between app updates on iOS. */
export function attachmentUri(file: string) {
  return new File(dir, file).uri;
}

export function readAttachmentBase64(file: string) {
  return new File(dir, file).base64();
}

export function attachmentExists(file: string) {
  return new File(dir, file).exists;
}

/** Stores an attachment that came from another device (chat sync), under the name it has there. */
export function writeAttachmentBase64(file: string, base64: string) {
  if (!/^[\w.-]+$/.test(file)) throw new Error(`Bad attachment name: ${file}`);
  ensureDir();
  new File(dir, file).writeSync(base64, { encoding: 'base64' });
}

export function deleteAttachment(file: string) {
  const f = new File(dir, file);
  if (f.exists) f.delete();
}

/**
 * Copies a stored attachment under a new name, for a message that gets its own copy (an edit, a
 * chat branched off): each copy is deleted with the message that holds it.
 */
export function duplicateAttachment(file: string) {
  const source = new File(dir, file);
  if (!source.exists) return file;
  const name = `${uid()}${file.match(/\.[^./]+$/)?.[0] ?? ''}`;
  source.copySync(new File(dir, name));
  return name;
}

/** Copies of the images that are stored here, for a message of their own; those still to come from another device are left out. */
export function duplicateImages(images: ImagePart[] = []): ImagePart[] {
  return images.filter((i) => attachmentExists(i.file)).map((i) => ({ ...i, file: duplicateAttachment(i.file) }));
}

/** Copies an attachment into the agent workspace under its own name, returning the workspace path. */
export function saveToWorkspace(ws: Workspace, part: FilePart | ImagePart) {
  ws.ensure();
  const name = part.type === 'image' ? 'photo.jpg' : sanitize(part.name);
  const path = ws.freePath(name);
  if (part.type === 'file' && part.text != null && !part.file) {
    ws.fileAt(path).writeSync(part.text);
  } else if (part.file) {
    new File(dir, part.file).copySync(ws.fileAt(path));
  }
  workspaceFilesChanged();
  return path;
}

/**
 * Copies bytes into the attachments dir. NOT moveSync: content:// URIs from the document picker
 * cannot be moved or renamed, only read.
 */
async function storeFrom(sourceUri: string, name: string) {
  ensureDir();
  const dest = new File(dir, name);
  if (dest.exists) dest.delete();
  try {
    await dest.write(await new File(sourceUri).bytes());
  } catch (e) {
    const scheme = sourceUri.split('://')[0];
    throw new Error(`Could not copy "${name}" (source: ${scheme}://): ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Copies a JPEG that is already small enough into the attachments dir, without decoding it. */
export async function storeJpeg(image: { uri: string; width: number; height: number }): Promise<ImagePart> {
  const name = `${uid()}.jpg`;
  await storeFrom(image.uri, name);
  return { type: 'image', file: name, mimeType: 'image/jpeg', width: image.width, height: image.height };
}

/** Downscales an image into the attachments dir as JPEG; also used for images agent tools return. */
export async function importAsset(asset: { uri: string; width?: number; height?: number }): Promise<ImagePart> {
  let { width, height } = asset;
  if (!width || !height) {
    // The document picker and the workspace don't report dimensions; decode once to measure.
    const probe = await ImageManipulator.manipulate(asset.uri).renderAsync();
    ({ width, height } = probe);
    probe.release();
  }
  const context = ImageManipulator.manipulate(asset.uri);
  if (Math.max(width, height) > MAX_EDGE) {
    context.resize(width >= height ? { width: MAX_EDGE, height: null } : { width: null, height: MAX_EDGE });
  }
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
  const name = `${uid()}.jpg`;
  await storeFrom(saved.uri, name);
  return { type: 'image', file: name, mimeType: 'image/jpeg', width: saved.width, height: saved.height };
}

export async function pickImages(source: 'library' | 'camera'): Promise<ImagePart[]> {
  const perm =
    source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) throw new Error(`Permission to access your ${source === 'camera' ? 'camera' : 'photos'} was denied.`);

  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 1 };
  const result =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: 4 });
  if (result.canceled) return [];
  return Promise.all(result.assets.map(importAsset));
}

/** Brings in an image that has no file of its own, through a cache file the image tools can read. */
async function importImageData(data: Uint8Array | { base64: string }, mimeType: string): Promise<ImagePart> {
  if (!Paths.cache.exists) Paths.cache.create({ intermediates: true });
  // The desktop host measures an image by the type its extension says.
  const temp = new File(Paths.cache, `paste-${uid()}.${mimeType.replace(/^image\//, '')}`);
  try {
    if (data instanceof Uint8Array) temp.writeSync(data);
    else temp.writeSync(data.base64, { encoding: 'base64' });
    return await importAsset({ uri: temp.uri });
  } finally {
    if (temp.exists) temp.delete();
  }
}

/** Brings in the images of a browser paste event (the desktop app). */
export function importBlobs(blobs: Blob[]): Promise<ImagePart[]> {
  return Promise.all(blobs.map(async (blob) => importImageData(new Uint8Array(await blob.arrayBuffer()), blob.type)));
}

/** Brings in the images on a phone's clipboard: every one copied on Android, the first on iOS. */
export async function pasteImages(): Promise<ImagePart[]> {
  const copied = (await ClankerPhone?.clipboardFiles?.())?.filter((f) => f.mimeType?.startsWith('image/'));
  if (copied?.length) return Promise.all(copied.map((f) => importAsset({ uri: f.uri })));
  const image = await Clipboard.getImageAsync({ format: 'jpeg' });
  if (!image) throw new Error('There’s no image on the clipboard.');
  return [await importImageData({ base64: image.data.slice(image.data.indexOf(',') + 1) }, 'image/jpeg')];
}

// Extensions whose contents are worth reading as plain text, whatever the system reports as MIME.
const TEXT_EXT =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|ndjson|ya?ml|xml|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|c|h|cc|cpp|hpp|java|kt|kts|swift|scala|sh|bash|zsh|fish|ps1|bat|sql|toml|ini|cfg|conf|env|log|tex|r|lua|pl|pm|php|dart|vue|svelte|graphql|prisma|proto|makefile|cmake|gitignore|editorconfig|dockerfile)$/i;
const TEXT_MIME = /^(application\/(json|xml|x-yaml|x-sh|x-httpd-php|x-empty-dir|x-toml|x-www-form-urlencoded)|text\/)/;

function isTextLike(name: string, mimeType?: string) {
  return TEXT_EXT.test(name) || (!!mimeType && TEXT_MIME.test(mimeType));
}

/** Keeps a name readable in the attachments dir without letting odd characters into paths. */
export function sanitize(name: string) {
  const clean = name.replace(/[/\:*?"<>|]/g, '-').replace(/^\.+/, '').slice(-80);
  return clean || 'file';
}

function storedName(name: string) {
  const ext = (name.match(/\.[A-Za-z0-9]+$/)?.[0] ?? '').toLowerCase();
  return `${uid()}-${sanitize(name.replace(/\.[A-Za-z0-9]+$/, ''))}${ext}`;
}

/**
 * Brings one file in as an attachment. Text-like files are read and inlined into the message;
 * images route through the same downscale pipeline as Photos; other binaries are copied into
 * the attachments dir and sent as base64 to providers that take them.
 */
export async function importFile(asset: { uri: string; name: string; mimeType?: string; size?: number }): Promise<FilePart | ImagePart> {
  const name = asset.name || 'file';
  const mimeType = asset.mimeType || 'application/octet-stream';
  if (asset.size && asset.size > MAX_FILE_BYTES) throw new Error(`"${name}" is larger than 20 MB.`);

  if (mimeType.startsWith('image/')) {
    return importAsset({ uri: asset.uri });
  }

  if (isTextLike(name, mimeType)) {
    try {
      let text = await new File(asset.uri).text();
      // The inline copy can be truncated, so keep the original for the agent's workspace.
      const file = storedName(name);
      await storeFrom(asset.uri, file);
      if (new File(dir, file).size > MAX_FILE_BYTES) {
        deleteAttachment(file);
        throw new Error(`"${name}" is larger than 20 MB.`);
      }
      if (text.length > MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS) + '\n[…truncated]';
      }
      return { type: 'file', name, mimeType, text, size: asset.size, ...(file ? { file } : {}) };
    } catch {
      // Some pickers hand back a URI the text reader can't open; treat it as binary below.
    }
  }

  if (asset.size && asset.size > MAX_FILE_BYTES) {
    throw new Error(`"${name}" is larger than 20 MB.`);
  }
  const stored = storedName(name);
  await storeFrom(asset.uri, stored);
  if (new File(dir, stored).size > MAX_FILE_BYTES) {
    deleteAttachment(stored);
    throw new Error(`"${name}" is larger than 20 MB.`);
  }
  return { type: 'file', file: stored, name, mimeType, size: asset.size };
}

/** Picks documents (and any file type) and brings each in with importFile. */
export async function pickFiles(): Promise<(FilePart | ImagePart)[]> {
  // No cache copy: on Android expo-file-system rejected reads of the picker's cached file:// copy
  // with "Missing 'READ' permission", while the provider's content:// URI skips that path check and
  // is read through the content resolver. Everything below reads it immediately, so the temporary
  // grant the picker gives us is enough.
  const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: false });
  if (result.canceled) return [];
  return Promise.all(
    result.assets.map((asset) => importFile({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size }))
  );
}
