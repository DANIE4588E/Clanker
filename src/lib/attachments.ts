import * as Clipboard from 'expo-clipboard';
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { ClankerPhone } from '../../modules/clanker-phone';
import { copiedFiles, localFetch, localJson } from '@/platform/desktop';
import type { AttachmentPart, FilePart, ImagePart } from './providers';
import { uid } from './storage';
import { workspaceFilesChanged, type Workspace } from './workspace';

// Anthropic recommends a long edge of at most 1568px; other providers downscale anyway.
export const MAX_EDGE = 1568;
// Inline text cap for picked documents; beyond it the model gets the head plus a truncation note.
const MAX_TEXT_CHARS = 80_000;
// Binary files above this are rejected rather than ballooned to base64 into a request body.
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
// Videos run larger; sent inline as base64 (a third bigger), this stays under Gemini's 100 MB request cap.
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

/** The most an attachment of this type can weigh, and the error for one heavier. */
function sizeLimit(name: string, mimeType?: string) {
  const max = mimeType?.startsWith('video/') ? MAX_VIDEO_BYTES : MAX_FILE_BYTES;
  return { max, error: () => new Error(`"${name}" is larger than ${max / 1024 / 1024} MB.`) };
}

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

/** Resolve only at request time: device paths don't belong in synced messages. */
export function attachmentDevicePath(handle: string, file: string) {
  if (!file || file === '.' || file === '..' || /[\\/:\r\n]/.test(file)) return undefined;
  const path = decodeURIComponent(attachmentUri(file).replace(/^file:\/\//, '')).replace(/^\/(?=[a-z]:\/)/i, '');
  return `${handle}:${path}`;
}

/** Only Clanker-managed workspaces get working copies. Drop stale paths on edits in linked folders. */
export function prepareAttachment(ws: Workspace, part: AttachmentPart): AttachmentPart {
  if (ws.external) {
    const { path: _, ...upload } = part;
    return upload;
  }
  try {
    if (part.path && ws.fileAt(part.path).exists) return part;
    return { ...part, path: saveToWorkspace(ws, part) };
  } catch {
    return part;
  }
}

function saveToWorkspace(ws: Workspace, part: FilePart | ImagePart) {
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

async function launchPicker(source: 'library' | 'camera', mediaTypes: ImagePicker.MediaType[]) {
  const perm =
    source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!perm.granted) throw new Error(`Permission to access your ${source === 'camera' ? 'camera' : 'photos'} was denied.`);

  const options: ImagePicker.ImagePickerOptions = { mediaTypes, quality: 1 };
  const result =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: 4 });
  return result.canceled ? [] : result.assets;
}

export async function pickImages(source: 'library' | 'camera'): Promise<ImagePart[]> {
  return Promise.all((await launchPicker(source, ['images'])).map(importAsset));
}

/** Like pickImages, but the library also offers videos, which come in as file attachments. */
export async function pickMedia(source: 'library' | 'camera'): Promise<AttachmentPart[]> {
  // The camera stays on photos: Android's capture intent takes one kind or the other.
  const assets = await launchPicker(source, source === 'camera' ? ['images'] : ['images', 'videos']);
  return Promise.all(
    assets.map((a) =>
      a.type === 'video' || a.mimeType?.startsWith('video/')
        ? importVideo({ uri: a.uri, name: a.fileName ?? undefined, mimeType: a.mimeType, size: a.fileSize })
        : importAsset(a)
    )
  );
}

const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  '3gp': 'video/3gpp',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
};

/** The video type a file name's extension says, if it is a video. */
export function videoMimeType(name: string) {
  return VIDEO_TYPES[name.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() ?? ''];
}

/**
 * Brings a video in as a file attachment, sent as-is to models that take video. Pickers often
 * leave out the name or type, so both are filled in from what is known.
 */
