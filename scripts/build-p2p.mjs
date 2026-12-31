#!/usr/bin/env node
/**
 * Builds the Rust libraries of the phone app, for the next Android build to pack: reaching paired
 * devices from any network (desktop/p2p-android, into modules/clanker-host) and linking WhatsApp on
 * the phone (desktop/whatsapp-android, into modules/clanker-whatsapp). Without one of them the app
 * builds and works as usual, and doesn't offer what it's for.
 *
 * Needs Rust (rustup) and the Android NDK.
 * Usage: npm run build:p2p [-- --abi arm64-v8a,x86_64] [--only p2p|whatsapp]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jniLibs = (module) => path.join(root, 'modules', module, 'android', 'src', 'main', 'jniLibs');
const LIBS = {
  p2p: { crate: 'clanker-p2p-android', file: 'libclanker_p2p.so', profile: 'release', out: jniLibs('clanker-host') },
  whatsapp: { crate: 'clanker-whatsapp-android', file: 'libclanker_whatsapp_android.so', profile: 'phone', out: jniLibs('clanker-whatsapp') },
};
/** The lowest Android version the app runs on (Expo's minSdkVersion). */
const API = 24;
const ABIS = {
  'arm64-v8a': { target: 'aarch64-linux-android', clang: 'aarch64-linux-android' },
  'armeabi-v7a': { target: 'armv7-linux-androideabi', clang: 'armv7a-linux-androideabi' },
  x86_64: { target: 'x86_64-linux-android', clang: 'x86_64-linux-android' },
  x86: { target: 'i686-linux-android', clang: 'i686-linux-android' },
};

function ndk() {
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'), path.join(os.homedir(), 'Library', 'Android', 'sdk'), path.join(os.homedir(), 'Android', 'Sdk')];
  const all = [process.env.ANDROID_NDK_HOME, ...sdks.filter(Boolean).flatMap((sdk) => {
    const dir = path.join(sdk, 'ndk');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((v) => path.join(dir, v)) : [];
  })];
  const found = all.find((dir) => dir && fs.existsSync(path.join(dir, 'toolchains')));
  if (!found) throw new Error('No Android NDK found. Install one in Android Studio (SDK Manager → SDK Tools → NDK), or set ANDROID_NDK_HOME.');
  return found;
}

function run(command, args, env = {}) {
  const r = spawnSync(command, args, { cwd: path.join(root, 'desktop'), stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${command} ${args[0]} failed (${r.status}).`);
}

const at = process.argv.indexOf('--abi');
const wanted = at > 0 ? process.argv[at + 1].split(',') : Object.keys(ABIS);
const only = process.argv.indexOf('--only');
const libs = only > 0 ? process.argv[only + 1].split(',').map((name) => {
  if (!LIBS[name]) throw new Error(`Unknown library ${name}. One of: ${Object.keys(LIBS).join(', ')}.`);
  return LIBS[name];
}) : Object.values(LIBS);
const host = { win32: 'windows-x86_64', darwin: 'darwin-x86_64' }[process.platform] ?? 'linux-x86_64';
const bin = path.join(ndk(), 'toolchains', 'llvm', 'prebuilt', host, 'bin');
const win = process.platform === 'win32';

for (const abi of wanted) {
  const { target, clang } = ABIS[abi] ?? {};
  if (!target) throw new Error(`Unknown ABI ${abi}. One of: ${Object.keys(ABIS).join(', ')}.`);
  run('rustup', ['target', 'add', target]);
  // The NDK's clang itself with the target as a flag: its per-target wrappers are .cmd files on Windows.
  const compiler = path.join(bin, win ? 'clang.exe' : 'clang');
  const aim = `--target=${clang}${API}`;
  const name = target.replace(/-/g, '_');
  const env = {
    [`CC_${name}`]: compiler,
    [`CFLAGS_${name}`]: aim,
    [`AR_${name}`]: path.join(bin, win ? 'llvm-ar.exe' : 'llvm-ar'),
    [`CARGO_TARGET_${name.toUpperCase()}_LINKER`]: compiler,
    // Android 15 and later may use 16 KB memory pages.
    [`CARGO_TARGET_${name.toUpperCase()}_RUSTFLAGS`]: `-Clink-arg=${aim} -Clink-arg=-Wl,-z,max-page-size=16384`,
  };
  for (const { crate, file, profile, out } of libs) {
    run('cargo', ['build', '--profile', profile, '-p', crate, '--target', target], env);
    const to = path.join(out, abi);
    fs.mkdirSync(to, { recursive: true });
    fs.copyFileSync(path.join(root, 'desktop', 'target', target, profile, file), path.join(to, file));
    console.log(`${abi}: ${file}, ${(fs.statSync(path.join(to, file)).size / 1e6).toFixed(1)} MB`);
  }
}
