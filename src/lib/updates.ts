import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Directory, File, Paths } from 'expo-file-system';
import { startActivityAsync } from 'expo-intent-launcher';
import { Platform } from 'react-native';
import { desktopConfig } from '@/platform/desktop';
import { invoke } from '@/platform/tauri';
import { ClankerUpdate } from '../../modules/clanker-update';

/**
 * Updates come from the newest GitHub release that has a build for this platform attached, tagged
 * with the app version it carries (`v1.2.0`, `1.2.0` or `v1.2.0-beta.1`), across all the repos below.
 * Pre-releases count only when asked for. Android and the desktop app (Windows and macOS) only:
 * iOS apps can't install themselves, and the desktop app isn't released for other systems.
 *
 * On Windows the build is the installer, `Clanker_1.2.0_x64-setup.exe`; on macOS it is the app
 * archive `Clanker_1.2.0_aarch64.app.tar.gz` (or `_universal.app.tar.gz` for a universal build)
 * that scripts/desktop.mjs packs. The desktop app's
 * window downloads either, for the web version too (store/updates is mirrored). It checks the file
 * against the SHA-256 GitHub lists, then `desktop/app/src/update.rs` runs the installer on Windows,
 * or on macOS extracts the archive, swaps the app bundle and relaunches.
 *
 * On Android a release can carry one APK per CPU ABI (`clanker-1.2.0-arm64-v8a.apk`, see
 * scripts/build-apk.mjs) beside the universal `clanker-1.2.0.apk`; the one for this device's ABI
 * is downloaded when it's there.
 */

const REPOS = ['DANIE4588E/Clanker'];
const CHECK_TIMEOUT = 15_000;
const APK_TYPE = 'application/vnd.android.package-archive';
// Intent.FLAG_GRANT_READ_URI_PERMISSION, so the installer can read the APK through the content URI.
const GRANT_READ = 1;

const onWindows = desktopConfig()?.os === 'windows';
const onMac = Platform.OS === 'web' && desktopConfig()?.os === 'macos';

export const updatesSupported = Platform.OS === 'android' || onWindows || onMac;

/** Whether installing an update closes the app and opens it again by itself, with nothing more to ask. */
export const updateRestartsApp = onWindows || onMac;

// On desktop the installed program's own version comes first: it's what an update replaces, so going
// by it, an update that's been installed is never offered again.
export const currentVersion = desktopConfig()?.version ?? Constants.expoConfig?.version ?? '0.0.0';

export type Release = {
  version: string;
  /** Release notes, as written on GitHub (Markdown). */
  notes: string;
  url: string;
  /** In bytes, for progress when the download doesn't report its length. */
  size: number;
  /** The file's SHA-256 in hex, as GitHub worked it out. */
  sha256?: string;
};

/**
 * A version's numeric parts and its pre-release tag (`beta.1` in `1.2.0-beta.1`), ignoring a
 * leading `v` and build metadata after a `+`.
 */
function parse(version: string) {
  const [core, pre = ''] = version.replace(/^v/i, '').split('+')[0].split(/-(.*)/);
  return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre: pre ? pre.split('.') : [] };
}

/** Semver order: `1.2.0-beta.1` < `1.2.0-beta.2` < `1.2.0-rc.1` < `1.2.0`. */
export function isNewer(version: string, than: string) {
  const a = parse(version);
  const b = parse(than);
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i++) {
    const d = (a.nums[i] ?? 0) - (b.nums[i] ?? 0);
    if (d) return d > 0;
  }
  // Same numbers: the release itself beats any of its pre-releases.
  if (!a.pre.length || !b.pre.length) return !a.pre.length && !!b.pre.length;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    // More identifiers sort later when the shared ones match.
    if (x === undefined || y === undefined) return y === undefined;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) > Number(y);
    // Numbers sort before words.
    if (nx !== ny) return ny;
    return x > y;
  }
  return false;
}

type GitHubRelease = {
  tag_name: string;
  body: string | null;
  draft: boolean;
  assets: { name: string; browser_download_url: string; size: number; digest?: string | null }[];
};

// The ABIs build-apk.mjs splits APKs by, named as the asset's suffix.
const KNOWN_ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86'];
// This device's ABIs, most preferred first (Build.SUPPORTED_ABIS on Android).
const deviceAbis = (Device.supportedCpuArchitectures ?? []).map((abi) => abi.toLowerCase());

/** The APK for this device's ABI, else the universal one (no ABI suffix), else any APK. */
function pickApk(assets: GitHubRelease['assets']) {
  const apks = assets.filter((a) => a.name.toLowerCase().endsWith('.apk'));
  const abiOf = (name: string) => KNOWN_ABIS.find((abi) => name.toLowerCase().endsWith(`-${abi}.apk`));
  for (const abi of deviceAbis) {
    const match = apks.find((a) => abiOf(a.name) === abi);
    if (match) return match;
  }
  return apks.find((a) => !abiOf(a.name)) ?? apks[0];
}

/** The Windows installer. The x64 one is the only one built, and runs on ARM computers too. */
const pickInstaller = (assets: GitHubRelease['assets']) => assets.find((a) => /_x64-setup\.exe$/i.test(a.name));

