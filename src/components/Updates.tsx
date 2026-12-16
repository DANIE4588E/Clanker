import { useEffect } from 'react';
import { AppState } from 'react-native';
import { currentVersion, updateRestartsApp, updatesSupported, type Release } from '@/lib/updates';
import { isWebClient } from '@/platform/desktop';
import { useUpdates } from '@/store/updates';
import { confirm, notify } from './Dialogs';
import { Row } from './Form';

const DAY = 24 * 60 * 60 * 1000;
// Leaves startup to the chat screen before asking GitHub.
const LAUNCH_DELAY = 3000;
const NOTES_MAX = 400;

function notesPreview(notes: string) {
  const text = notes.trim();
  return text.length <= NOTES_MAX ? text : `${text.slice(0, NOTES_MAX).trimEnd()} …`;
}

/** Asks whether to update now, or to skip this version until a newer one comes out. */
export function offerUpdate(release: Release) {
  const size = release.size ? `The download is ${(release.size / 1e6).toFixed(0)} MB.` : '';
  const restart = updateRestartsApp ? 'Clanker then closes to install it and opens again, which stops any reply being written.' : '';
  confirm({
    title: `Clanker ${release.version} is available`,
    message: [notesPreview(release.notes), [size, restart].filter(Boolean).join(' ')].filter(Boolean).join('\n\n'),
    confirmLabel: 'Update',
    cancelLabel: 'Dismiss',
    onCancel: () => useUpdates.getState().dismiss(release.version),
    onConfirm: () => useUpdates.getState().download(release),
  });
}

// The startup check runs once per run of the app, however often it comes back to the foreground.
let checkedThisLaunch = false;

/** Asks GitHub now, offering the update if there is one. */
export async function checkForUpdates() {
  try {
    const release = await useUpdates.getState().check();
    if (release) offerUpdate(release);
  } catch (e) {
    notify("Couldn't check for updates", e instanceof Error ? e.message : String(e));
  }
}

/** The Settings row: checks, then shows the update through download and install. */
export function UpdateRow() {
  const status = useUpdates((s) => s.status);
  const { download, install, cancelDownload } = useUpdates.getState();

  switch (status.phase) {
    case 'checking':
      return <Row icon="refresh-cw" title="Checking for updates" value="…" />;
    case 'available':
      return (
        <Row icon="download" title={`Download Clanker ${status.release.version}`} tint="link" onPress={() => offerUpdate(status.release)} />
      );
    case 'downloading':
      return (
        <Row
          icon="download"
          title={`Downloading Clanker ${status.release.version}`}
          detail="Tap to stop"
          value={`${Math.round(status.progress * 100)}%`}
          onPress={() =>
            confirm({ title: 'Stop downloading?', confirmLabel: 'Stop', destructive: true, onConfirm: cancelDownload })
          }
        />
      );
    case 'ready':
      return <Row icon="package" title={`Install Clanker ${status.release.version}`} tint="link" onPress={install} />;
    case 'failed': {
      const { release } = status;
      return (
        <Row
          icon="alert-circle"
          title={release ? `Couldn't update to ${release.version}` : "Couldn't check for updates"}
          detail={`${status.error.replace(/\.?$/, '.')} Tap to try again.`}
          onPress={() => (release ? download(release) : checkForUpdates())}
        />
      );
    }
    default:
      return (
        <Row
          icon="refresh-cw"
          title="Check for updates"
          detail={status.phase === 'current' ? `Clanker ${currentVersion} is the latest version` : undefined}
          onPress={checkForUpdates}
        />
      );
  }
}

/** Checks if the automatic check is on and due, offering any update the user hasn't dismissed. */
function autoCheck() {
  const { checkOnLaunch, checkInterval, lastCheck, status } = useUpdates.getState();
  if (!checkOnLaunch) return;
  if (checkInterval === 'daily' ? Date.now() - lastCheck < DAY : checkedThisLaunch) return;
  // Never interrupt a check, download or install already under way.
  if (status.phase === 'checking' || status.phase === 'downloading' || status.phase === 'ready') return;
  checkedThisLaunch = true;
  useUpdates
    .getState()
    .check()
    .then(
      (release) => release && !useUpdates.getState().isDismissed(release) && offerUpdate(release),
      // Offline, say; the Settings row shouldn't show an error nobody asked about.
      () => useUpdates.setState({ status: { phase: 'idle' } })
    );
}

/**
 * Mount once, at the root: checks on startup or once a day, as set, unless turned off, and only
 * speaks up when there's an update the user hasn't dismissed.
 */
export function UpdateCheck() {
  useEffect(() => {
    // Development builds carry whatever version app.json has, so every release would look newer.
    // The web version leaves it to the desktop app's window, so each of its tabs doesn't ask too.
    if (!updatesSupported || __DEV__ || isWebClient()) return;
    const timer = setTimeout(autoCheck, LAUNCH_DELAY);
    // Coming back to the app can make the daily check due.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') autoCheck();
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);
  return null;
}
