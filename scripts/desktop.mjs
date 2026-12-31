#!/usr/bin/env node
// Runs or builds the desktop app (desktop/app, Tauri) with the version from app.json, so the phone
// and desktop apps always carry the same one.
//
//   npm run desktop:dev     the app against the Expo web dev server, with live reload
//   npm run desktop:build   Windows: an installer in desktop/target/release/bundle/nsis
//                           macOS: Clanker.app, its dmg, and the updater's .app.tar.gz next to it
//                           Linux: a .deb package in desktop/target/release/bundle/deb
//                           (under desktop/target/<target triple>/release when --target names one)
//   npm run desktop:host -- --data <dir> --share <folder> --lan --pair
//                           the host alone, without a window (for a computer that only lends its files)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const [mode = 'dev', ...rest] = process.argv.slice(2);
const version = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo.version;
const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';

// Tauri's CLI calls cargo, which rustup puts in ~/.cargo/bin; a shell opened before installing Rust
// doesn't have it on PATH yet.
const cargoBin = join(homedir(), '.cargo', 'bin');
const env = { ...process.env };
if (existsSync(cargoBin) && !(env.PATH ?? env.Path ?? '').includes(cargoBin)) {
  const key = 'Path' in env ? 'Path' : 'PATH';
  env[key] = `${cargoBin}${delimiter}${env[key] ?? ''}`;
}

function run(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, env, stdio: 'inherit', shell: windows });
  // A command that never started (npx not on PATH, say) has no status and says nothing itself.
  if (r.error) console.error(r.error.message);
  return r.status ?? 1;
}

// Merged over tauri.conf.json. A file, since JSON on a Windows command line needs fragile quoting.
const config = join(tmpdir(), 'clanker-tauri-version.json');

// The URL schemes the app answers to, which is how a plugin sign-in comes back from the browser. The
// Expo config is what names them — app.json's scheme, plus the reversed Google client ID that
// app.config.js adds when .env.local has one — so the phone and the desktop app answer to the same
// list, from one place.
async function deepLinkSchemes() {
  const { load } = await import('@expo/env');
  load(root, { silent: true });
  const { getConfig } = await import('@expo/config');
  return [getConfig(root, { skipPlugins: true }).exp.scheme].flat().filter(Boolean);
}

