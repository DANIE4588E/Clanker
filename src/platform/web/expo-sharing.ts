/**
 * expo-sharing for the desktop app. A PC has no share sheet; "sharing" a file saves a copy where the
 * user picks, which covers what the phone's share sheet is used for here (saving, sending on).
 */
import { localJson, pickPaths } from '../desktop';

export async function isAvailableAsync() {
  return true;
}

export async function shareAsync(url: string, options: { dialogTitle?: string; mimeType?: string } = {}) {
  const name = decodeURIComponent(url.split('/').pop() || 'file');
  const [target] = await pickPaths({ kind: 'save', title: options.dialogTitle ? `Save ${options.dialogTitle}` : 'Save a copy', defaultName: name });
  if (!target) return;
  await localJson('/local/fs/copy', { from: url, to: target.uri, overwrite: true });
}
