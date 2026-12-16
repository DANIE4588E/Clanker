import { Platform } from 'react-native';
import { importAsset } from '@/lib/attachments';
import type { ToolCall, ToolSpec } from '@/lib/providers';
import { notifyQuestion } from '@/lib/notifications';
import { uid } from '@/lib/storage';
import { extractZipDocument, ZIP_DOCUMENT_EXT } from '@/lib/tools/documents';
import { clip, DEFAULT_READ_LINES, IMAGE_EXT, isBinary, MAX_TEXT_BYTES, numbered, readPdf } from '@/lib/tools/text';
import { applyEdit, keepLineEndings } from '@/lib/tools/textEdit';
import { formatSize, type Workspace } from '@/lib/workspace';
import { askEverywhere } from '@/store/asks';
import { useChats } from '@/store/chats';
import { desktopConfig } from '@/platform/desktop';
import { handleFor, useDevices, type PairedDevice } from '@/store/devices';
import { DeviceError, localDevice, RemoteDevice, type DeviceClient } from './client';

/**
 * The agent's file tools on other devices. A path written `handle:path` ("pc:C:/notes/todo.md")
 * goes to that device's host: read_file, write_file, edit_file, list_files, search_files,
 * move_path and delete_path all take them, run_shell takes `device`, and transfer_file copies
 * between any two places, this device's workspace included. One turn can read on one computer
 * and write on another while the user chats from a phone.
 *
 * In the desktop app its own computer is a device too, under its own handle, so a chat that moves
 * between devices keeps working with the same paths.
 */

export type DeviceTarget = { handle: string; path: string; client: DeviceClient; device?: PairedDevice };

type Ctx = { conversationId: string; workspace: Workspace; signal: AbortSignal; callId: string; side?: unknown };
type Outcome = { output: string; isError?: boolean; images?: any[]; files?: string[] };

/** The desktop's own handle, the same one a phone pairing with it gives it. */
export function selfHandle() {
  const c = desktopConfig();
  if (!c) return null;
  const others = useDevices.getState().devices.map((d) => d.handle);
  return handleFor(c.name ?? 'this-computer', others);
}

/** A phone has no files to share with the agent, and one paired for syncing only doesn't let it at its own. */
const sharesFiles = (d: PairedDevice) => d.permission !== 'read' && d.platform !== 'android' && d.platform !== 'ios';

/** Devices the agent can reach from here: this computer (desktop app) and every paired one that shares files. */
export function reachableDevices(): { handle: string; name: string; os?: string; shell?: string; folders: { path: string; label: string }[]; permission: string; local: boolean }[] {
  const out: ReturnType<typeof reachableDevices> = [];
  const own = selfHandle();
  const c = desktopConfig();
  if (own && c) out.push({ handle: own, name: c.name ?? 'This computer', os: c.os, shell: c.shell, folders: [], permission: 'full', local: true });
  for (const d of useDevices.getState().devices.filter(sharesFiles)) {
    out.push({ handle: d.handle, name: d.name, os: d.os, shell: d.shell, folders: d.folders, permission: d.permission, local: false });
  }
  return out;
}

export const hasDevices = () => reachableDevices().length > 0;

/** Splits `handle:path` when the handle names a reachable device; a single letter is a drive, not a device. */
export function parseDevicePath(input: unknown): DeviceTarget | null {
  if (typeof input !== 'string') return null;
  const m = /^([A-Za-z][A-Za-z0-9-]+):(.*)$/s.exec(input.trim());
  if (!m) return null;
  const handle = m[1].toLowerCase();
  const path = m[2].trim();
  if (handle === selfHandle()) {
    const client = localDevice();
    return client ? { handle, path, client } : null;
  }
  const device = useDevices.getState().devices.find((d) => d.handle === handle && sharesFiles(d));
  return device ? { handle, path, client: new RemoteDevice(device), device } : null;
}

function deviceForHandle(handle: string): DeviceTarget | null {
  return parseDevicePath(`${handle}:`);
}

const label = (t: DeviceTarget, path = t.path) => `${t.handle}:${path}`;

// ---- Read before write ----------------------------------------------------------------------

const signatureOf = (s: { exists: boolean; mtime: number; size: number }) => (s.exists ? `${Math.round(s.mtime)}:${s.size}` : null);

