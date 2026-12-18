/** Text placement and merging for dictation. Pure functions, no platform APIs. */

const NO_SPACE_BEFORE = /[(\[{"'“‘/\\@-]$/;
const NO_SPACE_AFTER = /^[)\]}"'”’,.;:!?…]/;

/** Whether `insert` needs a space between `before` and itself. */
export function needsSpace(before: string, insert: string) {
  if (!before || !insert) return false;
  if (/\s$/.test(before) || /^\s/.test(insert)) return false;
  if (NO_SPACE_BEFORE.test(before) || NO_SPACE_AFTER.test(insert[0])) return false;
  return true;
}

/** Joins committed and partial transcript parts with single spaces, keeping paragraphs. */
export function joinTranscript(parts: string[]) {
  let out = '';
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (!out) out = part;
    else if (/\n$/.test(out)) out += part;
    else out += (needsSpace(out, part) ? ' ' : '') + part;
  }
  return out;
}

/** The draft text with the dictation inserted at `anchor`. `anchor` is an index into `base`. */
export function applyDictation(base: string, anchor: number, committed: string, partial = '') {
  const at = Math.max(0, Math.min(base.length, Math.round(anchor)));
  const before = base.slice(0, at);
  const after = base.slice(at);
  const spoken = joinTranscript([committed, partial]);
  if (!spoken) return base;
  const lead = needsSpace(before, spoken) ? ' ' : '';
  const trail = after && needsSpace(spoken, after) && !/^\s/.test(after) ? ' ' : '';
  return before + lead + spoken + trail + after;
}

/**
 * Where a dictation starts: the draft with any selected range removed, and the anchor index.
 * With nothing selected the anchor is the cursor, or the end of the draft when the selection is unknown.
 */
export function anchorFor(base: string, selection: { start: number; end: number } | null | undefined) {
  if (!selection) return { base, anchor: base.length };
  const start = Math.max(0, Math.min(base.length, selection.start));
  const end = Math.max(start, Math.min(base.length, selection.end));
  return { base: base.slice(0, start) + base.slice(end), anchor: start };
}

/** Removes markup some models leak into output and tidies spacing without touching words. */
export function cleanTranscript(text: string) {
  return text
    .replace(/<\|[^|>]*\|>/g, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Words worth biasing speech recognition toward: identifiers, names, numbers, jargon. */
export function technicalTerms(text: string, max = 40): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    const t = term.replace(/^[^\w@#]+|[^\w@#]+$/g, '');
    if (t.length < 3 || t.length > 48) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  // Identifiers first: they are the most valuable and the most likely to be mangled.
  for (const m of text.matchAll(/\b[A-Za-z][\w]*(?:[._/#@-][\w]+)+\b/g)) add(m[0]);
  for (const m of text.matchAll(/\b[a-z]+[A-Z][A-Za-z0-9]+\b/g)) add(m[0]);
  for (const m of text.matchAll(/\b[A-Z][a-z]+(?:[A-Z][a-z0-9]+)+\b/g)) add(m[0]);
  // Capitalised words that don't just start a sentence.
  for (const m of text.matchAll(/(?<=[a-z,;]\s)[A-Z][A-Za-z0-9]{2,}\b/g)) add(m[0]);
  // All-caps acronyms and things with digits (versions, model names).
  for (const m of text.matchAll(/\b(?:[A-Z]{2,}\d*|[A-Za-z]+\d+(?:\.\d+)*)\b/g)) add(m[0]);
  return out.slice(0, max);
}

/** Keeps a vocabulary prompt within the budget, dropping whole terms from the end. */
export function clipTerms(terms: string[], maxChars: number) {
  const out: string[] = [];
  let used = 0;
  for (const raw of terms) {
    const t = raw.trim();
    if (!t) continue;
    const cost = t.length + 2;
    if (used + cost > maxChars) break;
    out.push(t);
    used += cost;
  }
  return out;
}

/** The prompt handed to engines and polish: terms as a comma list after a short framing line. */
export function formatSpeechPrompt(terms: string[], maxChars = 600) {
  const kept = clipTerms(terms, Math.max(60, maxChars - 44));
  if (!kept.length) return '';
  return `Technical terms and names likely to be spoken: ${kept.join(', ')}.`;
}