/** The macOS updater archive: the aarch64 (Apple Silicon) or universal build, `Clanker_<version>_aarch64.app.tar.gz` / `Clanker_<version>_universal.app.tar.gz`, packed by scripts/desktop.mjs. */
const pickMacApp = (assets: GitHubRelease['assets']) => assets.find((a) => /(?:_(?:aarch64|universal))\.app\.tar\.gz$/i.test(a.name));

/** The release asset this platform installs from: the Windows installer, the macOS app archive or an APK. */
function pickAsset(assets: GitHubRelease['assets']) {
  if (onWindows) return pickInstaller(assets);
  if (onMac) return pickMacApp(assets);
  return pickApk(assets);
}

function toRelease(json: GitHubRelease): Release | null {
  const asset = pickAsset(json.assets);
  if (!asset) return null;
  const version = json.tag_name.replace(/^v/i, '');
  return {
    version,
    notes: json.body ?? '',
    url: asset.browser_download_url,
    size: asset.size,
    sha256: asset.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1],
  };
}

/** A repo's candidate releases: the recent ones with prereleases, else only the latest stable one. */
async function fetchReleases(repo: string, prereleases: boolean, signal: AbortSignal): Promise<Release[]> {
  const url = `https://api.github.com/repos/${repo}/releases${prereleases ? '?per_page=30' : '/latest'}`;
  const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' }, signal });
  // No stable release published yet, or the repo isn't there.
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  const json = await res.json();
  return (prereleases ? (json as GitHubRelease[]) : [json as GitHubRelease])
    .filter((r) => !r.draft)
    .map(toRelease)
    .filter((r): r is Release => !!r);
}

/**
 * The newest release across the repos when it is newer than this build, else null. A repo that
 * fails is skipped; the check only fails when every repo does.
 */
export async function fetchNewerRelease(prereleases = false): Promise<Release | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT);
  try {
    const results = await Promise.allSettled(REPOS.map((repo) => fetchReleases(repo, prereleases, controller.signal)));
    const fulfilled = results.filter((r): r is PromiseFulfilledResult<Release[]> => r.status === 'fulfilled');
    if (!fulfilled.length) {
      if (controller.signal.aborted) throw new Error("GitHub didn't answer in time.");
      throw (results[0] as PromiseRejectedResult).reason;
    }
    const newest = fulfilled
      .flatMap((r) => r.value)
      .reduce<Release | null>((best, r) => (!best || isNewer(r.version, best.version) ? r : best), null);
    return newest && isNewer(newest.version, currentVersion) ? newest : null;
  } finally {
    clearTimeout(timer);
  }
}

/** Downloads the release's APK, installer or macOS app archive to the cache, replacing any earlier download. */
export async function downloadRelease(release: Release, onProgress: (fraction: number) => void, signal: AbortSignal) {
  const dir = new Directory(Paths.cache, 'updates');
  if (dir.exists) dir.delete();
  dir.create();
  // The version comes from a release tag, so keep only characters safe in a file name.
  const safeVersion = release.version.replace(/[^\w.-]/g, '_').replace(/^\.+/, '') || 'update';
  // Named for the file each platform installs from: the setup executable, the app archive or the APK.
  const suffix = onMac ? '.app.tar.gz' : onWindows ? '-setup.exe' : '.apk';
  return File.downloadFileAsync(release.url, new File(dir, `clanker-${safeVersion}${suffix}`), {
    signal,
    onProgress: ({ bytesWritten, totalBytes }) => {
      const total = totalBytes > 0 ? totalBytes : release.size;
      if (total > 0) onProgress(Math.min(1, bytesWritten / total));
    },
  });
}

/**
 * Installs a downloaded release. In the desktop app (Windows and macOS) that ends this run of the
 * app and opens the new version; on Android the system installer takes over.
 */
export async function installRelease(release: Release, file: File) {
  if (!file.exists) throw new Error('The download is gone. Download the update again.');
  // Only Android hands the download to the system installer; the desktop app replaces itself.
  if (!onWindows && !onMac) return installApk(file);
  if (!release.sha256) throw new Error("GitHub lists no checksum for this download, so it can't be checked and won't be installed. Download the new version from GitHub instead.");
  await invoke('install_update', { path: file.uri, sha256: release.sha256 });
}

/**
 * Hands the APK to the system installer, which asks the user to allow installs from Clanker the
 * first time. Resolves when they come back, unless the update replaced the running app.
 *
 * First checks the APK is signed by the same key as this app, so a tampered or look-alike
 * download is refused here rather than offered to the installer. Builds made before that check
 * existed have no native side for it and skip it (Android's installer still refuses a mismatch).
 */
async function installApk(file: File) {
  if (ClankerUpdate?.isSignedBySameKey && !(await ClankerUpdate.isSignedBySameKey(file.uri))) {
    try {
      file.delete();
    } catch {}
    throw new Error("This download isn't signed by the same key as your installed Clanker, so it won't be installed.");
  }
  await startActivityAsync('android.intent.action.VIEW', { data: file.contentUri, type: APK_TYPE, flags: GRANT_READ });
}
