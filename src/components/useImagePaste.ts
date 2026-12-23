import { useLayoutEffect, useRef, type RefObject } from 'react';
import { findNodeHandle, Platform, type TextInputInstance } from 'react-native';
import { ClankerPhone } from '../../modules/clanker-phone';

/** Scope rich content to the receiving input, even with a side chat open. */
export function useImagePaste(input: RefObject<TextInputInstance | null>, onItem: (id: string, index: number) => Promise<void>) {
  const handler = useRef(onItem);
  useLayoutEffect(() => { handler.current = onItem; }, [onItem]);
  useLayoutEffect(() => {
    const phone = ClankerPhone;
    if (Platform.OS !== 'android' || !phone?.setImagePaste) return;
    const tag = findNodeHandle(input.current);
    if (tag == null) return;
    const subscription = phone.addListener('onImagePaste', (paste) => {
      if (paste.tag !== tag) return;
      void Promise.allSettled(Array.from({ length: paste.count }, (_, index) => handler.current(paste.id, index))).then(() => phone.finishImagePaste?.(paste.id));
    });
    // This can reach the UI thread before the new input is mounted there, and is refused: try again shortly.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const enable = (triesLeft: number) => {
      phone.setImagePaste?.(tag, true).catch((error: unknown) => {
        if (gone) return;
        if (triesLeft > 0) timer = setTimeout(() => enable(triesLeft - 1), 100);
        else console.warn('Could not turn on image pasting', error);
      });
    };
    enable(20);
    return () => {
      gone = true;
      clearTimeout(timer);
      subscription.remove();
      void phone.setImagePaste?.(tag, false).catch(() => {});
    };
  }, [input]);
}
