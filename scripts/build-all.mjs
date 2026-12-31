#!/usr/bin/env node
/**
 * Builds the Android APKs and the desktop installers, puts them in a new folder,
 * `builds/<version>/` (`builds/<version>-2/` and so on when that one exists), and uploads what it
 * built to the GitHub release of that version, publishing the release when it isn't there yet.
 *
 * Each desktop app is built by its own system: the Windows installer by Windows, the dmg and the
 * updater's .app.tar.gz by a Mac, and the .deb by Linux. Whichever ones this machine can't build go
 * to GitHub Actions (.github/workflows/release.yml, which builds the Mac app on a Mac runner,
 * cross-builds the Windows installer on Linux with cargo-xwin, builds the Linux .deb on Linux, and
 * builds the APKs there too from the release key in the repo's secrets). The command starts that
 * run, unless it published the release a moment ago, in which case pushing its tag already started
 * it, waits for it, and ends by listing what the release has, so one run on this PC covers
 * Android, Windows, macOS and Linux. `--only macos` on a Mac builds the dmg there instead. Pushing
 * only the tag gets every platform as well, since CI builds the APKs.
 *
 * The APKs come from build-apk.mjs and the desktop files from desktop.mjs; both take the version from
 * app.json. When one leg fails the others are still built and uploaded, and the command exits with an
 * error.
 *
 * Usage:
 *   npm run build:all
 *   npm run build:all -- --only macos --only android
 *   npm run build:all -- --no-upload                      (just build into builds/)
 *   npm run build:all -- --arch arm64-v8a                 (other options go to build-apk.mjs)
 *   npm run build:all -- --dry-run
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { releaseNotes } from './release-notes.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUNDLE_DIR = path.join(ROOT, 'desktop', 'target', 'release', 'bundle');
const NSIS_DIR = path.join(BUNDLE_DIR, 'nsis');
const MAC_DMG_DIR = path.join(BUNDLE_DIR, 'dmg');
const MAC_APP_DIR = path.join(BUNDLE_DIR, 'macos');
const LINUX_DEB_DIR = path.join(BUNDLE_DIR, 'deb');
const WORKFLOW = 'release.yml';
const TARGETS = ['android', 'windows', 'macos', 'linux'];
// The system that builds each desktop app. Tauri only makes a dmg on macOS, a .deb on Linux, and
// an NSIS installer needs the Windows toolchain (which the workflow cross-builds on Linux).
const OWN_OS = { windows: 'win32', macos: 'darwin', linux: 'linux' };
const BUILDER = { win32: 'Windows', darwin: 'a Mac', linux: 'Linux' };
// Which file on the release shows a target was built.
const ASSET = {
  android: (name, version) => name.startsWith(`clanker-${version}`) && name.endsWith('.apk'),
  windows: (name, version) => name.includes(`_${version}_`) && name.endsWith('-setup.exe'),
  macos: (name, version) => name.includes(`_${version}_`) && name.endsWith('.dmg'),
  linux: (name, version) => name.includes(`_${version}_`) && name.endsWith('.deb'),
};

const HELP = `Build the Android APKs and the desktop installers into builds/<version>/ and put them on the
GitHub release of that version. A desktop app another machine builds is started on GitHub Actions.

Usage:
  npm run build:all -- [options]

Options:
  --only <target>   Build just this target; repeatable ("android", "windows", "macos", "linux")
                    (default: all four)
  --no-upload       Leave the files in builds/ and don't touch the release (needs --no-ci,
                    since Actions uploads what it builds)
  --no-ci           Build the other machine's desktop app here instead of asking Actions,
                    which fails: only its own system makes it
  --no-watch        Start the Actions run without waiting for it
  --dry-run         Print what would be built, published and triggered, without doing it
  -h, --help        Show this help message

Other options go to the APK build, e.g. --arch arm64-v8a, --clean or --install
(see npm run build:apk -- --help). CLANKER_BUILD_DIR replaces builds/.
`;

function parseArgs(argv) {
  const opts = { targets: TARGETS, upload: true, ci: true, watch: true, dryRun: false, help: false, apkArgs: [] };
  const picked = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-upload') opts.upload = false;
    else if (arg === '--no-ci') opts.ci = false;
    else if (arg === '--no-watch') opts.watch = false;
    else if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg.includes('=') ? arg.slice('--only='.length) : argv[++i];
      if (!TARGETS.includes(value)) throw new Error(`--only takes ${TARGETS.map((t) => `"${t}"`).join(', ')}.`);
      if (!picked.includes(value)) picked.push(value);
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      throw new Error('--out is set by this command; set CLANKER_BUILD_DIR to build somewhere other than builds/.');
    } else if (arg === '--preview') {
      throw new Error('There is no preview variant of the desktop app; use npm run build:apk -- --preview.');
    } else opts.apkArgs.push(arg);
  }
  // Keep the order of TARGETS so the run always goes android, windows, macos.
  if (picked.length) opts.targets = TARGETS.filter((t) => picked.includes(t));
  if (opts.apkArgs.length && !opts.targets.includes('android')) {
    throw new Error(`Unknown option for the desktop build: ${opts.apkArgs.join(' ')} (only the APK build takes options)`);
  }
  return opts;
}

function newFolder(version) {
  const base = path.resolve(ROOT, process.env.CLANKER_BUILD_DIR || 'builds');
  for (let n = 1; ; n++) {
    const dir = path.join(base, n > 1 ? `${version}-${n}` : version);
    if (!fs.existsSync(dir)) return dir;
  }
}

function runScript(name, args) {
  const env = { ...process.env };
  // Left over from a preview build in the same terminal. build-apk.mjs sets its own.
  delete env.APP_VARIANT;
  const result = spawnSync(process.execPath, [path.join(import.meta.dirname, name), ...args], { cwd: ROOT, stdio: 'inherit', env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${name} failed (exit code ${result.status ?? result.signal}).`);
}

function buildAndroid(outDir, opts) {
  runScript('build-apk.mjs', ['--out', outDir, ...opts.apkArgs, ...(opts.dryRun ? ['--dry-run'] : [])]);
}

// The bundle folders keep the files of earlier versions and builds, so copy only what this run
// wrote: named for this version, touched after the build started.
function freshArtifacts(dirs, version, started, matches) {
  const found = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.includes(`_${version}_`) || !matches(f)) continue;
      const file = path.join(dir, f);
      if (fs.statSync(file).mtimeMs >= started - 2000) found.push(file);
    }
  }
  return found;
}

function copyArtifacts(files, outDir) {
  for (const f of files) fs.copyFileSync(f, path.join(outDir, path.basename(f)));
}

// Only called for a desktop target this machine builds, since main() routes the others to Actions.
function buildWindows(outDir, opts, version) {
  if (opts.dryRun) {
    console.log(`Would run desktop.mjs build and copy the ${version} installer from ${NSIS_DIR}`);
    return;
  }
  const started = Date.now();
  runScript('desktop.mjs', ['build']);
  const installers = freshArtifacts([NSIS_DIR], version, started, (f) => f.endsWith('-setup.exe'));
  if (!installers.length) throw new Error(`No new ${version} installer in ${NSIS_DIR}`);
  copyArtifacts(installers, outDir);
}

// desktop.mjs builds the app and the dmg (tauri.macos.conf.json lists those targets) and packs the
// .app.tar.gz the updater installs from. The .app itself stays in the bundle folder.
function buildMacos(outDir, opts, version) {
  if (opts.dryRun) {
    console.log(`Would run desktop.mjs build and copy the ${version} dmg from ${MAC_DMG_DIR} and the updater archive from ${MAC_APP_DIR}`);
    return;
  }
  const started = Date.now();
  runScript('desktop.mjs', ['build']);
  const artifacts = freshArtifacts([MAC_DMG_DIR, MAC_APP_DIR], version, started, (f) => f.endsWith('.dmg') || f.endsWith('.app.tar.gz'));
  if (!artifacts.length) throw new Error(`No new ${version} dmg or updater archive in ${MAC_DMG_DIR} or ${MAC_APP_DIR}`);
  copyArtifacts(artifacts, outDir);
}

// desktop.mjs builds the .deb package on Linux (tauri.linux.conf.json lists that target).
function buildLinux(outDir, opts, version) {
  if (opts.dryRun) {
    console.log(`Would run desktop.mjs build and copy the ${version} .deb from ${LINUX_DEB_DIR}`);
    return;
  }
  const started = Date.now();
  runScript('desktop.mjs', ['build']);
  const packages = freshArtifacts([LINUX_DEB_DIR], version, started, (f) => f.endsWith('.deb'));
  if (!packages.length) throw new Error(`No new ${version} .deb in ${LINUX_DEB_DIR}`);
  copyArtifacts(packages, outDir);
}

function gh(args) {
  const result = spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8' });
  if (result.error) throw new Error(`Couldn't run the GitHub CLI: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`gh ${args.join(' ')}: ${(result.stderr || result.stdout || '').trim() || `exit code ${result.status}`}`);
  return (result.stdout ?? '').trim();
}

function ghOk(args) {
  return spawnSync('gh', args, { cwd: ROOT, stdio: 'ignore' }).status === 0;
}

// Uploading and the Actions leg both need a signed-in gh; better to say so before a long build.
function checkGh(opts) {
  if (opts.dryRun || !opts.upload) return;
  const installed = spawnSync('gh', ['--version'], { cwd: ROOT, encoding: 'utf8' });
  if (installed.error) {
    throw new Error('Publishing needs the GitHub CLI: install it (winget install GitHub.cli, or brew install gh), run gh auth login, or pass --no-upload --no-ci.');
  }
  if (!ghOk(['auth', 'status'])) {
    throw new Error('The GitHub CLI is not signed in, so nothing can be published: run gh auth login, or pass --no-upload --no-ci.');
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function releaseExists(tag) {
  return ghOk(['release', 'view', tag]);
}

function git(args) {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (result.error) throw new Error(`Couldn't run git: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${(result.stderr || result.stdout || '').trim() || `exit code ${result.status}`}`);
  return (result.stdout ?? '').trim();
}

// The tag has to sit on the commit that was built, not on an older default branch: Actions checks
// out the tag and compares its app.json with the tag name.
function releaseTarget(tag, version) {
  const head = git(['rev-parse', 'HEAD']);
  const headVersion = JSON.parse(git(['show', `${head}:app.json`])).expo.version;
  if (headVersion !== version) {
    throw new Error(`app.json on HEAD is ${headVersion}, not ${version}. Commit the version bump, push it, then run build:all again.`);
  }
  const onGitHub = spawnSync('gh', ['api', `repos/{owner}/{repo}/commits/${head}`, '--jq', '.sha'], { cwd: ROOT, encoding: 'utf8' });
  if (onGitHub.status !== 0) {
    throw new Error(`Commit ${head.slice(0, 7)} isn't on GitHub yet, so ${tag} can't point at it. Commit and push first, then run build:all again.`);
  }
  return head;
}

// Publishes the release if it isn't out yet, on the commit being built, which also makes the tag
// Actions then builds.
function ensureRelease(tag, version) {
  if (releaseExists(tag)) return false;
  const target = releaseTarget(tag, version);
  const notes = releaseNotes(version);
  const notesFile = path.join(os.tmpdir(), `clanker-release-notes-${version}.md`);
  fs.writeFileSync(notesFile, `${notes || `Clanker ${version}`}\n`);
  const prerelease = /-(?:preview|beta|alpha|rc|canary|dev)/i.test(version) ? ['--prerelease'] : [];
  gh(['release', 'create', tag, '--target', target, '--title', `Clanker ${version}`, '--notes-file', notesFile, ...prerelease]);
  console.log(notes ? `Published ${tag} with the notes from CHANGELOG.md.` : `Published ${tag}.`);
  return true;
}

// Puts what this run built on the release and says whether the release was published just now, which
// is the case where pushing the tag already started the workflow.
function publish(tag, version, outDir, opts, forCi) {
  if (!opts.upload) {
    console.log(`\n--no-upload: the files stay in ${outDir}.`);
    return false;
  }
  console.log(`\n=== Release ${tag} ===`);
  const made = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => fs.statSync(path.join(outDir, f)).isFile()) : [];
  if (opts.dryRun) {
    if (!releaseExists(tag)) console.log(`Would publish ${tag} with the notes from the top of CHANGELOG.md`);
    console.log(made.length ? `Would upload: ${made.join(', ')}` : `Would upload whatever lands in ${outDir}`);
    return false;
  }
  if (!made.length && !forCi) {
    console.log('Nothing was built, so the release is untouched.');
    return false;
  }
  const published = ensureRelease(tag, version);
  if (!made.length) {
    console.log(`Nothing was built here, so ${tag} is left for GitHub Actions to fill.`);
    return published;
  }
  gh(['release', 'upload', tag, ...made.map((f) => path.join(outDir, f)), '--clobber']);
  console.log(`Uploaded: ${made.join(', ')}`);
  console.log('Reruns replace files of the same name, so the release always holds the newest build.');
  return published;
}

// Starts the workflow for a tag that is already out. A tag pushed before the workflow existed (or
// before its latest fixes) can't run its own copy, so fall back to the default branch's copy with
// the tag as its input; either way the jobs check out and build the tag's commit.
function startRun(tag) {
  try {
    gh(['workflow', 'run', WORKFLOW, '--ref', tag]);
    return 'tag';
  } catch (err) {
    try {
      gh(['workflow', 'run', WORKFLOW, '-f', `tag=${tag}`]);
      return 'default';
    } catch (err2) {
      console.error(`${err.message}\n${err2.message}\n${WORKFLOW} has to be on the default branch of the repo before gh can start it by hand.`);
      return null;
    }
  }
}

// The desktop app this machine can't build, built by Actions onto the release just published.
function askCi(tag, ci, opts, published) {
  console.log(`\n=== GitHub Actions: ${ci.join(', ')} ===`);
  if (opts.dryRun) {
    console.log(`Would build ${ci.join(' and ')} on a runner and upload the files to ${tag}`);
    console.log(`(or build them here: gh workflow run ${WORKFLOW} --ref ${tag})`);
    return;
  }
  const sha = gh(['api', `repos/{owner}/{repo}/commits/${tag}`, '--jq', '.sha']);
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() ?? '';
  if (head && sha !== head) {
    console.log(`Note: ${tag} on GitHub is ${sha.slice(0, 7)}, not the ${head.slice(0, 7)} being built here. Actions builds the tagged commit, so push this one and rerun with --only ${ci.join(' --only ')} if they need to match.`);
  }
  // Publishing the release made the tag, and a tag push starts the workflow on its own.
  let started = published ? 'tag' : startRun(tag);
  if (published) console.log(`Publishing ${tag} pushed the tag, which starts ${WORKFLOW}.`);
  else if (!started) return;
  else console.log(`Started ${WORKFLOW} for ${tag}.`);
  if (!opts.watch) {
    console.log(`Not waiting for it: gh run list --workflow ${WORKFLOW}`);
    return;
  }
  let run = waitForRun(tag, sha, started, Date.now());
  if (!run && published) {
    // The tag may have landed on a commit that doesn't carry the workflow.
    console.log(`The tag push started nothing, so starting ${WORKFLOW} by hand.`);
    const since = Date.now();
    started = startRun(tag);
    if (!started) return;
    run = waitForRun(tag, sha, started, since);
  }
  if (!run) {
    console.error(`No Actions run showed up for ${tag}. ${WORKFLOW} has to be on the default branch before gh can start it; start it with gh workflow run ${WORKFLOW} --ref ${tag}.`);
    return;
  }
  console.log(run.url);
  if (spawnSync('gh', ['run', 'watch', String(run.databaseId), '--exit-status'], { cwd: ROOT, stdio: 'inherit' }).status !== 0) {
    console.error(`The Actions run did not end well, so ${ci.join(' and ')} may be missing from ${tag}.`);
  }
}

// A dispatched run takes a few seconds to show up. One dispatched from the default branch with the
// tag as input carries the default branch's commit rather than the tag's, so find the one started
// after the request instead.
function waitForRun(tag, sha, started, since) {
  for (let i = 0; i < 20; i++) {
    sleep(3000);
    if (started === 'default') {
      const raw = gh(['run', 'list', '--workflow', WORKFLOW, '--event', 'workflow_dispatch', '--limit', '10', '--json', 'databaseId,url,headSha,createdAt']);
      const fresh = JSON.parse(raw || '[]').find((r) => new Date(r.createdAt).getTime() >= since - 5000);
      if (fresh) return fresh;
    } else {
      const found = gh(['run', 'list', '--workflow', WORKFLOW, '--commit', sha || tag, '--json', 'databaseId,url', '--jq', '.[0] // empty']);
      if (found) return JSON.parse(found);
    }
  }
  return null;
}

function reportRelease(tag, version, want, opts) {
  if (!opts.upload || opts.dryRun) return;
  let names;
  try {
    names = gh(['release', 'view', tag, '--json', 'assets', '--jq', '.assets[].name']).split('\n').filter(Boolean);
  } catch (err) {
    console.error(err.message);
    return;
  }
  console.log(`\n${tag} has ${names.length} file(s):`);
  for (const name of names) console.log(`  ${name}`);
  const missing = want.filter((t) => !names.some((name) => ASSET[t](name, version)));
  if (missing.length) {
    console.error(`\n${missing.join(', ')} built nothing for ${tag}. Build ${missing.join(' or ')} with npm run build:all -- --only ${missing.join(' --only ')} on ${missing.map((t) => BUILDER[OWN_OS[t]] ?? 'this machine').join(' or ')}, or see gh run list --workflow ${WORKFLOW}.`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).expo.version;
  const tag = `v${version}`;
  const local = [];
  const ci = [];
  for (const target of opts.targets) {
    if (target === 'android' || process.platform === OWN_OS[target]) local.push(target);
    else if (!opts.ci) throw new Error(`${BUILDER[OWN_OS[target]]} builds the ${target} app; drop --no-ci to have GitHub Actions build it.`);
    else ci.push(target);
  }
  if (ci.length && !opts.upload) throw new Error('Actions uploads what it builds onto the release, so --no-upload needs --no-ci too.');
  checkGh(opts);

  const outDir = newFolder(version);
  console.log(`Building Clanker ${version} for ${opts.targets.join(', ')} into ${outDir}`);
  if (ci.length) console.log(`GitHub Actions builds the ${ci.join(' and ')} ${ci.length > 1 ? 'apps' : 'app'} onto ${tag}.`);
  if (!opts.dryRun) fs.mkdirSync(outDir, { recursive: true });

  const failures = [];
  for (const target of local) {
    console.log(`\n=== ${target} ===`);
    try {
      if (target === 'android') buildAndroid(outDir, opts);
      else if (target === 'windows') buildWindows(outDir, opts, version);
      else if (target === 'macos') buildMacos(outDir, opts, version);
      else buildLinux(outDir, opts, version);
    } catch (err) {
      failures.push(`${target}: ${err instanceof Error ? err.message : String(err)}`);
      console.error(`\n${failures.at(-1)}`);
    }
  }

  const published = publish(tag, version, outDir, opts, ci.length > 0);
  if (ci.length) askCi(tag, ci, opts, published);
  reportRelease(tag, version, opts.targets, opts);

  if (!opts.dryRun) {
    const files = fs.readdirSync(outDir);
    if (files.length) {
      console.log(`\nIn ${outDir}:`);
      for (const f of files) console.log(`  ${f} (${(fs.statSync(path.join(outDir, f)).size / (1024 * 1024)).toFixed(1)} MB)`);
    } else fs.rmdirSync(outDir);
  }
  if (failures.length) {
    console.error(`\nFailed:\n  ${failures.join('\n  ')}`);
    process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
