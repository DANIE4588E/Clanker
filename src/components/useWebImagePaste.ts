import { useEffect, useRef, type RefObject } from 'react';
import { Platform } from 'react-native';

/**
 * Hands over images pasted into `target` on the web: a text box, which takes only text, or a view
 * with some inside (react-native-web has no onPaste). A copy that has text too, as from a
 * spreadsheet, pastes as its text.
 */
export function useWebImagePaste(target: RefObject<unknown>, onImages: (images: Blob[]) => void) {
  const latest = useRef(onImages);
  useEffect(() => {
    latest.current = onImages;
  });
  useEffect(() => {
    const node = target.current as HTMLElement | null;
    if (Platform.OS !== 'web' || !node) return;
    const paste = (e: ClipboardEvent) => {
      const data = e.clipboardData;
      const images = Array.from(data?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (!images.length || data?.getData('text/plain')) return;
      e.preventDefault();
      latest.current(images);
    };
    node.addEventListener('paste', paste);
    return () => node.removeEventListener('paste', paste);
  }, [target]);
}
