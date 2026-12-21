import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Match the whole heading: beta.3 must not pick up beta.34 or Unreleased.
export function releaseNotes(version) {
  const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `# Clanker ${version}`);
  if (start === -1) return '';
  let end = start + 1;
  while (end < lines.length && !/^#\s/.test(lines[end])) end++;
  return lines.slice(start + 1, end).join('\n').trim();
}

// The CI jobs redirect stdout to the file passed to gh release create.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = process.argv[2];
  if (!version) throw new Error('Usage: node scripts/release-notes.mjs <version>');
  const notes = releaseNotes(version);
  if (!notes) console.error(`::warning::No changelog entry for Clanker ${version}; using the release title.`);
  console.log(notes || `Clanker ${version}`);
}
