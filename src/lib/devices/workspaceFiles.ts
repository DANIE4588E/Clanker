import { Directory, File } from 'expo-file-system';
import { workspaceOf } from '@/lib/projects';
import { sha256Hex } from '@/lib/remote/signing';
import { uid } from '@/lib/storage';
import { projectWorkspace, workspaceFilesChanged } from '@/lib/workspace';
import { engineAsync } from '@/platform/link';
import { useChats } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { RemoteDevice } from './client';
import { toBase64 } from './files';
import { projectHost } from './owner';
import { runOf } from './runs';

type Target = { id: string; path: string };
type Entry = { name: string; isDirectory: boolean; size?: number; modified?: number | null };
const MiB = 1024 * 1024;

// Only the host chooses a root. Project screens need not have a chat yet.
function root(id: string) {
  if (id.startsWith('project:')) {
    const project = useProjects.getState().projects[id.slice(8)];
    if (!project || (projectHost(project) ?? selfDeviceId()) !== selfDeviceId()) throw Error('Project not hosted here.');
    return projectWorkspace(project.id);
  }
  const chat = useChats.getState().conversations[id];
  if (!chat || chat.remote || runOf(chat)) throw Error('Chat not hosted here.');
  return workspaceOf(chat);
}

// Literal directory entries, not model paths (where e.g. workspace/ is an alias).
function parts(path: string) {
  const names = path.split('/');
  if (names.some((name) => !name || /[\\:\0]|[. ]$|%2e|%2f|%5c/i.test(name))) throw Error('Expected a relative workspace path.');
  return names;
}

type Change = { op: 'mkdir' } | { op: 'rename' | 'delete'; directory: boolean; name?: string; modified?: number | null; size?: number };
const applied = new Set<string>();

function changeWorkspace({ id, path, change, requestId }: Target & { change: Change; requestId: string }, from: { id: string }) {
  if (!requestId || typeof requestId !== 'string') throw Error('Missing file request ID.');
  const key = JSON.stringify([from.id, requestId]);
  if (applied.has(key)) return true;
  const ws = root(id);
  const names = parts(path);
  const leaf = names.pop()!;
  const parent = names.length ? new Directory(ws.dir, ...names) : ws.dir;
  const fresh = (name: string) => {
    if (parts(name).length !== 1 || /[*?"<>|\x00-\x1f]/.test(name)) throw Error('Invalid file name.');
    if (parent.list().some((e) => e.name === name)) throw Error('That name already exists on the host.');
  };
  if (change.op === 'mkdir') {
    ws.ensure();
    fresh(leaf);
    new Directory(parent, leaf).create();
  } else {
    // Resolve the exact entry again so a stale file action cannot delete a replacement folder.
    const item = parent.list().find((e) => e.name === leaf);
    if (!item || (item instanceof Directory) !== change.directory ||
      (item instanceof File && (item.modificationTime !== change.modified || item.size !== change.size))) {
      throw Error('The item changed on the host. Refresh Files and try again.');
    }
    if (change.op === 'rename' && typeof change.name === 'string') {
      fresh(change.name);
      item.rename(change.name);
    } else if (change.op === 'delete') item.delete();
    else throw Error('Invalid file operation.');
  }
  applied.add(key);
  if (applied.size > 512) applied.delete(applied.values().next().value!);
  workspaceFilesChanged();
  return true;
}

export const workspaceHandlers = {
  'workspace.change': changeWorkspace,
  'workspace.list': ({ id, path }: Target): Entry[] => {
    const ws = root(id);
    const dir = path ? new Directory(ws.dir, ...parts(path)) : ws.dir;
    if (!path && !ws.external && !dir.exists) return [];
    return dir.list().map((entry) => entry instanceof Directory
      ? { name: entry.name, isDirectory: true }
      : { name: entry.name, isDirectory: false, size: entry.size, modified: entry.modificationTime });
  },
  'workspace.read': async ({ id, path }: Target) => {
    const file = new File(root(id).dir, ...parts(path));
    if (!file.exists) throw Error('File not found on the host.');
    if (file.size > 8 * MiB) throw Error('Remote previews are limited to 8 MiB.');
    return { base64: toBase64(await file.bytes()) };
  },
  'workspace.write': ({ id, path, base64, expected }: Target & { base64: string; expected: string | null }) => {
    const ws = root(id);
    const file = new File(ws.dir, ...parts(path));
    if (typeof base64 !== 'string' || base64.length > 4 * Math.ceil(2 * MiB / 3) || base64.length % 4 || !/^[a-z0-9+/]*={0,2}$/i.test(base64)) {
      throw Error('Expected a base64 file of up to 2 MiB.');
    }
    if (file.exists ? !expected || file.size > 8 * MiB || sha256Hex(toBase64(file.bytesSync())) !== expected : expected !== null) {
      throw Error('The file changed on the host. Reopen it before saving.');
    }
    ws.ensure();
    file.writeSync(base64, { encoding: 'base64' });
    workspaceFilesChanged();
    return { saved: true };
  },
};

function client(deviceId: string) {
  const d = useDevices.getState().devices.find((item) => item.id === deviceId);
  if (!d || d.permission !== 'full') throw Error('Files require a paired device with full access.');
  return new RemoteDevice(d);
}

export const hostChange = engineAsync('workspace.change', (deviceId: string, id: string, path: string, change: Change) =>
  client(deviceId).app<boolean>('workspace.change', { id, path, change, requestId: uid() }));
export const hostFiles = engineAsync('workspace.list', (deviceId: string, id: string, path: string) =>
  client(deviceId).app<Entry[]>('workspace.list', { id, path }));
export const hostRead = engineAsync('workspace.read', async (deviceId: string, id: string, path: string) =>
  (await client(deviceId).app<{ base64: string }>('workspace.read', { id, path })).base64);
export const hostWrite = engineAsync('workspace.write', async (deviceId: string, id: string, path: string, base64: string, original?: string) => {
  await client(deviceId).app('workspace.write', { id, path, base64, expected: original === undefined ? null : sha256Hex(original) });
});