// The app's own schemes only: the deep-link plugin needs them, and the host claims them when a
// sign-in starts (desktop/host/src/oauth.rs).
const schemes = mode === 'dev' || mode === 'build' ? await deepLinkSchemes().catch((e) => {
  console.error(`Couldn't read the app's URL schemes from the Expo config: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}) : [];
if (mode === 'dev' || mode === 'build') {
  if (!schemes.length) {
    console.error('The Expo config names no scheme, so a plugin sign-in would have nowhere to come back to.');
    process.exit(1);
  }
  console.log(`deep-link schemes: ${schemes.join(', ')}`);
}
writeFileSync(config, JSON.stringify({ version, plugins: { 'deep-link': { desktop: { schemes } } } }));
// cmd.exe is the only shell here, and it needs the quotes; anywhere else they'd be part of the path.
const configArg = windows ? `"${config}"` : config;

// A bare -- ends Tauri's own flags; everything after it goes to the cargo runner.
function cliArgs(args) {
  const end = args.indexOf('--');
  return end === -1 ? args : args.slice(0, end);
}

// Short flags that take no value, so they can be combined in one token (-db app is --debug
// --bundles app).
const booleanShorts = new Set(['d', 'v']);

// A Tauri CLI option among the arguments passed on to it, as --name value, --name=value, -n value,
// -n=value, -nvalue, or -n at the end of a combined short flag token (-db app). Collects every
// occurrence; values run until the next option, as the CLI itself reads them.
function option(args, long, short) {
  const out = { present: false, values: [] };
  const argv = cliArgs(args);
  const name = short.slice(1);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === long || arg === short) {
      out.present = true;
      while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) out.values.push(argv[++i]);
      continue;
    }
    if (arg.startsWith(`${long}=`)) {
      out.present = true;
      out.values.push(arg.slice(long.length + 1));
      continue;
    }
    if (!arg.startsWith('-') || arg.startsWith('--')) continue;
    // A short option token: -n=value, -nvalue, or -n after boolean flags in the same token.
    const body = arg.slice(1);
    for (let j = 0; j < body.length; j++) {
      const c = body[j];
      if (c === name) {
        out.present = true;
        const attached = body.slice(j + 1);
        if (attached.startsWith('=')) out.values.push(attached.slice(1));
        else if (attached) out.values.push(attached);
        else while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) out.values.push(argv[++i]);
        break;
      }
      // Anything but a boolean flag ends this token for us: the rest is another option's value.
      if (!booleanShorts.has(c)) break;
    }
  }
  return out;
}

// A boolean Tauri CLI flag, including inside a combined short flag token (-db contains -d).
function flag(args, long, short) {
  const argv = cliArgs(args);
  const name = short.slice(1);
  for (const arg of argv) {
    if (arg === long) return true;
    if (!arg.startsWith('-') || arg.startsWith('--')) continue;
    for (const c of arg.slice(1)) {
      if (c === name) return true;
      if (!booleanShorts.has(c)) break;
    }
  }
  return false;
}

// The architecture of the app Tauri built. Without --target, ask rustc for its host triple rather
// than trusting Node's process.arch: an x64 Node under Rosetta on an Apple Silicon Mac would name
// the archive x64 around an arm64 app.
function nativeArch() {
  const r = spawnSync('rustc', ['-vV'], { env, encoding: 'utf8' });
  const host = r.status === 0 ? /^host: (.+?)\r?$/m.exec(r.stdout ?? '')?.[1] : undefined;
  const arch = host?.startsWith('aarch64') ? 'aarch64'
    : host?.startsWith('x86_64') ? 'x64'
    : host?.startsWith('universal') ? 'universal'
    : undefined;
  return arch ?? (process.arch === 'arm64' ? 'aarch64' : 'x64');
}

// Tauri's updater on macOS installs the app from a .app.tar.gz. The system tar (bsdtar) keeps
// symlinks and permissions, and COPYFILE_DISABLE leaves out the ._ files macOS would add.
function packApp(bundleDir, arch) {
  const appDir = join(bundleDir, 'macos');
  const tarGz = join(appDir, `Clanker_${version}_${arch}.app.tar.gz`);
  const r = spawnSync('tar', ['-czf', tarGz, '-C', appDir, 'Clanker.app'], { env: { ...env, COPYFILE_DISABLE: '1' } });
  if (r.status !== 0) {
    const why = r.error ? r.error.message : r.stderr?.toString().trim() || `tar exited with ${r.status}`;
    console.error(`Couldn't pack Clanker.app into ${tarGz}: ${why}`);
    return 1;
  }
  const dmg = join(bundleDir, 'dmg', `Clanker_${version}_${arch}.dmg`);
  if (existsSync(dmg)) console.log(`dmg: ${dmg}`);
  console.log(`updater: ${tarGz}`);
  return 0;
}

switch (mode) {
  case 'dev':
    process.exitCode = run('npx', ['tauri', 'dev', '--config', configArg, ...rest], join(root, 'desktop', 'app'));
    break;
  case 'build': {
    // tauri.macos.conf.json lists the macOS bundle targets (app, dmg) and Tauri merges it in on
    // macOS, so this passes no --bundles of its own.
    const target = option(rest, '--target', '-t').values[0] ?? null;
    // Tauri builds into desktop/target/release, or desktop/target/<target triple>/release when
    // --target names one, and names the dmg and the updater archive after the architecture it built
    // for.
    const bundleDir = join(root, 'desktop', 'target', ...(target ? [target] : []), 'release', 'bundle');
    const requested = option(rest, '--bundles', '-b');
    const bundles = requested.values.flatMap((v) => v.split(',')).map((b) => b.trim().toLowerCase()).filter(Boolean);
    const noBundle = cliArgs(rest).includes('--no-bundle');
    const debug = flag(rest, '--debug', '-d');
    if (mac && debug) {
      console.log('Note: a --debug build goes to target/debug rather than the release bundle, so Clanker.app is not packed for the updater.');
    }
    // Taken before the build, to tell an app built now from one an earlier build left behind.
    const started = Date.now();
    const status = run('npx', ['tauri', 'build', '--config', configArg, ...rest], join(root, 'desktop', 'app'));
    process.exitCode = status;
    if (status !== 0 || !mac) break;
    // Pack only an app bundle this run built: --no-bundle and --debug make none, and Tauri deletes
    // Clanker.app when a dmg is built without the app bundle in the list.
    if (noBundle || debug || (requested.present && !bundles.includes('app'))) break;
    const app = join(bundleDir, 'macos', 'Clanker.app');
    if (!existsSync(app) || statSync(app).mtimeMs < started - 2000) {
      console.error(`No fresh Clanker.app at ${app}, so nothing was packed for the updater.`);
      process.exitCode = 1;
      break;
    }
    const arch = target?.startsWith('aarch64') ? 'aarch64'
      : target?.startsWith('x86_64') ? 'x64'
      : target?.startsWith('universal') ? 'universal'
      : nativeArch();
    process.exitCode = packApp(bundleDir, arch);
    break;
  }
  case 'host':
    process.exitCode = run('cargo', ['run', '--release', '-p', 'clanker-host-headless', '--', ...rest], join(root, 'desktop'));
    break;
  default:
    console.error(`Unknown mode "${mode}": use dev, build or host.`);
    process.exit(1);
}
