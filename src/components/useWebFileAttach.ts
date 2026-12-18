import { useEffect, useRef, useState, type RefObject } from 'react';
import { Platform } from 'react-native';
import { isDesktop, isWebClient } from '@/platform/desktop';

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');

/** The files of a drop, without folders (which have no bytes to read). */
function droppedFiles(data: DataTransfer) {
  const items = Array.from(data.items ?? []);
  if (!items.length) return Array.from(data.files);
  return items.flatMap((item) => {
    if (item.kind !== 'file' || item.webkitGetAsEntry?.()?.isDirectory) return [];
    const file = item.getAsFile();
    return file ? [file] : [];
  });
}

// A file dropped where nothing takes it would open in the window in place of the app.
if (Platform.OS === 'web' && typeof window !== 'undefined') {
  const guard = (e: DragEvent) => {
    if (hasFiles(e)) e.preventDefault();
  };
  window.addEventListener('dragover', guard);
  window.addEventListener('drop', guard);
}

type Options = {
  /** Files pasted into `input`, or dropped on the zone. */
  onFiles: (files: Blob[]) => void;
  /** A paste with no text and no files the page can read: files copied in Explorer may still be there. */
  onCopiedFiles: () => void;
  /** Where drops land: the whole window, or just the box itself. */
  dropZone: 'window' | RefObject<unknown>;
  /** Takes drops only while true (a screen that isn't showing leaves them to the one that is). */
  enabled: boolean;
};

/**
 * Pastes and drops of any files on the web (the desktop app). Returns whether files are being
 * dragged over the zone, for a hint where they'll land.
 */
export function useWebFileAttach(input: RefObject<unknown>, { onFiles, onCopiedFiles, dropZone, enabled }: Options) {
  const latest = useRef({ onFiles, onCopiedFiles });
  useEffect(() => {
    latest.current = { onFiles, onCopiedFiles };
  });
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const node = input.current as HTMLElement | null;
    if (Platform.OS !== 'web' || !node) return;
    const paste = (e: ClipboardEvent) => {
      const data = e.clipboardData;
      // A copy that has text too, as from a spreadsheet, pastes as its text.
      if (data?.getData('text/plain')) return;
      const files = Array.from(data?.files ?? []);
      if (files.length) {
        e.preventDefault();
        latest.current.onFiles(files);
      } else if (isDesktop() && !isWebClient()) {
        latest.current.onCopiedFiles();
      }
    };
    node.addEventListener('paste', paste);
    return () => node.removeEventListener('paste', paste);
  }, [input]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !enabled) return;
    const zone = dropZone === 'window' ? window : (dropZone.current as HTMLElement | null);
    if (!zone) return;
    // Enter and leave fire for every element crossed; the count is how deep inside the zone it is.
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      depth = 0;
      setDragging(false);
      if (!hasFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      // A box inside the window's zone (the side chat's) keeps its drop from the window's.
      e.stopPropagation();
      const files = droppedFiles(e.dataTransfer);
      if (files.length) latest.current.onFiles(files);
    };
    // Any drop ends the drag, also one a box inside the zone kept to itself; it reaches the window first.
    const reset = () => {
      depth = 0;
      setDragging(false);
    };
    const add = zone.addEventListener.bind(zone) as (type: string, fn: (e: DragEvent) => void) => void;
    const remove = zone.removeEventListener.bind(zone) as (type: string, fn: (e: DragEvent) => void) => void;
    add('dragenter', enter);
    add('dragover', over);
    add('dragleave', leave);
    add('drop', drop);
    window.addEventListener('drop', reset, true);
    window.addEventListener('dragend', reset, true);
    return () => {
      remove('dragenter', enter);
      remove('dragover', over);
      remove('dragleave', leave);
      remove('drop', drop);
      window.removeEventListener('drop', reset, true);
      window.removeEventListener('dragend', reset, true);
      setDragging(false);
    };
  }, [dropZone, enabled]);

  return dragging;
}
