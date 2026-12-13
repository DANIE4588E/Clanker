/**
 * expo-image for the desktop app's web build: the real component, with file:// sources turned into
 * URLs the web view can load (it can't load file:// from an http page).
 */
import { forwardRef } from 'react';
import * as Real from 'expo-image';
import { displayUrl } from '../desktop';

export { useImage } from 'expo-image';
export type { ImageProps, ImageSource, ImageContentFit } from 'expo-image';

function mapSource(source: unknown): unknown {
  if (typeof source === 'string') return displayUrl(source);
  if (Array.isArray(source)) return source.map(mapSource);
  if (source && typeof source === 'object' && typeof (source as { uri?: unknown }).uri === 'string') {
    return { ...(source as object), uri: displayUrl((source as { uri: string }).uri) };
  }
  return source;
}

const Wrapped = forwardRef<any, Real.ImageProps>(function Image(props, ref) {
  return <Real.Image ref={ref} {...props} source={mapSource(props.source) as Real.ImageProps['source']} placeholder={mapSource(props.placeholder) as Real.ImageProps['placeholder']} />;
});

export const Image = Object.assign(Wrapped, {
  prefetch: (urls: string | string[], ...rest: any[]) => (Real.Image.prefetch as any)(mapSource(urls), ...rest),
  clearMemoryCache: Real.Image.clearMemoryCache,
  clearDiskCache: Real.Image.clearDiskCache,
  getCachePathAsync: Real.Image.getCachePathAsync,
  loadAsync: (source: any, ...rest: any[]) => (Real.Image.loadAsync as any)(mapSource(source), ...rest),
});
