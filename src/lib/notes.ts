/**
 * Working notes in a reply. With tools, the model is told (tools/prompt.ts) to wrap what it writes
 * while working (what it's about to do, progress) in <note>…</note>, and to keep everything meant
 * for the user outside notes. Notes fold away with the rest of the work; the text around them is
 * the answer. The tags stay in the stored reply, so the model sees its own notes as it wrote them.
 */

const OPEN = '<note>';
const CLOSE = '</note>';

export type NotePiece = { text: string; note: boolean };

/** The [start, end) ranges of fenced code blocks, where a <note> is code being shown, not a note. */
function fences(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  let open: { at: number; mark: string } | null = null;
  const line = /^ {0,3}(`{3,}|~{3,}).*$/gm;
  for (let m = line.exec(text); m; m = line.exec(text)) {
    const mark = m[1];
    if (!open) open = { at: m.index, mark };
    else if (mark[0] === open.mark[0] && mark.length >= open.mark.length && !m[0].trim().slice(mark.length).trim()) {
      ranges.push([open.at, m.index + m[0].length]);
      open = null;
    }
  }
  // A block still streaming runs to the end.
  if (open) ranges.push([open.at, text.length]);
  return ranges;
}

/** The next `tag` at or after `from` that isn't inside fenced code, or -1. */
function find(text: string, tag: string, from: number, code: [number, number][]) {
  for (let at = text.indexOf(tag, from); at >= 0; at = text.indexOf(tag, at + 1)) {
    if (!code.some(([s, e]) => at >= s && at < e)) return at;
  }
  return -1;
}

/** `text` less a tag it ends partway through (a streaming "<no"), so the tag never shows. */
function trimPartial(text: string, tag: string) {
  for (let n = Math.min(tag.length - 1, text.length); n >= 2; n--) {
    if (text.endsWith(tag.slice(0, n))) return text.slice(0, -n);
  }
  return text;
}

/** Splits a stretch of reply text into notes and answer, in order. A note still streaming runs to the end. */
export function splitNotes(text: string): NotePiece[] {
  if (!text.includes('<no')) {
    const plain = trimPartial(text, OPEN);
    return plain.trim() ? [{ text: plain, note: false }] : [];
  }
  const code = fences(text);
  const pieces: NotePiece[] = [];
  let at = 0;
  while (at < text.length) {
    const open = find(text, OPEN, at, code);
    if (open < 0) {
      pieces.push({ text: trimPartial(text.slice(at), OPEN), note: false });
      break;
    }
    if (open > at) pieces.push({ text: text.slice(at, open), note: false });
    const start = open + OPEN.length;
    const close = find(text, CLOSE, start, code);
    if (close < 0) {
      pieces.push({ text: trimPartial(text.slice(start), CLOSE), note: true });
      break;
    }
    pieces.push({ text: text.slice(start, close), note: true });
    at = close + CLOSE.length;
  }
  return pieces.filter((p) => p.text.trim());
}

/** Reply text with its working notes taken out: what to copy, export or preview. */
export function withoutNotes(text: string) {
  if (!text.includes('<no')) return text;
  return splitNotes(text)
    .filter((p) => !p.note)
    .map((p) => p.text)
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The newest note in the text, when nothing but notes has been written: what the model is up to. */
export function onlyNote(text: string): string | null {
  const pieces = splitNotes(text);
  return pieces.length && pieces.every((p) => p.note) ? pieces[pieces.length - 1].text : null;
}