async function observe(conversationId: string, t: DeviceTarget, resolved: string) {
  const s = await t.client.stat(resolved);
  useChats.getState().observe(conversationId, { [`${t.handle}:${resolved}`]: signatureOf(s) });
}

async function requireObserved(conversationId: string, t: DeviceTarget, resolved: string, action: 'overwrite' | 'edit') {
  const current = signatureOf(await t.client.stat(resolved));
  if (!current) return;
  const seen = useChats.getState().conversations[conversationId]?.observed?.[`${t.handle}:${resolved}`];
  if (!seen) throw new Error(`${label(t, resolved)} already exists and you haven't read it in this chat. Read it with read_file before you ${action} it.`);
  if (seen !== current) throw new Error(`${label(t, resolved)} changed since you last read it. Read it again before you ${action} it.`);
}

// ---- Asking first ---------------------------------------------------------------------------

/** Chats where the user said yes to everything on a device for the rest of the chat. */
const allowedForChat = new Set<string>();

/** For devices set to ask first: asks the user on this device before a change or command there. */
async function approve(conversationId: string, t: DeviceTarget, what: string) {
  if (!t.device) return;
  // "Ask" on the host means always ask; with full access it's this app's own setting.
  const ask = t.device.permission === 'ask' || t.device.askFirst;
  if (!ask || allowedForChat.has(`${conversationId}:${t.handle}`)) return;
  void notifyQuestion(conversationId, `Allow on ${t.device.name}? ${what}`);
  const answer = await askEverywhere({
    title: `Allow on ${t.device.name}?`,
    message: what,
    choices: [
      { label: 'Allow', icon: 'check', value: 'yes' },
      { label: `Allow on ${t.device.name} for this chat`, icon: 'check-circle', value: 'always' },
      { label: "Don't allow", icon: 'x', value: 'no' },
    ],
  });
  if (answer !== 'yes' && answer !== 'always') throw new Error(`The user didn't allow this on ${t.device.name}. Ask them, or do something else.`);
  if (answer === 'always') allowedForChat.add(`${conversationId}:${t.handle}`);
}

// ---- The tools on a device ------------------------------------------------------------------

async function readOnDevice(t: DeviceTarget, input: any, ctx: Ctx): Promise<Outcome> {
  const resolved = await t.client.resolve(t.path);
  const s = await t.client.stat(resolved);
  if (!s.exists) throw new Error(`No such file: ${label(t, resolved)}`);
  if (s.dir) throw new Error(`${label(t, resolved)} is a folder; use list_files.`);
  const offset = Math.max(1, Number(input.offset) || 1);
  const name = resolved.split(/[\\/]/).pop() || 'file';

  if (IMAGE_EXT.test(name) || /\.pdf$/i.test(name)) {
    if (s.size > 50 * 1024 * 1024) throw new Error(`${label(t, resolved)} is ${formatSize(s.size)}: too large to bring over. Use run_shell on that device.`);
    // Brought into a scratch copy here, where the image and PDF readers run.
    const scratch = `.cache/devices/${uid()}-${name}`;
    ctx.workspace.ensureParent(scratch);
    const copy = ctx.workspace.fileAt(scratch);
    await copy.write(await t.client.read(resolved, ctx.signal));
    try {
      if (IMAGE_EXT.test(name)) {
        const image = await importAsset({ uri: copy.uri });
        return { output: `Image ${label(t, resolved)} (${formatSize(s.size)}, shown as ${image.width}×${image.height}).`, images: [image] };
      }
      return { output: clip(await readPdf(ctx.workspace, scratch, offset, Math.max(1, Number(input.limit) || 30), ctx.signal)) };
    } finally {
      if (copy.exists) copy.delete();
    }
  }
  if (s.size > MAX_TEXT_BYTES) {
    throw new Error(`${label(t, resolved)} is ${formatSize(s.size)}, too large to read whole. Use search_files, or run_shell on that device to read part of it.`);
  }
  const bytes = await t.client.read(resolved, ctx.signal);
  if (ZIP_DOCUMENT_EXT.test(name)) {
    const text = extractZipDocument(name, bytes);
    return { output: clip(`[Text extracted from ${label(t, resolved)}]\n${numbered(text || '[no text found]', offset, Number(input.limit) || DEFAULT_READ_LINES).body}`) };
  }
  if (isBinary(bytes)) {
    const hex = Array.from(bytes.subarray(0, 64), (b) => b.toString(16).padStart(2, '0')).join(' ');
    return { output: `${label(t, resolved)} is a binary file (${formatSize(s.size)}).\nFirst bytes: ${hex}\nProcess it with run_shell on that device, or transfer_file it here.` };
  }
  const text = new TextDecoder().decode(bytes);
  // A side chat's read isn't seen by the chat's own model.
  if (!ctx.side) await observe(ctx.conversationId, t, resolved);
  if (!text) return { output: `${label(t, resolved)} is empty.` };
  return { output: clip(numbered(text, offset, Number(input.limit) || DEFAULT_READ_LINES).body) };
}