function importVideo(video: { uri: string; name?: string; mimeType?: string | null; size?: number | null }) {
  const fromUri = decodeURIComponent(video.uri.split(/[?#]/)[0].split('/').pop() ?? '');
  const mimeType = video.mimeType || videoMimeType(video.name ?? '') || videoMimeType(fromUri) || 'video/mp4';
  const ext = Object.entries(VIDEO_TYPES).find(([, type]) => type === mimeType)?.[0] ?? mimeType.split('/')[1];
  const name = video.name || (videoMimeType(fromUri) ? fromUri : `video.${ext}`);
  return importFile({ uri: video.uri, name, mimeType, size: video.size ?? undefined });
}

/** Brings in an image that has no file of its own, through a cache file the image tools can read. */
async function importImageData(data: { base64: string }, mimeType: string): Promise<ImagePart> {
  if (!Paths.cache.exists) Paths.cache.create({ intermediates: true });
  const temp = new File(Paths.cache, `paste-${uid()}.${mimeType.replace(/^image\//, '')}`);
  try {
    temp.writeSync(data.base64, { encoding: 'base64' });
    return await importAsset({ uri: temp.uri });
  } finally {
    if (temp.exists) temp.delete();
  }
}

/** Browser blobs: upload directly, then move the converted JPEG on the host. No synchronous
 * filesystem calls or round-trip of the converted bytes through the input thread. The host
 * creates its cache on startup; moving creates the destination directory if needed. */
async function importDesktopImage(blob: Blob, mimeType: string): Promise<ImagePart> {
  const ext = mimeType.slice(6).split(/[^a-z0-9]/i)[0] || 'img';
  const path = new File(Paths.cache, `paste-${uid()}.${ext}`).uri;
  const file = `${uid()}.jpg`;
  const discard = (uri: string) => localJson('/local/fs/delete', { path: uri }).catch(() => {});
  try {
    await localFetch(`/local/fs/write?path=${encodeURIComponent(path)}`, { method: 'PUT', body: blob });
    const size = await localJson<{ width: number; height: number }>('/local/image/info', { path });
    const scale = Math.min(1, MAX_EDGE / Math.max(size.width, size.height));
    const saved = await localJson<{ uri: string; width: number; height: number }>('/local/image/convert', {
      path, width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)),
      format: 'jpeg', quality: 80,
    });
    try {
      await localJson('/local/fs/move', { from: saved.uri, to: attachmentUri(file) });
    } catch (error) {
      await discard(saved.uri);
      throw error;
    }
    return { type: 'image', file, mimeType: 'image/jpeg', width: saved.width, height: saved.height };
  } finally {
    await discard(path);
  }
}

/** Brings in the images of a browser paste event (the desktop app). */
export function importBlobs(blobs: Blob[]): Promise<ImagePart[]> {
  return Promise.all(blobs.map((blob) => importDesktopImage(blob, blob.type)));
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** A file's type: the one given, or else what its extension says for images and videos. */
function mediaTypeOf(name: string, given?: string | null) {
  if (given && given !== 'application/octet-stream') return given;
  const ext = name.match(IMAGE_EXT)?.[1].toLowerCase();
  if (ext) return ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
  return videoMimeType(name) || given || undefined;
}

/** Brings in a file at a path on this computer: images downscaled, videos as they are, the rest as importFile does. */
function importLocal(f: { uri: string; name: string; size?: number; mimeType?: string | null }) {
  const mimeType = mediaTypeOf(f.name, f.mimeType);
  if (mimeType?.startsWith('video/')) return importVideo({ ...f, mimeType });
  return importFile({ uri: f.uri, name: f.name, mimeType, size: f.size });
}

/** Brings in files pasted or dropped on the window (the desktop app's composer): any kind. */
export function importDropped(blobs: Blob[]): Promise<AttachmentPart[]> {
  return Promise.all(
    blobs.map(async (blob) => {
      const named = 'name' in blob && typeof blob.name === 'string' ? blob.name : '';
      const name = named || `paste.${blob.type.split('/')[1]?.replace(/\W.*$/, '') || 'bin'}`;
      const mimeType = mediaTypeOf(name, blob.type);
      // An SVG has no pixels to downscale; it comes in as a file.
      if (mimeType?.startsWith('image/') && mimeType !== 'image/svg+xml') {
        return importDesktopImage(blob, mimeType);
      }
      const limit = sizeLimit(name, mimeType);
      if (blob.size > limit.max) throw limit.error();
      // Through a cache file, so it comes in the way a picked file does (text read inline, and so on).
      if (!Paths.cache.exists) Paths.cache.create({ intermediates: true });
      const temp = new File(Paths.cache, `drop-${uid()}-${sanitize(name)}`);
      try {
        temp.writeSync(new Uint8Array(await blob.arrayBuffer()));
        return await importLocal({ uri: temp.uri, name, mimeType, size: blob.size });
      } finally {
        if (temp.exists) temp.delete();
      }
    })
  );
}

/**
 * The files copied in Explorer, on the desktop app (see copiedFiles); none when the clipboard holds
 * none, or the app predates reading them.
 */
export async function copiedLocalFiles() {
  return copiedFiles().catch(() => []);
}

/** Brings in files copied in Explorer (see copiedLocalFiles). */
export function importCopied(files: { uri: string; name: string; size: number }[]): Promise<AttachmentPart[]> {
  return Promise.all(files.map((f) => importLocal({ uri: f.uri, name: f.name, size: f.size })));
}

/**
 * Brings in the images and videos on a phone's clipboard: every one copied on Android, the first
 * image on iOS (which has no way to read a copied video here).
 */
export async function pasteMedia(): Promise<AttachmentPart[]> {
  const copied = (await ClankerPhone?.clipboardFiles?.())?.filter(
    (f) => f.mimeType?.startsWith('image/') || f.mimeType?.startsWith('video/') || (!f.mimeType && videoMimeType(f.name))
  );
  if (copied?.length) {
    return Promise.all(
      copied.map((f) =>
        f.mimeType?.startsWith('image/')
          ? importAsset({ uri: f.uri })
          : importVideo({ uri: f.uri, name: f.name, mimeType: f.mimeType, size: f.size })
      )
    );
  }
  const image = await Clipboard.getImageAsync({ format: 'jpeg' });
  if (!image) throw new Error('There’s no image or video on the clipboard.');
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
  const limit = sizeLimit(name, mimeType);
  if (asset.size && asset.size > limit.max) throw limit.error();

  if (mimeType.startsWith('image/')) {
    return importAsset({ uri: asset.uri });
  }

  if (isTextLike(name, mimeType)) {
    try {
      let text = await new File(asset.uri).text();
      // The inline copy can be truncated, so keep the original for the agent's workspace.
      const file = storedName(name);
      await storeFrom(asset.uri, file);
      if (new File(dir, file).size > limit.max) {
        deleteAttachment(file);
        throw limit.error();
      }
      if (text.length > MAX_TEXT_CHARS) {
        text = text.slice(0, MAX_TEXT_CHARS) + '\n[…truncated]';
      }
      return { type: 'file', name, mimeType, text, size: asset.size, ...(file ? { file } : {}) };
    } catch {
      // Some pickers hand back a URI the text reader can't open; treat it as binary below.
    }
  }

  const stored = storedName(name);
  await storeFrom(asset.uri, stored);
  if (new File(dir, stored).size > limit.max) {
    deleteAttachment(stored);
    throw limit.error();
  }
  return { type: 'file', file: stored, name, mimeType, size: asset.size ?? new File(dir, stored).size ?? undefined };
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
    result.assets.map((asset) => importLocal({ uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size }))
  );
}
