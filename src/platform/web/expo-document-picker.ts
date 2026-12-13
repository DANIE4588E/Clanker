/** expo-document-picker for the desktop app: the system's open dialog, through the desktop host. */
import { pickPaths } from '../desktop';

const MIME: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav',
};

export const mimeOf = (name: string) => MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

export type DocumentPickerAsset = { uri: string; name: string; size?: number; mimeType?: string; lastModified?: number };
export type DocumentPickerResult = { canceled: true; assets: null } | { canceled: false; assets: DocumentPickerAsset[] };

export async function getDocumentAsync(options: { multiple?: boolean; type?: string | string[] } = {}): Promise<DocumentPickerResult> {
  const types = [options.type ?? []].flat();
  // Extension filters only for the simple cases; anything else shows every file.
  const extensions = types.flatMap((t) => (t === 'application/zip' ? ['zip'] : t === 'application/pdf' ? ['pdf'] : []));
  const picked = await pickPaths({ kind: 'files', multiple: !!options.multiple, extensions: extensions.length === types.length ? extensions : [] });
  if (!picked.length) return { canceled: true, assets: null };
  return { canceled: false, assets: picked.map((p) => ({ uri: p.uri, name: p.name, size: p.size, mimeType: mimeOf(p.name) })) };
}