async function writeOnDevice(t: DeviceTarget, input: any, ctx: Ctx): Promise<Outcome> {
  const resolved = await t.client.resolve(t.path);
  const content = typeof input.content === 'string' ? input.content : '';
  const s = await t.client.stat(resolved);
  if (s.dir) throw new Error(`${label(t, resolved)} is a folder.`);
  await requireObserved(ctx.conversationId, t, resolved, 'overwrite');
  await approve(ctx.conversationId, t, `${s.exists ? 'Overwrite' : 'Create'} ${resolved}`);
  // Over a CRLF file, the model's LF lines keep the file's endings.
  const previous =
    input.encoding !== 'base64' && s.exists && s.size <= MAX_TEXT_BYTES
      ? await t.client.read(resolved, ctx.signal).then((b) => new TextDecoder().decode(b), () => null)
      : null;
  const bytes =
    input.encoding === 'base64' ? Uint8Array.from(atob(content), (c) => c.charCodeAt(0)) : new TextEncoder().encode(keepLineEndings(previous, content));
  const parent = resolved.replace(/[\\/][^\\/]*$/, '');
  if (parent && parent !== resolved) await t.client.mkdir(parent);
  await t.client.write(resolved, bytes, ctx.signal);
  await observe(ctx.conversationId, t, resolved);
  return { output: `${s.exists ? 'Overwrote' : 'Created'} ${label(t, resolved)} (${formatSize(bytes.length)}).` };
}

async function editOnDevice(t: DeviceTarget, input: any, ctx: Ctx): Promise<Outcome> {
  const resolved = await t.client.resolve(t.path);
  const s = await t.client.stat(resolved);
  if (!s.exists || s.dir) throw new Error(`No such file: ${label(t, resolved)}`);
  await requireObserved(ctx.conversationId, t, resolved, 'edit');
  const oldString = typeof input.old_string === 'string' ? input.old_string : '';
  if (!oldString) throw new Error('Missing required argument "old_string".');
  const newString = typeof input.new_string === 'string' ? input.new_string : '';
  const text = new TextDecoder().decode(await t.client.read(resolved, ctx.signal));
  const result = applyEdit(text, oldString, newString, !!input.replace_all);
  if ('error' in result && result.error === 'missing') throw new Error(`old_string was not found in ${label(t, resolved)}. Read the file and copy the text exactly.`);
  if ('error' in result) throw new Error(`old_string occurs ${result.count} times in ${label(t, resolved)}. Add surrounding context to make it unique, or set replace_all.`);
  const { text: next, count } = result;
  await approve(ctx.conversationId, t, `Edit ${resolved}`);
  await t.client.write(resolved, new TextEncoder().encode(next), ctx.signal);
  await observe(ctx.conversationId, t, resolved);
  return { output: `Edited ${label(t, resolved)} (${count} replacement${count === 1 ? '' : 's'}).` };
}

async function listOnDevice(t: DeviceTarget, input: any, ctx: Ctx): Promise<Outcome> {
  const resolved = await t.client.resolve(t.path);
  if (input.pattern) {
    const r = await t.client.glob({ path: resolved, pattern: String(input.pattern), limit: 1000 }, ctx.signal);
    if (!r.entries.length) return { output: `No files match ${input.pattern} under ${label(t, resolved)}.` };
    const lines = r.entries.map((e) => `${e.path}  (${formatSize(e.size)})`);
    return { output: clip(`${label(t, resolved)}\n${lines.join('\n')}${r.truncated ? '\n[more files not shown]' : ''}`) };
  }
  const entries = await t.client.list(resolved, ctx.signal);
  if (!entries.length) return { output: `${label(t, resolved)} is empty.` };
  const lines = entries
    .map((e) => (e.dir ? `${e.name}/` : `${e.name}  (${formatSize(e.size)})`))
    .sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b));
  return { output: clip(`${label(t, resolved)}\n${lines.join('\n')}`) };
}

