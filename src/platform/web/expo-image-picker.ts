/** expo-image-picker for the desktop app: the open dialog filtered to images. No camera. */
import { pickPaths } from '../desktop';

export type ImagePickerOptions = { mediaTypes?: unknown; quality?: number; allowsMultipleSelection?: boolean; selectionLimit?: number };
export type ImagePickerAsset = { uri: string; width: number; height: number; fileName?: string; fileSize?: number; mimeType?: string };
export type ImagePickerResult = { canceled: true; assets: null } | { canceled: false; assets: ImagePickerAsset[] };

const granted = { granted: true, status: 'granted', canAskAgain: true, expires: 'never' as const };

export async function requestMediaLibraryPermissionsAsync() {
  return granted;
}
export async function requestCameraPermissionsAsync() {
  return { ...granted, granted: false, status: 'denied' };
}
export async function getMediaLibraryPermissionsAsync() {
  return granted;
}

export async function launchImageLibraryAsync(options: ImagePickerOptions = {}): Promise<ImagePickerResult> {
  const picked = await pickPaths({
    kind: 'files',
    multiple: !!options.allowsMultipleSelection,
    title: 'Choose images',
    extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'],
  });
  if (!picked.length) return { canceled: true, assets: null };
  const limited = options.selectionLimit ? picked.slice(0, options.selectionLimit) : picked;
  // Width and height 0: the attachment code measures images it isn't told the size of.
  return { canceled: false, assets: limited.map((p) => ({ uri: p.uri, width: 0, height: 0, fileName: p.name, fileSize: p.size })) };
}

export async function launchCameraAsync(): Promise<ImagePickerResult> {
  throw new Error('The desktop app has no camera capture. Attach a photo file instead.');
}

export const MediaTypeOptions = { Images: 'Images', Videos: 'Videos', All: 'All' } as const;
