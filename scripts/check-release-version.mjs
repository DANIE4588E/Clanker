#!/usr/bin/env node
/**
 * Stops a build from landing on the wrong release: the tag being built has to name the version in
 * app.json. The release workflow runs it before uploading; a branch is not a release, so it only
 * says so and passes.
 *
 * Usage: node scripts/check-release-version.mjs v1.3.0-beta.34
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ref = process.argv[2] ?? '';
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).expo.version;

if (!ref.startsWith('v')) {
  console.log(`${ref || 'This ref'} is not a tag, so it is not tied to a version.`);
} else if (ref !== `v${version}`) {
  console.error(`${ref} is not v${version}, the version in app.json. Bump app.json on the tagged commit, or build the tag that matches it.`);
  process.exit(1);
} else {
  console.log(`Building ${ref}, which matches app.json.`);
}