async function searchOnDevice(t: DeviceTarget, input: any, ctx: Ctx): Promise<Outcome> {
  const resolved = await t.client.resolve(t.path);
  const r = await t.client.search(
    { path: resolved, pattern: String(input.pattern ?? ''), glob: input.glob ? String(input.glob) : undefined, ignoreCase: !!input.ignore_case, maxResults: 300 },
    ctx.signal
  );
  if (!r.total) return { output: `No matches in ${r.files} file${r.files === 1 ? '' : 's'} under ${label(t, resolved)}.` };
  const lines = r.matches.map((m) => `${m.path}:${m.line}: ${m.text}`);
  return {
    output: clip(`[${label(t, resolved)}, ${r.files} files searched]\n${lines.join('\n')}${r.total > lines.length ? `\n\n[${r.total - lines.length} more matches not shown]` : ''}`),
  };
}

async function deleteOnDevice(t: DeviceTarget, ctx: Ctx): Promise<Outcome> {
  const resolved = await t.client.resolve(t.path);
  const s = await t.client.stat(resolved);
  if (!s.exists) throw new Error(`No such file or folder: ${label(t, resolved)}`);
  await approve(ctx.conversationId, t, `Delete ${s.dir ? 'the folder ' : ''}${resolved}${s.dir ? ' and everything in it' : ''}`);
  await t.client.remove(resolved);
  useChats.getState().observe(ctx.conversationId, { [`${t.handle}:${resolved}`]: null });
  return { output: `Deleted ${s.dir ? 'folder ' : ''}${label(t, resolved)}.` };
}

async function moveOnDevice(from: DeviceTarget, to: DeviceTarget, copy: boolean, ctx: Ctx): Promise<Outcome> {
  const src = await from.client.resolve(from.path);
  const dst = await to.client.resolve(to.path);
  const target = await to.client.stat(dst);
  if (target.exists && !target.dir) await requireObserved(ctx.conversationId, to, dst, 'overwrite');
  await approve(ctx.conversationId, from, `${copy ? 'Copy' : 'Move'} ${src} → ${dst}`);
  const landed = await from.client.relocate(copy ? 'copy' : 'move', src, dst, true);
  if (!copy) useChats.getState().observe(ctx.conversationId, { [`${from.handle}:${src}`]: null });
  return { output: `${copy ? 'Copied' : 'Moved'} ${label(from, src)} → ${label(to, landed)}.` };
}

async function shellOnDevice(t: DeviceTarget, input: any, ctx: Ctx): Promise<Outcome> {
  const command = typeof input.command === 'string' ? input.command : '';
  if (!command) throw new Error('Missing required argument "command".');
  const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? await t.client.resolve(input.cwd) : await t.client.resolve('');
  await approve(ctx.conversationId, t, `Run in ${cwd}:\n\n${command}`);
  const id = uid();
  const onAbort = () => void t.client.kill(id);
  ctx.signal.addEventListener('abort', onAbort);
  const seconds = Number(input.timeout_seconds);
  try {
    const r = await t.client.exec({ id, command, cwd, timeoutMs: Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds : 120, 1800) * 1000 }, ctx.signal);
    const parts: string[] = [`[${t.handle} · ${cwd}]`];
    if (r.stdout) parts.push(r.stdout.replace(/\n$/, ''));
    if (r.stderr) parts.push(`[stderr]\n${r.stderr.replace(/\n$/, '')}`);
    if (r.truncated) parts.push('[output past 256 KB was dropped]');
    parts.push(r.timedOut ? '[timed out; the process was killed]' : `[exit code: ${r.exitCode}]`);
    return { output: clip(parts.join('\n\n')), isError: r.timedOut || r.exitCode !== 0 };
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
  }
}

// ---- transfer_file --------------------------------------------------------------------------

/** One end of a transfer: a device path, or a path in this chat's workspace. */
type End = { device: DeviceTarget } | { workspace: string };

function endOf(input: unknown, ws: Workspace): End {
  const t = parseDevicePath(input);
  if (t) return { device: t };
  if (typeof input !== 'string' || !input.trim()) throw new Error('Pass both "from" and "to".');
  return { workspace: ws.normalizePath(input) };
}

