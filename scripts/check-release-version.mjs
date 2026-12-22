#!/usr/bin/env node
/**
 * Stops a build from landing on the wrong release: the tag being built has to name the version in
 * app.json. A tag with a suffix (v1.3.0-beta.34-ci1) is that same build tried out on a runner, so it
 * passes and says so, as does a later build of a version already out (v1.3.0-beta.34+build.1). A
 * branch is not a release at all, so it only says so. Run by the release workflow before uploading,
 * or by hand:
 *
 *   node scripts/check-release-version.mjs v1.3.0-beta.34
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ref = process.argv[2] ?? '';
const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).expo.version;

if (!ref.startsWith('v')) {
  console.log(`${ref || 'This ref'} is not a tag, so it is not tied to a version.`);
} else if (ref === `v${version}`) {
  console.log(`Building ${ref}, which matches app.json.`);
} else if (ref.startsWith(`v${version}-`)) {
  console.log(`Building ${ref}, a try-out of v${version}.`);
} else if (ref.startsWith(`v${version}+`)) {
  console.log(`Building ${ref}, a later build of v${version}.`);
} else {
  console.error(`${ref} is not v${version}, the version in app.json. Bump app.json on the tagged commit, or build the tag that matches it.`);
  process.exit(1);
}
