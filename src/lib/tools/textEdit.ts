/**
 * Text edits that keep a file's line endings. Models see files without their "\r" (read_file shows
 * lines) and write "\n", so on a Windows file with CRLF endings an old_string spanning lines would
 * never match, and new lines would come in with bare LF. Shared by edit_file and write_file, on
 * the workspace and on paired devices.
 */

/** The line ending a text mostly uses ("\n" for none). */
export function lineEnding(text: string): '\r\n' | '\n' {
  const all = text.match(/\n/g)?.length ?? 0;
  const crlf = text.match(/\r\n/g)?.length ?? 0;
  return crlf > all - crlf ? '\r\n' : '\n';
}

const withEnding = (s: string, eol: string) => s.replace(/\r?\n/g, eol);

export type EditResult = { text: string; count: number } | { error: 'missing' } | { error: 'ambiguous'; count: number };

/** Match literal text with LF and CRLF equivalent, even within one match. Keep all
 * untouched bytes, and use each match's own line endings for its replacement. */
export function applyEdit(text: string, oldString: string, newString: string, replaceAll = false): EditResult {
  if (!oldString) return { error: 'missing' };
  const eol = lineEnding(text);
  const needle = withEnding(oldString, '\n');
  const mixed = needle.includes('\n') && text.includes('\r\n');
  const source = mixed ? withEnding(text, '\n') : text;
  // Map normalized offsets back to the original file in one forward pass.
  let extra = 0;
  let next = mixed ? text.indexOf('\r\n') : -1;
  function original(offset: number) {
    while (next >= 0 && next < offset + extra) {
      extra++;
      next = text.indexOf('\r\n', next + 2);
    }
    return offset + extra;
  }
  let count = 0;
  let cursor = 0;
  const chunks: string[] = [];
  for (let at = source.indexOf(needle); at !== -1; at = source.indexOf(needle, at + needle.length)) {
    if (++count > 1 && !replaceAll) continue;
    const start = original(at);
    const end = original(at + needle.length);
    const matched = text.slice(start, end);
    const ending = matched.includes('\n') ? lineEnding(matched) : eol;
    chunks.push(text.slice(cursor, start), withEnding(newString, ending));
    cursor = end;
  }
  if (!count) return { error: 'missing' };
  if (count > 1 && !replaceAll) return { error: 'ambiguous', count };
  return { text: chunks.join('') + text.slice(cursor), count };
}

/**
 * The content to write over a file that had `previous`: in its CRLF line endings when it used them
 * and the new content came with bare LF. New files, and LF files, get the content as given.
 */
export function keepLineEndings(previous: string | null, content: string) {
  if (previous == null || lineEnding(previous) !== '\r\n' || content.includes('\r\n') || !content.includes('\n')) return content;
  return withEnding(content, '\r\n');
}
