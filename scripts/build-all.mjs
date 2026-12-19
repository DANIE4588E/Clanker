#!/usr/bin/env node
/**
 * Builds the Android APKs and the desktop app of the computer you run it on (the Windows installer,
 * or the macOS app's dmg and updater archive), and puts them together in a new folder,
 * `builds/<version>/` (`builds/<version>-2/` and so on when that one exists).
 *
 * The APKs come from build-apk.mjs and the desktop files from desktop.mjs; both take the version
 * from app.json. When one fails the other is still built, and the command exits with an error.
 *
 * Usage:
 *   npm run build:all
 *   npm run build:all -- --only macos          (or windows, or android)
 *   npm run build:all -- --arch arm64-v8a      (other options go to build-apk.mjs)
 *   npm run build:all -- --dry-run
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NSIS_DIR = path.join(ROOT, 'desktop', 'target', 'release', 'bundle', 'nsis');
const MAC_DMG_DIR = path.join(ROOT, 'desktop', 'target', 'release', 'bundle', 'dmg');
const MAC_APP_DIR = path.join(ROOT, 'desktop', 'target', 'release', 'bundle', 'macos');
const TARGETS = ['windows', 'android', 'macos'];
// Each desktop app builds only on its own OS, so the default is android plus the desktop for this
// computer; ask for the other one with --only and it fails there.
const DEFAULT_TARGETS = process.platform === 'darwin' ? ['macos', 'android'] : ['windows', 'android'];

const HELP = `Build the Android APKs and the desktop app for this computer into builds/<version>/.

Usage:
  npm run build:all -- [options]

Options:
  --only <target>  Build just "android", "windows" or "macos"
                   (default: android plus the desktop app for this computer)
  --dry-run        Print what would be built, and where, without building
  -h, --help       Show this help message

Other options go to the APK build, e.g. --arch arm64-v8a, --clean or --install
(see npm run build:apk -- --help). CLANKER_BUILD_DIR replaces builds/.
`;

function parseArgs(argv) {
  const opts = { targets: DEFAULT_TARGETS, dryRun: false, help: false, apkArgs: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg.includes('=') ? arg.slice('--only='.length) : argv[++i];
      if (!TARGETS.includes(value)) throw new Error('--only takes "android", "windows" or "macos".');
      opts.targets = [value];
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      throw new Error('--out is set by this command; set CLANKER_BUILD_DIR to build somewhere other than builds/.');
    } else if (arg === '--preview') {
      throw new Error('There is no preview variant of the desktop app; use npm run build:apk -- --preview.');
    } else opts.apkArgs.push(arg);
  }
  if (opts.apkArgs.length && !opts.targets.includes('android')) {
    throw new Error(`Unknown option for the desktop build: ${opts.apkArgs.join(' ')}`);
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

function buildWindows(outDir, opts, version) {
  if (opts.dryRun) {
    console.log(`Would run desktop.mjs build and copy the ${version} installer from ${NSIS_DIR}`);
    return;
  }
  if (process.platform !== 'win32') throw new Error('The Windows installer can only be built on Windows.');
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
  if (process.platform !== 'darwin') throw new Error('The macOS app can only be built on macOS.');
  const started = Date.now();
  runScript('desktop.mjs', ['build']);
  const artifacts = freshArtifacts([MAC_DMG_DIR, MAC_APP_DIR], version, started, (f) => f.endsWith('.dmg') || f.endsWith('.app.tar.gz'));
  if (!artifacts.length) throw new Error(`No new ${version} dmg or updater archive in ${MAC_DMG_DIR} or ${MAC_APP_DIR}`);
  copyArtifacts(artifacts, outDir);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8')).expo.version;
  const outDir = newFolder(version);
  console.log(`Building Clanker ${version} for ${opts.targets.join(' and ')} into ${outDir}`);
  if (!opts.dryRun) fs.mkdirSync(outDir, { recursive: true });

  const failures = [];
  for (const target of opts.targets) {
    console.log(`\n=== ${target} ===`);
    try {
      if (target === 'android') buildAndroid(outDir, opts);
      else if (target === 'macos') buildMacos(outDir, opts, version);
      else buildWindows(outDir, opts, version);
    } catch (err) {
      failures.push(`${target}: ${err instanceof Error ? err.message : String(err)}`);
      console.error(`\n${failures.at(-1)}`);
    }
  }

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
