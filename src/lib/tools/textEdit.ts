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

/**
 * Replaces `oldString` in `text` with `newString` (every occurrence with `replaceAll`, else it must
 * be unique). Matched as written first in the file's line endings, then as given, then with LF
 * (a mixed file's LF stretch); the new text takes the endings of what it replaces.
 */
export function applyEdit(text: string, oldString: string, newString: string, replaceAll = false): EditResult {
  const eol = lineEnding(text);
  const candidates = [...new Set([withEnding(oldString, eol), oldString, withEnding(oldString, '\n')])];
  for (const old of candidates) {
    const count = text.split(old).length - 1;
    if (!count) continue;
    if (count > 1 && !replaceAll) return { error: 'ambiguous', count };
    const ending = old.includes('\r\n') ? '\r\n' : old.includes('\n') ? '\n' : eol;
    const replacement = withEnding(newString, ending);
    return { text: replaceAll ? text.split(old).join(replacement) : text.replace(old, () => replacement), count };
  }
  return { error: 'missing' };
}

/**
 * The content to write over a file that had `previous`: in its CRLF line endings when it used them
 * and the new content came with bare LF. New files, and LF files, get the content as given.
 */
export function keepLineEndings(previous: string | null, content: string) {
  if (previous == null || lineEnding(previous) !== '\r\n' || content.includes('\r\n') || !content.includes('\n')) return content;
  return withEnding(content, '\r\n');
}
