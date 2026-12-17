/**
 * Text the user selected inside a framed page (a widget's iframe, see ./react-native-webview), as
 * the page reports it to the app. Selections inside an iframe never show in the parent's
 * window.getSelection(), so the desktop's selection toolbar (components/desktop/SelectionMenu)
 * learns of them here instead.
 */

/** Longest selection a page may report; past this it's cut. */
const MAX_TEXT = 100_000;

export type FrameSelection = {
  /** The iframe the text is in, to place the toolbar over it and find the chat it's in. */
  frame: HTMLIFrameElement;
  text: string;
  /** The selection's box in the frame's own coordinates. */
  rect: { left: number; top: number; right: number; bottom: number };
  /** Selects everything in the page. */
  selectAll: () => void;
  /** Clears the page's selection. */
  clear: () => void;
};

let current: FrameSelection | null = null;
const listeners = new Set<() => void>();

export function getFrameSelection() {
  return current;
}

/** Calls back whenever a frame's selection changes or ends; returns the unsubscribe. */
export function onFrameSelection(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function set(next: FrameSelection | null) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

/** Forgets the selection, without touching the page's own (the toolbar was dismissed). */
export function dropFrameSelection() {
  set(null);
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * What a page reported: `{ text, rect: [left, top, right, bottom] }`, or no text when its
 * selection ended. A selection is taken only while the user is acting in the frame (`activated`),
 * so a page can't put up the toolbar by itself; an end is always taken.
 */
export function reportFrameSelection(
  frame: HTMLIFrameElement,
  report: unknown,
  activated: boolean,
  actions: { selectAll: () => void; clear: () => void }
) {
  const r = report as { text?: unknown; rect?: unknown } | null;
  const text = typeof r?.text === 'string' ? r.text.slice(0, MAX_TEXT) : '';
  const rect = Array.isArray(r?.rect) && r.rect.length === 4 && r.rect.every(finite) ? (r.rect as number[]) : null;
  if (!text.trim() || !rect) {
    // Only the frame that has the selection can end it.
    if (current?.frame === frame) set(null);
    return;
  }
  if (!activated) return;
  set({ frame, text, rect: { left: rect[0], top: rect[1], right: rect[2], bottom: rect[3] }, ...actions });
}

/**
 * Script for the framed page: reports its selection to the app as the user finishes making it
 * (mouse up, Shift with the arrows, Ctrl+A), and an end to it as soon as it collapses. `post`
 * names the page's function that sends a message to the app.
 */
export function selectionReporter(post: string) {
  return `(function(){
var shown=false;
function report(){var s=getSelection(),t=s&&s.rangeCount&&!s.isCollapsed?s.toString():'';
if(!t.trim()){if(shown){shown=false;${post}({selection:{text:''}})}return}
var b=s.getRangeAt(0).getBoundingClientRect();shown=true;${post}({selection:{text:t,rect:[b.left,b.top,b.right,b.bottom]}})}
var later=function(){setTimeout(report,0)};
document.addEventListener('mousedown',function(){if(shown){shown=false;${post}({selection:{text:''}})}},true);
document.addEventListener('mouseup',later,true);
document.addEventListener('keyup',function(e){if(e.shiftKey||e.key==='Shift'||((e.ctrlKey||e.metaKey)&&(e.key==='a'||e.key==='A')))later()},true);
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&shown){var s=getSelection();s&&s.removeAllRanges()}},true);
document.addEventListener('selectionchange',function(){if(shown){var s=getSelection();if(!s||s.isCollapsed)report()}});
window.addEventListener('scroll',function(){if(shown)report()},true);
window.__clankerSelection={selectAll:function(){var s=getSelection();if(!s||!document.body)return;s.selectAllChildren(document.body);report()},
clear:function(){var s=getSelection();s&&s.removeAllRanges();shown=false}};
})();`;
}
