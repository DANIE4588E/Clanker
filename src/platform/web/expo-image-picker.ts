/** expo-image-picker for the desktop app: the open dialog filtered to images (and videos, if asked). No camera. */
import { pickPaths } from '../desktop';

export type MediaType = 'images' | 'videos' | 'livePhotos';
export type ImagePickerOptions = {
  mediaTypes?: MediaType | MediaType[];
  quality?: number;
  allowsMultipleSelection?: boolean;
  selectionLimit?: number;
};
export type ImagePickerAsset = {
  uri: string;
  width: number;
  height: number;
  type?: 'image' | 'video';
  fileName?: string;
  fileSize?: number;
  mimeType?: string;
};

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'];
const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
};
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
  const videos = [options.mediaTypes ?? 'images'].flat().includes('videos');
  const picked = await pickPaths({
    kind: 'files',
    multiple: !!options.allowsMultipleSelection,
    title: videos ? 'Choose images or videos' : 'Choose images',
    extensions: videos ? [...IMAGE_EXTENSIONS, ...Object.keys(VIDEO_TYPES)] : IMAGE_EXTENSIONS,
  });
  if (!picked.length) return { canceled: true, assets: null };
  const limited = options.selectionLimit ? picked.slice(0, options.selectionLimit) : picked;
  // Width and height 0: the attachment code measures images it isn't told the size of.
  return {
    canceled: false,
    assets: limited.map((p) => {
      const video = VIDEO_TYPES[p.name.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase() ?? ''];
      return {
        uri: p.uri,
        width: 0,
        height: 0,
        fileName: p.name,
        fileSize: p.size,
        ...(video ? { type: 'video' as const, mimeType: video } : { type: 'image' as const }),
      };
    }),
  };
}

export async function launchCameraAsync(): Promise<ImagePickerResult> {
  throw new Error('The desktop app has no camera capture. Attach a photo file instead.');
}

export const MediaTypeOptions = { Images: 'Images', Videos: 'Videos', All: 'All' } as const;
