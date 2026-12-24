import { runScript } from '../runtime';
import type { Workspace } from '../workspace';

/** Text handling the file tools share, on the workspace and on other devices (lib/devices/tools). */

// Results above this are cut down to their head and tail before going back to the model.
export const MAX_OUTPUT_CHARS = 30_000;
// A read that says how many lines it wants may go past that, as far as the budget has room for.
const MAX_PAGE_CHARS = 60_000;
export const DEFAULT_READ_LINES = 2000;
export const MAX_LINE_CHARS = 2000;
// Files above this aren't scanned by search_files or decoded as text by read_file.
export const MAX_TEXT_BYTES = 10 * 1024 * 1024;
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i;
export const SKIP_SEARCH_EXT = /\.(png|jpe?g|gif|webp|bmp|heic|heif|ico|pdf|zip|gz|tgz|7z|rar|docx|xlsx|pptx|odt|ods|odp|epub|mp[34]|mov|wav|ogg|woff2?|ttf|otf|so|dex|apk|bin|db|sqlite)$/i;


export function clip(text: string, max = MAX_OUTPUT_CHARS) {
  if (text.length <= max) return text;
  const head = text.slice(0, Math.floor(max * 0.7));
  const tail = text.slice(-Math.floor(max * 0.25));
  return `${head}\n\n[… ${text.length - head.length - tail.length} characters omitted …]\n\n${tail}`;
}

/** Characters a result asked for by size may hold: about a tenth of a `budget` in tokens, within bounds. */
export const pageChars = (budget: number | undefined) =>
  Math.round(Math.min(MAX_PAGE_CHARS, Math.max(MAX_OUTPUT_CHARS, (budget || 0) * 0.4)));

export function isBinary(bytes: Uint8Array) {
  const n = Math.min(bytes.length, 8000);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

/**
 * Lines from `offset` with their numbers, stopping at a whole line once the output would pass
 * `max` characters, so the "read on" offset never skips anything. It says so when that cut the read short.
 */
export function numbered(text: string, offset: number, limit: number, max = MAX_OUTPUT_CHARS) {
  const lines = text.split(/\r?\n/);
  const start = Math.max(1, offset);
  const width = String(Math.min(lines.length, start + limit - 1)).length;
  const out: string[] = [];
  let size = 0;
  let full = false;
  for (let i = start - 1; i < Math.min(lines.length, start - 1 + limit); i++) {
    const l = lines[i];
    const line = `${String(i + 1).padStart(width)}\t${l.length > MAX_LINE_CHARS ? l.slice(0, MAX_LINE_CHARS) + '…' : l}`;
    if (out.length && size + line.length + 1 > max - 300) {
      full = true;
      break;
    }
    out.push(line);
    size += line.length + 1;
  }
  const end = start + out.length - 1;
  const more = end < lines.length ? `\n\n[Lines ${start}-${end} of ${lines.length}${full ? `; stopped at the ${Math.round(max / 1000)}K-character limit for one read` : ''}. Pass offset=${end + 1} to read on.]` : '';
  return { body: out.join('\n') + more, total: lines.length };
}

/** The lines a read_file call asks for. One that gives a `limit` gets a bigger page than the default. */
export function readLines(text: string, input: { offset?: unknown; limit?: unknown }, budget: number | undefined) {
  const limit = Math.floor(Number(input.limit));
  const asked = limit > 0;
  return numbered(text, Math.max(1, Number(input.offset) || 1), asked ? limit : DEFAULT_READ_LINES, asked ? pageChars(budget) : MAX_OUTPUT_CHARS).body;
}

export async function readPdf(ws: Workspace, path: string, offset: number, limit: number, signal: AbortSignal) {
  const code = `
import json, pypdf
reader = pypdf.PdfReader(${JSON.stringify(path)})
total = len(reader.pages)
start = max(1, ${offset})
end = min(total, start + ${limit} - 1)
print(f"[PDF: {total} pages; showing {start}-{end}]")
for i in range(start - 1, end):
    print(f"\\n--- Page {i + 1} ---")
    print(reader.pages[i].extract_text() or "[no extractable text on this page]")
if end < total:
    print(f"\\n[Pass offset={end + 1} to read further pages.]")
`;
  const r = await runScript({ lang: 'python', code, packages: ['pypdf'], timeoutMs: 120_000, signal, workspace: ws });
  if (r.error) {
    throw new Error(
      `Could not extract the PDF's text: ${r.error}\nWrite a run_python script (pypdf, pdfminer.six or pymupdf) to process it instead.`
    );
  }
  const text = r.stdout.trim();
  const sparse = text.replace(/\[[^\]]*\]|--- Page \d+ ---/g, '').trim().length < 20;
  return sparse
    ? `${text}\n\n[Little or no text was found; this may be a scanned PDF. Render pages to images with run_python (e.g. pymupdf) and read the images.]`
    : text;
}
