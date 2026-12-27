import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { flushJsonStorage } from '@/lib/storage';

/** Long enough that a burst of typing is one save: each can go to another device or the desktop app's page. */
const SAVE_MS = 400;

/**
 * Text for a field that saves itself: shortly after typing stops, and at once when the field loses
 * focus, the page closes or the app is left. `save` gets it trimmed, and only when it differs from
 * `saved`. While the field isn't being edited it follows `saved`, so a change synced from another
 * device shows, and isn't undone by the next edit here.
 */
export function useAutosavedText(saved: string, save: (text: string) => void) {
  const [text, setText] = useState(saved);
  const [editing, setEditing] = useState(false);
  if (!editing && text.trim() !== saved.trim()) setText(saved);

  const latest = useRef({ saved, save });
  useEffect(() => {
    latest.current = { saved, save };
  });

  const waiting = useRef<{ text: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const flush = useCallback(() => {
    if (!waiting.current) return;
    clearTimeout(waiting.current.timer);
    const next = waiting.current.text.trim();
    waiting.current = null;
    if (next !== latest.current.saved.trim()) latest.current.save(next);
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' || !waiting.current) return;
      flush();
      // The storage's own write for leaving the app may have gone out just before this.
      flushJsonStorage();
    });
    return () => {
      sub.remove();
      flush();
    };
  }, [flush]);

  return {
    value: text,
    onChangeText: (next: string) => {
      setText(next);
      setEditing(true);
      if (waiting.current) clearTimeout(waiting.current.timer);
      waiting.current = { text: next, timer: setTimeout(flush, SAVE_MS) };
    },
    onFocus: () => setEditing(true),
    onBlur: () => {
      flush();
      setEditing(false);
    },
  };
}
