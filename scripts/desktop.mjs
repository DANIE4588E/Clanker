#!/usr/bin/env node
// Runs or builds the desktop app (desktop/app, Tauri) with the version from app.json, so the phone
// and desktop apps always carry the same one.
//
//   npm run desktop:dev     the app against the Expo web dev server, with live reload
//   npm run desktop:build   an installer in desktop/target/release/bundle/nsis
//   npm run desktop:host -- --data <dir> --share <folder> --lan --pair
//                           the host alone, without a window (for a computer that only lends its files)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const [mode = 'dev', ...rest] = process.argv.slice(2);
const version = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo.version;

// Tauri's CLI calls cargo, which rustup puts in ~/.cargo/bin; a shell opened before installing Rust
// doesn't have it on PATH yet.
const cargoBin = join(homedir(), '.cargo', 'bin');
const env = { ...process.env };
if (existsSync(cargoBin) && !(env.PATH ?? env.Path ?? '').includes(cargoBin)) {
  const key = 'Path' in env ? 'Path' : 'PATH';
  env[key] = `${cargoBin}${delimiter}${env[key] ?? ''}`;
}

function run(command, args, cwd) {
  const r = spawnSync(command, args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' });
  process.exit(r.status ?? 1);
}

// Merged over tauri.conf.json. A file, since JSON on a Windows command line needs fragile quoting.
const config = join(tmpdir(), 'clanker-tauri-version.json');
writeFileSync(config, JSON.stringify({ version }));
switch (mode) {
  case 'dev':
  case 'build':
    run('npx', ['tauri', mode, '--config', `"${config}"`, ...rest], join(root, 'desktop', 'app'));
    break;
  case 'host':
    run('cargo', ['run', '--release', '-p', 'clanker-host-headless', '--', ...rest], join(root, 'desktop'));
    break;
  default:
    console.error(`Unknown mode "${mode}": use dev, build or host.`);
    process.exit(1);
}