async function transfer(input: any, ctx: Ctx): Promise<Outcome> {
  const from = endOf(input.from, ctx.workspace);
  const to = endOf(input.to, ctx.workspace);
  if ('workspace' in from && 'workspace' in to) throw new Error('Both ends are in this workspace: use move_path with copy instead.');

  // Workspace → device.
  if ('workspace' in from && 'device' in to) {
    const file = ctx.workspace.fileAt(from.workspace);
    if (!file.exists) throw new Error(`No such file in the workspace: ${from.workspace}`);
    const dst = await to.device.client.resolve(to.device.path);
    await requireObserved(ctx.conversationId, to.device, dst, 'overwrite');
    await approve(ctx.conversationId, to.device, `Receive ${file.name} (${formatSize(file.size)}) at ${dst}`);
    const parent = dst.replace(/[\\/][^\\/]*$/, '');
    if (parent && parent !== dst) await to.device.client.mkdir(parent);
    // A phone's File streams as the body; the desktop's isn't a Blob, so it sends the bytes.
    const body = to.device.client.local || Platform.OS === 'web' ? await file.bytes() : (file as unknown as Blob);
    await to.device.client.write(dst, body, ctx.signal);
    await observe(ctx.conversationId, to.device, dst);
    return { output: `Copied ${from.workspace} (${formatSize(file.size)}) → ${label(to.device, dst)}.` };
  }

  // Device → workspace.
  if ('device' in from && 'workspace' in to) {
    const src = await from.device.client.resolve(from.device.path);
    const s = await from.device.client.stat(src);
    if (!s.exists || s.dir) throw new Error(`No such file: ${label(from.device, src)}. Transfer one file at a time (archive a folder first with run_shell).`);
    ctx.workspace.ensureParent(to.workspace);
    const file = ctx.workspace.fileAt(to.workspace);
    await file.write(await from.device.client.read(src, ctx.signal));
    return { output: `Copied ${label(from.device, src)} (${formatSize(s.size)}) → ${to.workspace}.`, files: [to.workspace] };
  }

  // Device → device.
  const a = (from as { device: DeviceTarget }).device;
  const b = (to as { device: DeviceTarget }).device;
  const src = await a.client.resolve(a.path);
  const s = await a.client.stat(src);
  if (!s.exists || s.dir) throw new Error(`No such file: ${label(a, src)}. Transfer one file at a time (archive a folder first with run_shell).`);
  const dst = await b.client.resolve(b.path);
  if (a.handle === b.handle) return moveOnDevice(a, b, true, ctx);
  await requireObserved(ctx.conversationId, b, dst, 'overwrite');
  await approve(ctx.conversationId, b, `Receive ${src.split(/[\\/]/).pop()} (${formatSize(s.size)}) from ${a.handle} at ${dst}`);
  const parent = dst.replace(/[\\/][^\\/]*$/, '');
  if (parent && parent !== dst) await b.client.mkdir(parent);

  // Straight from one host to the other when both are paired hosts that can reach each other.
  if (a.client instanceof RemoteDevice && b.client instanceof RemoteDevice) {
    try {
      const ticket = await b.client.ticket(dst);
      const r = await a.client.push(src, ticket.urls, ctx.signal);
      await observe(ctx.conversationId, b, dst);
      return { output: `Copied ${label(a, src)} → ${label(b, dst)} (${formatSize(r.bytes)}, sent directly between the two devices).` };
    } catch (e) {
      if (ctx.signal.aborted) throw e;
      // They can't see each other (different networks): relay through here below.
    }
  }
  if (s.size > 512 * 1024 * 1024) throw new Error('Files over 512 MB only go directly between devices, and these two can’t reach each other.');
  const bytes = await a.client.read(src, ctx.signal);
  await b.client.write(dst, bytes, ctx.signal);
  await observe(ctx.conversationId, b, dst);
  return { output: `Copied ${label(a, src)} → ${label(b, dst)} (${formatSize(bytes.length)}, relayed through this device).` };
}

