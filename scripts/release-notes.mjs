import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Match the whole heading: beta.3 must not pick up beta.34 or Unreleased.
function section(lines, heading) {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start === -1) return '';
  let end = start + 1;
  while (end < lines.length && !/^#\s/.test(lines[end])) end++;
  return lines.slice(start + 1, end).join('\n').trim();
}

/**
 * The changelog's notes for a version. A later build of it (tagged v1.3.0-beta.41+build.1) carries
 * work not under a version yet, so what's under Unreleased comes first.
 */
export function releaseNotes(version, tag = '') {
  const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split(/\r?\n/);
  const own = section(lines, `# Clanker ${version}`);
  const newer = tag.includes('+') ? section(lines, '# Unreleased').replace(/\n+---$/, '') : '';
  return [newer, own].filter(Boolean).join('\n\n---\n\n');
}

// The CI jobs redirect stdout to the file passed to gh release create.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = process.argv[2];
  if (!version) throw new Error('Usage: node scripts/release-notes.mjs <version> [tag]');
  const notes = releaseNotes(version, process.argv[3]);
  if (!notes) console.error(`::warning::No changelog entry for Clanker ${version}; using the release title.`);
  console.log(notes || `Clanker ${version}`);
}
