/**
 * expo-image-manipulator for the desktop app: what the attachment code uses (measure, scale down,
 * save as JPEG/PNG), done by the desktop host in Rust. A canvas can't load file:// images.
 */
import { localJson } from '../desktop';

export enum SaveFormat {
  JPEG = 'jpeg',
  PNG = 'png',
  WEBP = 'webp',
}

type Resize = { width?: number | null; height?: number | null };

class ImageRef {
  constructor(
    private readonly source: string,
    readonly width: number,
    readonly height: number
  ) {}

  async saveAsync(options: { format?: SaveFormat; compress?: number; base64?: boolean } = {}) {
    const r = await localJson<{ uri: string; width: number; height: number; base64?: string }>('/local/image/convert', {
      path: this.source,
      width: this.width,
      height: this.height,
      format: options.format ?? SaveFormat.JPEG,
      quality: Math.round((options.compress ?? 1) * 100),
      base64: !!options.base64,
    });
    return r;
  }

  release() {}
}

class Context {
  private resizeTo: Resize | null = null;

  constructor(private readonly uri: string) {}

  resize(size: Resize) {
    this.resizeTo = size;
    return this;
  }

  rotate(): never {
    throw new Error('Rotating images is not available in the desktop app.');
  }
  flip(): never {
    throw new Error('Flipping images is not available in the desktop app.');
  }
  crop(): never {
    throw new Error('Cropping images is not available in the desktop app.');
  }
  reset() {
    this.resizeTo = null;
    return this;
  }

  async renderAsync() {
    const { width, height } = await localJson<{ width: number; height: number }>('/local/image/info', { path: this.uri });
    let w = width;
    let h = height;
    const r = this.resizeTo;
    if (r?.width && r?.height) [w, h] = [r.width, r.height];
    else if (r?.width) [w, h] = [r.width, Math.round((height * r.width) / width)];
    else if (r?.height) [w, h] = [Math.round((width * r.height) / height), r.height];
    return new ImageRef(this.uri, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  }
}

export const ImageManipulator = {
  manipulate(uri: string) {
    return new Context(uri);
  },
};

export function useImageManipulator(uri: string) {
  return ImageManipulator.manipulate(uri);
}