export const transferFileTool: ToolSpec = {
  name: 'transfer_file',
  description:
    'Copy one file between devices: from a device path ("handle:path") or this chat\'s workspace, to another device path or the workspace. ' +
    'Paired devices send it straight to each other when they can, so big files never pass through your context. ' +
    'Use it to move work between computers (read on one, write on another). One file per call; archive folders first with run_shell.',
  parameters: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Source: "handle:path" on a device, or a workspace-relative path.' },
      to: { type: 'string', description: 'Destination file path: "handle:path" on a device, or a workspace-relative path.' },
    },
    required: ['from', 'to'],
  },
};

// ---- Routing --------------------------------------------------------------------------------

const PATH_TOOLS = new Set(['read_file', 'write_file', 'edit_file', 'list_files', 'search_files', 'delete_path']);

/** Whether the call goes to a device rather than the workspace. */
export function targetsDevice(call: ToolCall) {
  if (call.name === 'transfer_file') return true;
  if (call.name === 'run_shell') return typeof call.input.device === 'string' && !!call.input.device.trim();
  if (call.name === 'move_path') return !!parseDevicePath(call.input.from) || !!parseDevicePath(call.input.to);
  return PATH_TOOLS.has(call.name) && !!parseDevicePath(call.input.path);
}

function explain(e: unknown, t?: DeviceTarget) {
  if (e instanceof DeviceError && e.code === 'unreachable') return e.message;
  const message = e instanceof Error ? e.message : String(e);
  return t ? `${t.handle}: ${message}` : message;
}

/** Runs a call that targets a device (see targetsDevice). */
export async function runOnDevice(call: ToolCall, ctx: Ctx): Promise<Outcome> {
  const input = call.input as any;
  let t: DeviceTarget | null = null;
  try {
    switch (call.name) {
      case 'transfer_file':
        return await transfer(input, ctx);
      case 'run_shell': {
        t = deviceForHandle(String(input.device).replace(/:$/, ''));
        if (!t) throw new Error(`No device "${input.device}". Devices: ${reachableDevices().map((d) => d.handle).join(', ') || 'none paired'}.`);
        return await shellOnDevice(t, input, ctx);
      }
      case 'move_path': {
        const from = parseDevicePath(input.from);
        const to = parseDevicePath(input.to);
        if (!from || !to || from.handle !== to.handle) {
          throw new Error('move_path works within one device. To copy between devices (or to and from the workspace), use transfer_file, then delete_path the original if it should move.');
        }
        t = from;
        return await moveOnDevice(from, to, !!input.copy, ctx);
      }
      default:
        t = parseDevicePath(input.path)!;
        switch (call.name) {
          case 'read_file':
            return await readOnDevice(t, input, ctx);
          case 'write_file':
            return await writeOnDevice(t, input, ctx);
          case 'edit_file':
            return await editOnDevice(t, input, ctx);
          case 'list_files':
            return await listOnDevice(t, input, ctx);
          case 'search_files':
            return await searchOnDevice(t, input, ctx);
          case 'delete_path':
            return await deleteOnDevice(t, ctx);
        }
    }
    return { output: `Unknown tool "${call.name}".`, isError: true };
  } catch (e) {
    return { output: explain(e, t ?? undefined), isError: true };
  }
}

/** The devices section of the agent's system prompt. Only what rarely changes, so prompts keep caching. */
export function devicesPromptSection() {
  const devices = reachableDevices();
  if (!devices.length) return '';
  const lines = devices.map((d) => {
    const where = d.local
      ? 'this computer, where you are running; any path on it'
      : d.folders.length
        ? `shared folders: ${d.folders.map((f) => f.path).join(', ')}`
        : 'no folders shared yet';
    const access = d.permission === 'read' ? '; read-only' : '';
    return `- ${d.handle}: ${d.name} (${d.os ?? 'unknown OS'}${d.shell ? `, ${d.shell}` : ''}); ${where}${access}`;
  });
  return [
    '# Devices',
    "Besides the workspace, you can work on the user's other devices. Write a device path as `handle:path`, for example " +
      `\`${devices[0].handle}:${devices[0].local ? 'C:/Users/me/notes.txt' : (devices[0].folders[0]?.path ?? 'C:/folder') + '/notes.txt'}\`. ` +
      'read_file, write_file, edit_file, list_files, search_files (Rust regex syntax there), move_path and delete_path take device paths; ' +
      'run_shell takes `device` (and optionally `cwd`) to run a command there; transfer_file copies a file between devices or to and from the workspace. ' +
      'A relative device path starts in its first shared folder. Several devices can be used in one turn.',
    ...lines,
  ].join('\n');
}
