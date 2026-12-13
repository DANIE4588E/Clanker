/**
 * Builds the copy of a page that check_page loads: the probe goes first, and the page's own classic
 * scripts from the workspace are written into it. Chromium hides the message and place of an error
 * thrown by a script loaded from another file:// URL ("Script error."), so scripts that stay
 * separate files would fail without saying why. Each written-in script keeps its name through a
 * sourceURL, so errors still point at js/game.js:120 rather than the page.
 *
 * No app imports here, so it can be tested on its own.
 */

type Edit = { start: number; end: number; text: string };

export type PreparedPage = {
  html: string;
  /** Scripts written into the page, as workspace paths. */
  inlined: string[];
  /** Line in the prepared page → line in the original, for errors in the page's own inline scripts. */
  originalLine: (line: number) => number;
};

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const COMMENT = /<!--[\s\S]*?-->/g;

const attr = (attrs: string, name: string) =>
  attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((v) => v != null);
const hasAttr = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}(?=[\\s=>/]|$)`, 'i').test(attrs);

/** The workspace path a page-relative URL points to, or null for URLs elsewhere. */
export function resolveBeside(pagePath: string, url: string): string | null {
  const clean = url.trim().replace(/[?#].*$/, '');
  if (!clean || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(clean)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }
  const parts = decoded.startsWith('/') ? [] : pagePath.split('/').slice(0, -1);
  for (const seg of decoded.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/') || null;
}

/** Where the probe tag goes: at the start of <head> (after <html> if there is none), else after the doctype. */
function probeAt(html: string) {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return head.index + head[0].length;
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return root.index + root[0].length;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? doctype[0].length : 0;
}

const countLines = (s: string) => (s.match(/\n/g) ?? []).length;

export function preparePage(
  html: string,
  pagePath: string,
  probeTag: string,
  readScript: (workspacePath: string) => string | null
): PreparedPage {
  const edits: Edit[] = [];
  const inlined: string[] = [];
  const deferred: string[] = [];
  // Script tags inside comments don't run; leave them alone.
  const commented: [number, number][] = [];
  for (const m of html.matchAll(COMMENT)) commented.push([m.index!, m.index! + m[0].length]);
  const inComment = (i: number) => commented.some(([a, b]) => i >= a && i < b);

  for (const m of html.matchAll(SCRIPT)) {
    const attrs = m[1];
    if (inComment(m.index!)) continue;
    const src = attr(attrs, 'src');
    if (!src) continue;
    const type = (attr(attrs, 'type') ?? '').trim().toLowerCase();
    // Modules can't be written in (their imports would break), and other types don't run.
    if (type && !/^(text|application)\/(javascript|ecmascript)$/.test(type)) continue;
    const path = resolveBeside(pagePath, src);
    if (!path) continue;
    const code = readScript(path);
    // A missing file stays a tag, so the check reports it as failing to load, as it would for the user.
    if (code == null) continue;
    inlined.push(path);
    const body = `<script>${code.replace(/<\/script/gi, '<\\/script')}\n//# sourceURL=${path}\n</script>`;
    if (hasAttr(attrs, 'defer') || hasAttr(attrs, 'async')) {
      // These run once the page is parsed: move them to the end, in order.
      edits.push({ start: m.index!, end: m.index! + m[0].length, text: '' });
      deferred.push(body);
    } else {
      edits.push({ start: m.index!, end: m.index! + m[0].length, text: body });
    }
  }

  const at = probeAt(html);
  edits.push({ start: at, end: at, text: probeTag });
  if (deferred.length) {
    const close = html.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
    const end = close >= 0 ? close : html.length;
    edits.push({ start: end, end, text: deferred.join('') });
  }
  edits.sort((a, b) => a.start - b.start || (a.text === probeTag ? -1 : 1));

  let out = '';
  let pos = 0;
  // For mapping lines back: where each edit starts in the original and the output, and its size.
  const marks: { outLine: number; origLine: number; inserted: number; removed: number }[] = [];
  for (const e of edits) {
    out += html.slice(pos, e.start);
    marks.push({
      outLine: countLines(out) + 1,
      origLine: countLines(html.slice(0, e.start)) + 1,
      inserted: countLines(e.text),
      removed: countLines(html.slice(e.start, e.end)),
    });
    out += e.text;
    pos = e.end;
  }
  out += html.slice(pos);

  const originalLine = (line: number) => {
    let shift = 0;
    for (const m of marks) {
      if (line < m.outLine) break;
      // Inside text that was put in: the nearest original line is where it went.
      if (line <= m.outLine + m.inserted && m.inserted > 0) return m.origLine;
      shift = m.outLine + m.inserted - (m.origLine + m.removed);
    }
    return line - shift;
  };

  return { html: out, inlined, originalLine };
}
