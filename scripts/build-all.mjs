#!/usr/bin/env node
/**
 * Builds the Android APKs and the Windows installer, and puts them together in a new folder,
 * `builds/<version>/` (`builds/<version>-2/` and so on when that one exists).
 *
 * The APKs come from build-apk.mjs and the installer from desktop.mjs; both take the version from
 * app.json. When one fails the other is still built, and the command exits with an error.
 *
 * Usage:
 *   npm run build:all
 *   npm run build:all -- --only windows        (or android)
 *   npm run build:all -- --arch arm64-v8a      (other options go to build-apk.mjs)
 *   npm run build:all -- --dry-run
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NSIS_DIR = path.join(ROOT, 'desktop', 'target', 'release', 'bundle', 'nsis');
const TARGETS = ['windows', 'android'];

const HELP = `Build the Android APKs and the Windows installer into builds/<version>/.

Usage:
  npm run build:all -- [options]

Options:
  --only <target>  Build just "android" or "windows"
  --dry-run        Print what would be built, and where, without building
  -h, --help       Show this help message

Other options go to the APK build, e.g. --arch arm64-v8a, --clean or --install
(see npm run build:apk -- --help). CLANKER_BUILD_DIR replaces builds/.
`;

function parseArgs(argv) {
  const opts = { targets: TARGETS, dryRun: false, help: false, apkArgs: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--only' || arg.startsWith('--only=')) {
      const value = arg.includes('=') ? arg.slice('--only='.length) : argv[++i];
      if (!TARGETS.includes(value)) throw new Error('--only takes "android" or "windows".');
      opts.targets = [value];
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      throw new Error('--out is set by this command; set CLANKER_BUILD_DIR to build somewhere other than builds/.');
    } else if (arg === '--preview') {
      throw new Error('There is no preview variant of the Windows app; use npm run build:apk -- --preview.');
    } else opts.apkArgs.push(arg);
  }
  if (opts.apkArgs.length && !opts.targets.includes('android')) {
    throw new Error(`Unknown option for the Windows build: ${opts.apkArgs.join(' ')}`);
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

function buildWindows(outDir, opts, version) {
  if (opts.dryRun) {
    console.log(`Would run desktop.mjs build and copy the ${version} installer from ${NSIS_DIR}`);
    return;
  }
  if (process.platform !== 'win32') throw new Error('The Windows installer can only be built on Windows.');
  const started = Date.now();
  runScript('desktop.mjs', ['build']);
  // The folder keeps installers of earlier versions: take only what this build wrote.
  const installers = fs
    .readdirSync(NSIS_DIR)
    .filter((f) => f.includes(`_${version}_`) && f.endsWith('-setup.exe') && fs.statSync(path.join(NSIS_DIR, f)).mtimeMs >= started - 2000);
  if (!installers.length) throw new Error(`No new ${version} installer in ${NSIS_DIR}`);
  for (const f of installers) fs.copyFileSync(path.join(NSIS_DIR, f), path.join(outDir, f));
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
