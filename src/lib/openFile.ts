import { File } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Dimensions, Platform } from 'react-native';
import { isDesktop, openExternal } from '@/platform/desktop';
import { useWorkbench } from '@/store/workbench';
import { WIDE_MIN_WIDTH } from './layout';
import type { Workspace } from './workspace';

function existingFile(ws: Workspace, path: string) {
  const file = ws.fileAt(path);
  if (!file.exists) throw new Error(`"${path}" is no longer in the workspace.`);
  return file;
}

/** Shows the share sheet for a workspace file (save to Files, send to another app, ...). */
export async function shareWorkspaceFile(ws: Workspace, path: string) {
  const file = existingFile(ws, path);
  await Sharing.shareAsync(file.uri, { mimeType: file.type || undefined, dialogTitle: file.name });
}

/**
 * Opens a file in the desktop window's workbench, the side panel beside the chat, rather than over
 * the chat. False where there is no workbench: on a phone, or a window too narrow to show it.
 */
export function openInWorkbench(uri: string) {
  if (Platform.OS !== 'web' || !isDesktop() || Dimensions.get('window').width < WIDE_MIN_WIDTH) return false;
  useWorkbench.getState().openTab({ kind: 'file', uri });
  return true;
}

/**
 * Opens a file in another app: on a phone the system's viewer for its type (Android's default app,
 * or its app chooser), or the share sheet when nothing can view it; on a desktop, its default app.
 */
export async function openFileExternally(file: File, title = file.name) {
  if (isDesktop()) return void (await openExternal(file.uri));
  try {
    if (await file.canPreview()) return await file.preview({ title });
  } catch {
    // Previewing failed (no app for the type on Android, say); sharing still lets the user pick one.
  }
  await Sharing.shareAsync(file.uri, { mimeType: file.type || undefined, dialogTitle: title });
}

/**
 * Opens a workspace file: on a desktop in the workbench beside the chat, elsewhere in the system
 * previewer, or the share sheet when nothing can preview it.
 */
export async function openWorkspaceFile(ws: Workspace, path: string) {
  const file = existingFile(ws, path);
  if (openInWorkbench(file.uri)) return;
  await openFileExternally(file);
}
