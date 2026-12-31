import { WORKFLOW_TOOLS } from './workflows';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { desktopConfig, isDesktop, localJson } from '@/platform/desktop';
import { hasDevices, reachableDevices, runOnDevice, targetsDevice, transferFileTool } from '@/lib/devices/tools';
import { useMemory } from '@/store/memory';
import { useSettings } from '@/store/settings';
import { ClankerShell } from '../../../modules/clanker-shell';
import { untilAborted } from '../abort';
import { importAsset } from '../attachments';
import { chatsNamedIn, grantedAt, type GrantedPlace } from '../grants';
import { compress, contextStatus, decompress, retrieveOutput, searchContext } from '../context';
import { describeJob, getJob, type Job, jobsOf, killJob, look, markTold, runOrMove, startJob, waitForJob } from '../jobs';
import { SIDE_REFUSAL, SIDE_TOOLS } from '../commands';
import { judged, listMemories, memoryInPool, memoryOn, memoryReads, readChat, searchChats, searchMemories, SENSITIVE, similarMemories } from '../memory';
import { gateToolCall } from '../permissions';
import { pluginToolOn } from '../plugins/catalog';
import { studyAvailable } from '../study';
import { memoryPool, workspaceFor } from '../projects';
import {
  buildSkillMd,
  deleteSkill,
  foundSkills,
  listSkillFiles,
  offeredSkills,
  parseSkillMd,
  patchSkillMd,
  readFoundMd,
  readSkillMd,
  removeSkillFile,
  saveSkill,
  SKILL_FILE,
  skillFile,
  skillPath,
  skillsLearn,
  updateSkillMd,
  usableSkills,
  withSkillFields,
  writeSkillFile,
} from '../skills';
import { foundPath, foundSkillFiles } from '../skills/found';
import type { FoundSkill } from '@/store/foundSkills';
import { useSkills } from '@/store/skills';
import type { ImagePart, Source, ToolCall, ToolPart, ToolSpec } from '../providers';
import type { ReadGrant } from '../providers/types';
import { forgetSynced, releaseWorker, runScript, type ScriptResult } from '../runtime';
import { uid } from '../storage';
import { formatSize, workspaceFilesChanged, type Workspace, type WorkspaceEntry } from '../workspace';
import { askUser } from './ask';
import { isSubagentExcluded, MESSAGE_AGENT, messageAgent, messageAgentSpec, SPAWN_AGENT, spawnAgent, spawnAgentSpec, SUBAGENT_REFUSAL } from './agents';
import { checkPageTool, pageCheckSupported } from './check';
import type { ToolEntry } from './catalog';
import {
  callTarget,
  DEFERRAL_TOOLS,
  deferralSpecs,
  describeTools,
  namesOf,
  queriesOf,
  searchTools,
  TOOL_CALL,
  TOOL_DESCRIBE,
  TOOL_SEARCH,
  type DeferredTool,
} from './deferred';
import { callTool, describeCall, lineChanges } from './describe';
import { extractZipDocument, ZIP_DOCUMENT_EXT } from './documents';
import { globToRegex } from './globMatch';
import { isMcpTool, mcpToolApp, mcpTools } from './mcp';
import { PLAN_TOOLS } from './plan';
import { STUDY_TOOLS } from './study';
import { PLUGIN_TOOLS } from './plugins';
import { SCHEDULE_TOOLS } from './schedules';
import { BOARD_TOOLS } from './board';
import { AGENT_TOOLS } from './agent';
import { agentRole, agentToolOffered, chatFor } from '../agent/bridge';
import { SWARM_TOOLS, SWARM_TOOL_NAMES } from './swarm';
import { forgetObserved, isObserved, markObserved, observeWrites, observerFor, requireObserved, signature } from './observe';
import { PHONE_TOOLS, phoneAvailable, phoneSupported } from './phone';
import { COMPUTER_TOOLS } from './computer';
import { BROWSER_TOOLS } from './browser';
import { getLocation, locationAvailable } from './location';
import { hasNativeBrowser } from '@/platform/tauri';
import { useComputerSession } from '@/store/computer';
import { computerToolRefusal } from '@/lib/computer/policy';
import { computerHostAvailable } from '@/lib/computer/host';
import { download, htmlToMarkdown, renderPage, SEARCH_PROVIDERS, searchWeb } from './web';
import { clip, DEFAULT_READ_LINES, IMAGE_EXT, isBinary, MAX_TEXT_BYTES, pageChars, readLines, readPdf, SKIP_SEARCH_EXT } from './text';
import { applyEdit, keepLineEndings } from './textEdit';

export type ToolOutcome = {
  output: string;
  isError?: boolean;
  images?: ImagePart[];
  /** Workspace files the call created or changed. */
  files?: string[];
  /** Web pages the call searched up or read, shown to the user as sources. */
  sources?: Source[];
};

export type ToolContext = {
  /** Orchestrator inspection cannot download files to the workspace. */
  planner?: boolean;
  signal: AbortSignal;
  conversationId: string;
  /** The assistant reply making the call. */
  messageId: string;
  callId: string;
  /** The model response the call belongs to. */
  step?: string;
  /** Estimated token budget for the history. */
  budget: number;
  /**
   * A side chat's call: only SIDE_TOOLS run, nothing is written, and what it reads doesn't count as
   * seen by the chat's own model, which never gets the result. `grants` and `chats` are what its own messages let it read.
   */
  side?: { grants: ReadGrant[]; chats: string[] };
  /** A subagent's call (see lib/subagents): `depth` 1 is one the chat's model started. */
  /** `asks`: a workflow step's agent that may ask the user, for the run and workflow named. */
  agent?: { id: string; depth: number; asks?: { runId: string; workflow: string } };
  /** A /megaswarm worker's call: which run, agent and task the board belongs to. */
  swarm?: { runId: string; agentId: string; taskId: string };
  /** Permission asks (see lib/permissions): where to show one, or that there is nowhere to. */
  onApproval?: (approval: ToolPart['approval']) => void;
  unattended?: boolean;
  /** The user allowed this very call, saved from a background run of the always-on agent (see lib/agent). */
  approved?: boolean;
  /** Whether this call may leave a background job: whoever makes it can collect the result. */
  jobs?: boolean;
  /** Whose reads count for read-before-write: the chat's model or the subagent (see ./observe). */
  observer: string;
  /** The folder the chat's file tools work in. */
  workspace: Workspace;
};

export type Tool = ToolSpec & { run: (input: any, ctx: ToolContext) => Promise<ToolOutcome> };

class ToolError extends Error {}

function str(value: unknown, name: string, required = true): string {
  if (value == null || value === '') {
    if (required) throw new ToolError(`Missing required argument "${name}".`);
    return '';
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function seconds(value: unknown, fallback: number, max: number) {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Math.min(Number.isFinite(n) && n > 0 ? n : fallback, max) * 1000;
}

/** Snapshot of the workspace for spotting what a shell command or script changed. */
async function snapshot(ws: Workspace) {
  return new Map((await ws.walkAsync()).map((e) => [e.path, `${e.modified}:${e.size}`]));
}

async function changedSince(ws: Workspace, before: Map<string, string>) {
  return (await ws.walkAsync())
    .filter((e) => before.get(e.path) !== `${e.modified}:${e.size}`)
    .map((e) => e.path);
}

/**
 * Where a tool that only reads looks: the chat's workspace, or another chat's file or folder the
 * user mentioned (see lib/grants), given by its place on this device. `shown` writes a path of it
 * the way the model is to use it.
 */
function readPlace({ conversationId, workspace: ws, side }: ToolContext, input: string): GrantedPlace {
  return grantedAt(conversationId, input, side?.grants) ?? { ws, path: ws.normalizePath(input), shown: (p) => p };
}

function existing(ws: Workspace, path: string) {
  const file = ws.fileAt(path);
  if (!file.exists) {
    const rel = ws.normalizePath(path);
    throw new ToolError(ws.dirAt(path).exists ? `"${rel}" is a folder; use list_files.` : `No such file: "${rel}".`);
  }
  return file;
}

// ---- read_file -----------------------------------------------------------------------------

const readFile: Tool = {
  name: 'read_file',
  description:
    'Read a workspace file. Text and code files come back with line numbers (use offset/limit to page through large ones). ' +
    'Images are returned so you can see them. PDFs, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), OpenDocument and EPUB files come back as extracted text ' +
    '(for PDFs, offset/limit count pages). Other binary files return their size and a hex preview: process those with run_python or run_javascript.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Workspace-relative path.' },
      offset: { type: 'integer', description: 'First line (or PDF page) to read, from 1.' },
      limit: { type: 'integer', description: `How many lines (or PDF pages) to read. Default ${DEFAULT_READ_LINES} lines / 30 pages. One read also has a size limit, higher when you pass this; if it stops early, the result says where to read on.` },
    },
    required: ['path'],
  },
  async run(input, ctx) {
    const { signal } = ctx;
    const place = readPlace(ctx, str(input.path, 'path'));
    const { ws, path } = place;
    const file = existing(ws, path);
    const offset = Math.max(1, Number(input.offset) || 1);
    const shown = place.shown(path);

    if (IMAGE_EXT.test(path)) {
      const image = await importAsset({ uri: file.uri });
      return { output: `Image ${shown} (${formatSize(file.size)}, shown as ${image.width}×${image.height}).`, images: [image] };
    }
    if (/\.pdf$/i.test(path)) {
      return { output: clip(await readPdf(ws, path, offset, Math.max(1, Number(input.limit) || 30), signal)) };
    }
    if (ZIP_DOCUMENT_EXT.test(path)) {
      let text: string;
      try {
        text = extractZipDocument(path, await file.bytes());
      } catch (e) {
        throw new ToolError(`Could not read ${shown} as a document (${e instanceof Error ? e.message : e}). Try run_python.`);
      }
      return { output: `[Text extracted from ${shown}]\n${readLines(text || '[no text found]', input, ctx.budget)}` };
    }
    if (file.size > MAX_TEXT_BYTES) {
      throw new ToolError(`${shown} is ${formatSize(file.size)}, too large to read whole. Use search_files, or a script to read part of it.`);
    }
    const bytes = await file.bytes();
    if (isBinary(bytes)) {
      const hex = Array.from(bytes.subarray(0, 64), (b) => b.toString(16).padStart(2, '0')).join(' ');
      return {
        output: `${shown} is a binary file (${formatSize(file.size)}, ${file.type || 'unknown type'}).\nFirst bytes: ${hex}\nUse run_python or run_javascript to process it.`,
      };
    }
    const text = new TextDecoder().decode(bytes);
    if (!text) return { output: `${shown} is empty.` };
    return { output: readLines(text, input, ctx.budget) };
  },
};

// ---- writing -----------------------------------------------------------------------------

/** Files up to this size keep their line endings when overwritten (see keepLineEndings). */
const KEEP_ENDINGS_MAX_BYTES = 5 * 1024 * 1024;

const writeFile: Tool = {
  name: 'write_file',
  description:
    'Create or overwrite a workspace file, creating folders as needed. For text, pass the full content. ' +
    'An existing file must have been read in this chat (since it last changed), or the write is refused. ' +
    'For binary data pass base64 with encoding "base64". To produce Office documents, PDFs, images and other binary formats, ' +
    'prefer a run_python script (python-docx, openpyxl, python-pptx, fpdf2/reportlab, Pillow, matplotlib).',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Workspace-relative path.' },
      content: { type: 'string', description: 'The complete file content.' },
      encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'How content is encoded. Default utf8.' },
    },
    required: ['path', 'content'],
  },
  async run(input, { observer, workspace: ws }) {
    const path = ws.normalizePath(str(input.path, 'path'));
    const content = typeof input.content === 'string' ? input.content : str(input.content, 'content', false);
    if (ws.dirAt(path).exists && path) throw new ToolError(`"${path}" is a folder.`);
    requireObserved(observer, path, 'overwrite');
    ws.ensureParent(path);
    const file = ws.fileAt(path);
    const existed = file.exists;
    if (input.encoding === 'base64') await file.write(content, { encoding: 'base64' });
    else {
      // Over a CRLF file, the model's LF lines keep the file's endings.
      const previous = existed && file.size <= KEEP_ENDINGS_MAX_BYTES ? await file.text().catch(() => null) : null;
      await file.write(keepLineEndings(previous, content));
    }
    return { output: `${existed ? 'Overwrote' : 'Created'} ${path} (${formatSize(file.size)}).`, files: [path] };
  },
};

const editFile: Tool = {
  name: 'edit_file',
  description:
    'Replace an exact string in a text file. old_string must match the file exactly (including whitespace) and be unique unless replace_all is true. ' +
    'The file must have been read (or written by you) since it last changed, or the edit is refused. ' +
    'For Office documents and other binary formats, use run_python instead.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      old_string: { type: 'string', description: 'Exact text to replace.' },
      new_string: { type: 'string', description: 'Replacement text.' },
      replace_all: { type: 'boolean', description: 'Replace every occurrence. Default false.' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  async run(input, { observer, workspace: ws }) {
    const path = ws.normalizePath(str(input.path, 'path'));
    const file = existing(ws, path);
    requireObserved(observer, path, 'edit');
    const oldString = str(input.old_string, 'old_string');
    const newString = typeof input.new_string === 'string' ? input.new_string : '';
    const result = applyEdit(await file.text(), oldString, newString, !!input.replace_all);
    if ('error' in result && result.error === 'missing') throw new ToolError(`old_string was not found in ${path}. Read the file and copy the text exactly.`);
    if ('error' in result) {
      throw new ToolError(`old_string occurs ${result.count} times in ${path}. Add surrounding context to make it unique, or set replace_all.`);
    }
    const { text: next, count } = result;
    // Another chat could have written while file.text() was pending.
    requireObserved(observer, path, 'edit');
    await file.write(next);
    return { output: `Edited ${path} (${count} replacement${count === 1 ? '' : 's'}).`, files: [path] };
  },
};

// A folder handed over whole (a website, a game) presents at most this many of its files.
const MAX_PRESENTED = 100;

const presentFiles: Tool = {
  name: 'present_files',
  description:
    "Hand finished files to the user. They appear as cards under your reply and in the user's Library, where they can preview, share and save them. " +
    'Call it once the work is done, with only the files meant for the user (the report, the chart, the app or game and the files it needs to run). ' +
    'Leave out scratch and helper scripts, checks, tests, logs and intermediate files. A folder path presents every file in it. ' +
    'Without this call, every file the reply created or changed is shown.',
  parameters: {
    type: 'object',
    properties: {
      paths: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative paths of existing files or folders.' },
    },
    required: ['paths'],
  },
  async run(input, { workspace: ws }) {
    const raw: unknown[] = Array.isArray(input.paths) ? input.paths : typeof input.paths === 'string' ? [input.paths] : [];
    if (!raw.length) throw new ToolError('Pass the paths of the files to present.');
    const found = new Set<string>();
    const missing: string[] = [];
    for (const value of raw) {
      const path = ws.normalizePath(String(value));
      if (path && ws.dirAt(path).exists) {
        for (const e of await ws.walkAsync(path, MAX_PRESENTED)) found.add(e.path);
      } else if (path && ws.fileAt(path).exists) found.add(path);
      else missing.push(String(value));
    }
    const files = [...found].slice(0, MAX_PRESENTED);
    if (!files.length) throw new ToolError(`None of these exist in the workspace: ${missing.join(', ')}.`);
    const note = missing.length ? ` Not found, so not presented: ${missing.join(', ')}.` : '';
    return { output: `Presented ${files.length} file${files.length === 1 ? '' : 's'} to the user: ${files.join(', ')}.${note}`, files };
  },
};

const deletePath: Tool = {
  name: 'delete_path',
  description: 'Delete a workspace file or folder (folders are deleted with everything in them).',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  async run(input, { observer, workspace: ws }) {
    const path = ws.normalizePath(str(input.path, 'path'));
    if (!path) throw new ToolError('Refusing to delete the whole workspace.');
    const dir = ws.dirAt(path);
    if (dir.exists) {
      dir.delete();
      return { output: `Deleted folder ${path}.` };
    }
    existing(ws, path).delete();
    forgetObserved(observer, [path]);
    return { output: `Deleted ${path}.` };
  },
};

const movePath: Tool = {
  name: 'move_path',
  description: 'Move, rename or copy a workspace file or folder.',
  parameters: {
    type: 'object',
    properties: {
      from: { type: 'string' },
      to: { type: 'string' },
      copy: { type: 'boolean', description: 'Copy instead of moving. Default false.' },
    },
    required: ['from', 'to'],
  },
  async run(input, { observer, workspace: ws }) {
    const from = ws.normalizePath(str(input.from, 'from'));
    const to = ws.normalizePath(str(input.to, 'to'));
    if (!from || !to) throw new ToolError('Both paths must be inside the workspace and not the root.');
    const dir = ws.dirAt(from);
    const source = dir.exists ? dir : existing(ws, from);
    if (!dir.exists) requireObserved(observer, to, 'overwrite');
    // The model knows the destination's contents only if it knew the source's.
    const known = !dir.exists && isObserved(observer, from);
    ws.ensureParent(to);
    const target = dir.exists ? ws.dirAt(to) : ws.fileAt(to);
    if (input.copy) source.copySync(target, { overwrite: true });
    else source.moveSync(target, { overwrite: true });
    if (!input.copy) forgetObserved(observer, [from]);
    if (known) markObserved(observer, [to]);
    return { output: `${input.copy ? 'Copied' : 'Moved'} ${from} → ${to}.`, files: dir.exists ? [] : [to] };
  },
};

// ---- discovery -----------------------------------------------------------------------------

const listFiles: Tool = {
  name: 'list_files',
  description:
    'List workspace files. Without a pattern, lists one folder (default: the root). With a glob pattern such as "**/*.py" or "*.{docx,pdf}", lists matching files under the folder recursively.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Folder to list. Default the workspace root.' },
      pattern: { type: 'string', description: 'Glob to match file paths recursively.' },
    },
  },
  async run(input, ctx) {
    const { workspace } = ctx;
    workspace.ensure();
    const place = readPlace(ctx, typeof input.path === 'string' ? input.path : '');
    const { ws, path, shown } = place;
    const own = ws === workspace;
    const dir = ws.dirAt(path);
    if (!dir.exists) throw new ToolError(`No such folder: "${own ? path || '/' : shown(path)}".`);
    if (input.pattern) {
      const re = globToRegex(String(input.pattern));
      // Matched against the path in the folder listed, as for the workspace's own.
      const base = own || !path ? '' : `${path}/`;
      const matches = (await ws.walkAsync(path)).filter((e) => re.test(e.path.slice(base.length)));
      if (!matches.length) return { output: `No files match ${input.pattern}.` };
      return { output: clip(matches.slice(0, 1000).map((e) => `${shown(e.path)}  (${formatSize(e.size)})`).join('\n')) };
    }
    const entries = dir.list();
    if (!entries.length) return { output: own && !path ? 'The workspace is empty.' : `${shown(path)}/ is empty.` };
    const lines = entries
      .map((e) => (e instanceof Directory ? `${e.name}/` : `${e.name}  (${formatSize(e.size)})`))
      .sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b));
    return { output: clip(`${own && !path ? '(workspace root)' : `${shown(path)}/`}\n${lines.join('\n')}`) };
  },
};

// Accept the common leading flag from Rust/Python without rewriting literal or scoped groups.
function searchRegex(pattern: string, ignoreCase: boolean) {
  const inline = pattern.startsWith('(?i)');
  return new RegExp(inline ? pattern.slice(4) : pattern, inline || ignoreCase ? 'i' : '');
}

const searchFiles: Tool = {
  name: 'search_files',
  description:
    'Search text file contents with a regular expression. Returns matching lines as path:line: text. Binary and document formats are skipped (read those with read_file).',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'JavaScript regular expression. A leading (?i) also enables case-insensitive matching.' },
      path: { type: 'string', description: 'Folder or file to search. Default the whole workspace.' },
      glob: { type: 'string', description: 'Filter files by case-insensitive glob, e.g. "[ab]*.ts" or "{src/lib/**,src/components/**}/*.ts". Separate several with commas.' },
      ignore_case: { type: 'boolean' },
    },
    required: ['pattern'],
  },
  async run(input, ctx) {
    let re: RegExp;
    try {
      re = searchRegex(str(input.pattern, 'pattern'), !!input.ignore_case);
    } catch (e) {
      throw new ToolError(e instanceof Error ? e.message : `Invalid regular expression: ${e}`);
    }
    const only = input.glob ? globToRegex(String(input.glob)) : null;
    const { ws, path, shown } = readPlace(ctx, typeof input.path === 'string' ? input.path : '');
    // A file given as the path is searched alone (walk() only lists folders, so it would find nothing).
    const single = ws.kindAt(path) === 'file';
    const found: WorkspaceEntry[] = single
      ? [{ path, size: ws.fileAt(path).size, modified: 0 }]
      : await ws.walkAsync(path);
    const files = found.filter((e) => e.size <= MAX_TEXT_BYTES && !SKIP_SEARCH_EXT.test(e.path) && (!only || only.test(e.path)));
    const out: string[] = [];
    let total = 0;
    for (const e of files) {
      const bytes = await ws.fileAt(e.path).bytes();
      if (isBinary(bytes)) continue;
      const lines = new TextDecoder().decode(bytes).split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        total++;
        if (out.length < 300) out.push(`${shown(e.path)}:${i + 1}: ${lines[i].trim().slice(0, 300)}`);
      }
    }
    if (only && !files.length) return { output: `No searchable files matched the glob ${input.glob}.` };
    if (!total) return { output: `No matches in ${files.length} file${files.length === 1 ? '' : 's'}.` };
    return { output: clip(out.join('\n') + (total > out.length ? `\n\n[${total - out.length} more matches not shown]` : '')) };
  },
};

// ---- execution -----------------------------------------------------------------------------

/** What a run tool says about its result. `inputs` are the input_files it was given, if any. */
function scriptReport(r: ScriptResult, ws: Workspace, inputs?: string[]) {
  const parts: string[] = [];
  if (r.stdout) parts.push(r.stdout);
  if (r.value !== undefined && r.value !== 'None') parts.push(`=> ${r.value}`);
  if (r.stderr) parts.push(`[stderr]\n${r.stderr}`);
  if (r.error) parts.unshift(`[error]\n${r.error}`);
  if (r.written.length) parts.push(`[files written: ${r.written.join(', ')}]`);
  if (r.deleted.length) parts.push(`[files deleted: ${r.deleted.join(', ')}]`);
  if (ws.external && r.written.some((path) => /(^|\/)\./.test(path))) {
    parts.unshift('[Hidden files were saved to disk but are excluded from later project snapshots. Use delete_path to remove them.]');
  }
  if (r.skipped.length) {
    const paths = r.skipped.map((f) => f.path);
    // Those the error mentions first, however it words it.
    const sample = [...new Set([...paths.filter((path) => r.error?.includes(path)), ...paths])].slice(0, 5);
    parts.unshift(`[Snapshot skipped ${paths.length} file(s) due to size limits: ${sample.join(', ')}${r.skipped.length > 5 ? ', …' : ''}. List the files the script needs in input_files, or use run_shell if available.]`);
  }
  // Python's error for a file that isn't there, or that of the JavaScript runtime's fs.
  for (const [, , missing] of (r.error ?? '').matchAll(/No such file(?: or directory)?: (['"]?)(.+?)\1\r?$/gm)) {
    if (missing.startsWith('/') && !missing.startsWith('/workspace/')) continue;
    try {
      const path = ws.normalizePath(missing);
      const left = r.skipped.find((f) => f.path === path);
      if (!left && (!path || !ws.fileAt(path).exists)) continue;
      const why = left?.limit === 'file'
        ? `it is ${formatSize(left.size)}, over the 25 MiB per-file limit. Use run_shell if available.`
        : left
          ? `it is ${formatSize(left.size)} and did not fit in the 60 MiB snapshot. List it in input_files, or use run_shell if available.`
          : inputs && !inputs.some((p) => ws.normalizePath(p) === path)
            ? 'it exists in the workspace but is not in input_files. Add it there, or use run_shell if available.'
            : 'it exists in the workspace, but hidden and gitignored files are left out, as are files past the listing limit of a very large project. Use run_shell if available.';
      parts.unshift(`[Snapshot skipped ${path}, which the script tried to open: ${why}]`);
      break;
    } catch {
      // An invalid or out-of-workspace path must not mask the original traceback.
    }
  }
  return clip(parts.join('\n\n') || '(no output)');
}

const BACKGROUND_PARAM = {
  type: 'boolean',
  description:
    'Run as a background job and return at once with its id; collect the result later with job_output. Use for long work you can overlap with other steps.',
};

/** Starts `run` as a background job and reports its id; the result arrives via job_output. */
function background(
  ctx: ToolContext,
  tool: string,
  label: string,
  run: (signal: AbortSignal, jobId: string) => Promise<ToolOutcome>,
  peek?: Job['peek']
): ToolOutcome {
  const job = startJob({ conversationId: ctx.conversationId, messageId: ctx.messageId, toolId: ctx.callId, tool, label, run, peek });
  return {
    output:
      `Started background job ${job.id}. Keep working; its status shows in the context note. ` +
      'Collect the result with job_output (wait only if you are blocked on it), or stop it with job_kill. With nothing else to do, you can end your turn: you are told when it ends.',
  };
}

const INPUT_FILES_PARAM = {
  type: 'array',
  items: { type: 'string' },
  description:
    'Pass only the workspace file paths the script needs: those it reads, and existing ones it edits or appends to. Use [] for no inputs. Omit for the entire workspace.',
};

function inputFiles(value: unknown): string[] | undefined {
  if (value == null) return undefined;
  if (!Array.isArray(value) || value.some((p: unknown) => typeof p !== 'string' || !p.trim())) {
    throw new ToolError('input_files must be an array of workspace file paths.');
  }
  return value;
}

function scriptLabel(code: string) {
  return code.trim().split('\n')[0].slice(0, 60);
}

const runPython: Tool = {
  name: 'run_python',
  description:
    'Run a Python 3 script (Pyodide/WebAssembly) with the workspace as the current directory; files it writes are saved to the workspace. ' +
    'This is a snapshot: hidden and gitignored project files are excluded, with limits of 25 MiB per file and 60 MiB per transfer. In a workspace over that, files whose paths appear in the script are copied first, then small source files, then the rest from smallest to largest; ' +
    'pass input_files to choose them yourself. Use run_shell when available for excluded files. ' +
    'Packages imported by the script install automatically (numpy, pandas, openpyxl, lxml, Pillow, matplotlib, python-docx, python-pptx, pypdf, fpdf2, beautifulsoup4, ...); ' +
    'list any others in `packages`. Only pure-Python wheels or Pyodide builds work: no subprocess, no native binaries, no threads. ' +
    'Top-level await works; network access is via pyodide.http.pyfetch. Print results you need to see. Each run starts with fresh variables.',
  parameters: {
    type: 'object',
    properties: {
      input_files: INPUT_FILES_PARAM,
      code: { type: 'string', description: 'Python source.' },
      packages: { type: 'array', items: { type: 'string' }, description: 'Extra PyPI packages to install first.' },
      timeout_seconds: { type: 'number', description: 'Default 120 (600 in the background), max 1800.' },
      background: BACKGROUND_PARAM,
    },
    required: ['code'],
  },
  async run(input, ctx) {
    const code = str(input.code, 'code');
    const inputs = inputFiles(input.input_files);
    const exec = async (signal: AbortSignal, worker?: string): Promise<ToolOutcome> => {
      const r = await runScript({
        lang: 'python',
        inputs,
        code,
        packages: Array.isArray(input.packages) ? input.packages.map(String) : [],
        timeoutMs: seconds(input.timeout_seconds, worker ? 600 : 120, 1800),
        signal,
        worker,
        workspace: ctx.workspace,
      });
      return { output: scriptReport(r, ctx.workspace, inputs), isError: !!r.error, files: r.written };
    };
    if (!input.background) return exec(ctx.signal);
    // Its own worker, so foreground runs aren't stuck behind it; freed when it ends.
    return background(ctx, 'run_python', scriptLabel(code), (signal, jobId) =>
      exec(signal, `job:${jobId}`).finally(() => releaseWorker(`job:${jobId}`))
    );
  },
};

const runJavaScript: Tool = {
  name: 'run_javascript',
  description:
    'Run JavaScript (an async function body, in a browser Web Worker) against an in-memory copy of the workspace. ' +
    'Use `fs`: fs.list(dir?), fs.exists(p), fs.readText(p), fs.readBytes(p) → Uint8Array, fs.readJSON(p), fs.writeText(p, s), fs.writeBytes(p, bytes), fs.writeJSON(p, v), fs.remove(p). ' +
    'Written files are saved to the workspace. console.log/print output and the returned value come back to you. ' +
    'fetch works, and libraries load with `await import("https://esm.sh/<package>")` (e.g. jszip, pdf-lib, exceljs, docx, papaparse). No DOM. Save OffscreenCanvas frames with await fs.writeCanvas(\'frame.png\', canvas) to avoid raw RGBA transfers. Use background: true for long simulations.',
  parameters: {
    type: 'object',
    properties: {
      input_files: INPUT_FILES_PARAM,
      code: { type: 'string', description: 'Body of an async function; `return` a value to see it.' },
      timeout_seconds: { type: 'number', description: 'Default 60 (600 in the background), max 1800.' },
      background: BACKGROUND_PARAM,
    },
    required: ['code'],
  },
  async run(input, ctx) {
    const code = str(input.code, 'code');
    const inputs = inputFiles(input.input_files);
    const exec = async (signal: AbortSignal, worker?: string): Promise<ToolOutcome> => {
      const r = await runScript({
        lang: 'javascript',
        inputs,
        code,
        timeoutMs: seconds(input.timeout_seconds, worker ? 600 : 60, 1800),
        signal,
        worker,
        workspace: ctx.workspace,
      });
      return { output: scriptReport(r, ctx.workspace, inputs), isError: !!r.error, files: r.written };
    };
    if (!input.background) return exec(ctx.signal);
    return background(ctx, 'run_javascript', scriptLabel(code), (signal, jobId) =>
      exec(signal, `job:${jobId}`).finally(() => releaseWorker(`job:${jobId}`))
    );
  },
};

const ANDROID_SHELL_DESCRIPTION =
  "Run a command with Android's /system/bin/sh in the workspace folder. Only the phone's built-in utilities exist " +
  '(typically ls, cat, cp, mv, rm, mkdir, find, grep, sed, awk, sort, uniq, wc, head, tail, tar, gzip, unzip, base64, md5sum, sha256sum, date, ...): ' +
  'there is no python, node, git or package manager here, so use run_python / run_javascript for scripting. Commands run as the app with access to the app\'s private storage; stay inside the workspace.';

/** On the desktop app the shell is the PC's own, with whatever is installed there. */
function desktopShellDescription() {
  const c = desktopConfig()!;
  const shell = c.shell === 'PowerShell' ? 'Windows PowerShell 5.1 (PowerShell syntax: `;` between commands, `$env:NAME`, Get-ChildItem, ...; it does not expand wildcards for programs, so use `rg -g "*.ts" text src`, not `rg text src/*.ts`)' : c.shell;
  return (
    `Run a command on this computer (${c.os}) with ${shell}, in the chat's workspace folder. ` +
    (c.os === 'windows' ? 'TEMP and TMP point to Clanker’s shell-tmp cache, not the usual Windows temp directory; what is left there untouched for a day is deleted. ' : '') +
    "The computer's installed programs are available (for example git, python, node or a package manager, if installed): prefer them to run_python / run_javascript for real builds, tests and tools. " +
    'It returns once the command itself ends; programs it leaves running stay open. Run servers and watchers as background jobs instead, where you have them, so they can be stopped. ' +
    'Commands run as the user, so be careful with anything that changes files outside the workspace.'
  );
}

const SHELL_PARAMS = {
  command: { type: 'string' },
  timeout_seconds: { type: 'number', description: 'How long it may run before it is killed. Default 600, max 1800. You wait for at most 120 of them: a command still going then moves to the background.' },
  background: BACKGROUND_PARAM,
};
/** For whoever can't have background jobs, and so waits for the whole of it. */
const SHELL_TIMEOUT_ALONE = { type: 'number', description: 'How long it may run before it is killed. Default 120, max 1800.' };

/** A command that takes longer than this goes on as a background job, so the model isn't held up. */
const MOVE_AFTER_MS = 120_000;

const runShell: Tool = {
  name: 'run_shell',
  get description() {
    const own = desktopConfig() ? desktopShellDescription() : shellAvailable() ? ANDROID_SHELL_DESCRIPTION : '';
    if (!hasDevices()) return own;
    const devices = reachableDevices()
      .filter((d) => !d.local)
      .map((d) => `${d.handle} (${d.os ?? 'unknown OS'}${d.shell ? `, ${d.shell}` : ''})`);
    const remote = devices.length
      ? `With device, it runs on one of the user's other devices instead: ${devices.join(', ')}, in cwd (default: its first shared folder). Use that device's shell syntax.`
      : '';
    return [own || 'Run a command on one of the user\'s devices (pass device).', remote].filter(Boolean).join(' ');
  },
  get parameters() {
    if (!hasDevices()) return { type: 'object', properties: SHELL_PARAMS, required: ['command'] };
    return {
      type: 'object',
      properties: {
        ...SHELL_PARAMS,
        device: { type: 'string', description: shellAvailable() ? 'Device handle to run on. Omit for this chat\'s workspace here.' : 'Device handle to run on.' },
        cwd: { type: 'string', description: 'With device: the folder to run in.' },
      },
      required: shellAvailable() ? ['command'] : ['command', 'device'],
    };
  },
  async run(input, ctx) {
    const command = str(input.command, 'command');
    if (!shellAvailable()) throw new ToolError('This device has no shell of its own: pass device to run on one of your other devices.');
    if (!ctx.jobs) return shell(ctx.workspace, command, seconds(input.timeout_seconds, 120, 1800), ctx.signal);
    const id = uid();
    const label = command.split('\n')[0].slice(0, 60);
    const run = async (signal: AbortSignal) => {
      const outcome = await shell(ctx.workspace, command, seconds(input.timeout_seconds, 600, 1800), signal, id);
      // As a job it ends after its call did, which is where this is done otherwise.
      if (outcome.files?.length) forgetSynced(ctx.workspace, outcome.files);
      return outcome;
    };
    const peek = ClankerShell?.peek && (() => ClankerShell!.peek!(id));
    if (input.background) return background(ctx, 'run_shell', label, run, peek);
    const r = await runOrMove({ conversationId: ctx.conversationId, messageId: ctx.messageId, toolId: ctx.callId, tool: 'run_shell', label, run, peek }, MOVE_AFTER_MS, ctx.signal);
    if ('outcome' in r) return r.outcome;
    return {
      output:
        `Still running after ${MOVE_AFTER_MS / 60_000} minutes, so it moved to the background as job ${r.job.id}. It was not interrupted: don't run it again, and leave alone the files it is working on. ` +
        'Go on with other steps, or if everything left depends on it, end your turn: you are told when it ends. job_output shows how it is doing, job_kill stops it.' +
        (r.job.latest ? `\n\nIts output so far:\n${clip(r.job.latest.text) || '(none)'}` : ''),
    };
  },
};

/** Runs through ../devices/tools (see executeTool); this is only its place in the tool list. */
const transferFile: Tool = {
  ...transferFileTool,
  async run() {
    throw new ToolError('transfer_file needs a device on one end.');
  },
};

/** The folder commands get for their temporary files, made when it's not there. */
async function shellTemp() {
  const tmp = new Directory(Paths.cache, 'shell-tmp');
  // Making one that exists is fine by the host, and unlike the calls below it doesn't block the window.
  if (isDesktop()) await localJson('/local/fs/create', { path: tmp.uri, intermediates: true });
  else if (!tmp.exists) tmp.create({ intermediates: true });
  return tmp;
}

export async function shell(ws: Workspace, command: string, timeoutMs: number, signal: AbortSignal, id = uid()): Promise<ToolOutcome> {
  if (!ClankerShell) throw new ToolError('The shell is not available in this build of the app.');
  await ws.ready();
  const [before, tmp] = await Promise.all([snapshot(ws), shellTemp()]);
  if (signal.aborted) throw new ToolError('Stopped.');
  const onAbort = () => ClankerShell!.kill(id);
  signal.addEventListener('abort', onAbort);
  let r;
  try {
    r = await ClankerShell.exec(id, command, ws.path(), timeoutMs, {
      HOME: ws.path(),
      TMPDIR: decodeURIComponent(tmp.uri.replace(/^file:\/\//, '')).replace(/\/+$/, ''),
    });
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  const parts: string[] = [];
  if (r.stdout) parts.push(r.stdout.replace(/\n$/, ''));
  if (r.stderr) parts.push(`[stderr]\n${r.stderr.replace(/\n$/, '')}`);
  if (r.truncated) parts.push('[output past 256 KB was dropped]');
  if (r.leftOpen) parts.push('[still running: a program this command started; its later output is not shown]');
  parts.push(r.timedOut ? '[timed out; the process was killed]' : `[exit code: ${r.exitCode}]`);
  return { output: clip(parts.join('\n\n')), isError: r.timedOut || r.exitCode !== 0, files: await changedSince(ws, before) };
}

// ---- background jobs -----------------------------------------------------------------------

const jobOutput: Tool = {
  name: 'job_output',
  description:
    "Get a background job's status with its latest output and, once it has finished, its full result. Without job_id, lists this chat's jobs. " +
    'Set wait to block until the job finishes (up to timeout_seconds); only do that when you have nothing else to do.',
  parameters: {
    type: 'object',
    properties: {
      job_id: { type: 'string' },
      wait: { type: 'boolean', description: 'Wait for the job to finish. Default false.' },
      timeout_seconds: { type: 'number', description: 'How long to wait. Default 60, max 600.' },
    },
  },
  async run(input, { conversationId, signal }) {
    if (!input.job_id) {
      const list = jobsOf(conversationId);
      return { output: list.length ? list.map(describeJob).join('\n') : 'No background jobs in this chat.' };
    }
    const job = getJob(String(input.job_id));
    if (!job || job.conversationId !== conversationId) {
      throw new ToolError(`No job "${input.job_id}" in this chat. Jobs don't survive an app restart.`);
    }
    if (job.status === 'running' && input.wait) await waitForJob(job, seconds(input.timeout_seconds, 60, 600), signal);
    if (job.status === 'running') {
      await look(job);
      markTold([job]);
      return { output: `${describeJob(job)}. No result yet.${job.latest ? `\n\nIts latest output:\n${job.latest.text || '(none)'}` : ''}` };
    }
    job.collected = true;
    const outcome = job.outcome!;
    return { output: `${describeJob(job)}.\n\n${outcome.output}`, isError: outcome.isError, files: outcome.files };
  },
};

/** How long job_kill waits for the job to end. Stopping a command takes well under a second. */
const STOP_WAIT_MS = 8_000;

const jobKill: Tool = {
  name: 'job_kill',
  description: 'Stop a running background job whose result no longer matters.',
  parameters: { type: 'object', properties: { job_id: { type: 'string' } }, required: ['job_id'] },
  async run(input, { conversationId, signal }) {
    const job = getJob(String(input.job_id));
    if (!job || job.conversationId !== conversationId) throw new ToolError(`No job "${input.job_id}" in this chat.`);
    if (!killJob(job.id)) return { output: `${describeJob(job)}; nothing to stop.` };
    job.collected = true;
    // Until its processes have gone: what comes next may need the port or files they held.
    await waitForJob(job, STOP_WAIT_MS, signal);
    if (job.finishedAt != null) return { output: `Stopped ${job.id}.` };
    return { output: `Told ${job.id} to stop, but it hasn't ended yet: its processes may still be running. Check with job_output.` };
  },
};

// ---- web -----------------------------------------------------------------------------------

// Text pages are returned this many characters at a time.
const WEB_PAGE_CHARS = 20_000;
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const TEXT_TYPE = /^text\/|[+/](json|xml|javascript|ecmascript|yaml|csv|markdown)$/;
// A converted page shorter than this is probably built by JavaScript.
const MIN_PAGE_CHARS = 500;
// Statuses sites answer bots with.
const BLOCKED_STATUS = [401, 403, 429, 503];
// Sources keep this much of a snippet; they are only shown in the sources list.
const SOURCE_SNIPPET_CHARS = 200;

function sourceSnippet(text: string) {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SOURCE_SNIPPET_CHARS ? `${flat.slice(0, SOURCE_SNIPPET_CHARS).trimEnd()}…` : flat;
}

const webSearch: Tool = {
  name: 'web_search',
  description:
    'Search the web. Returns titles, URLs and snippets or page excerpts; open the promising results with web_fetch when you need more than the excerpt. ' +
    'Use it for current events, prices, documentation, niche facts and anything you are unsure of or that may have changed since your training.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to search for, phrased as you would in a search engine.' },
      count: { type: 'integer', description: 'How many results, 1-20. Default 8.' },
    },
    required: ['query'],
  },
  async run(input, { signal }) {
    const query = str(input.query, 'query');
    const count = Math.min(20, Math.max(1, Number(input.count) || 8));
    const { results, provider, failures } = await searchWeb(query, count, signal);
    const note = failures.length ? `[${failures.join(' ')} Results from ${SEARCH_PROVIDERS[provider].label}.]\n\n` : '';
    if (!results.length) return { output: `${note}No results for “${query}”.` };
    const list = results.map(
      (r, i) =>
        `${i + 1}. ${r.title}\n   ${r.url}${r.date ? ` · ${r.date}` : ''}${r.snippet ? `\n   ${r.snippet.replace(/\n/g, '\n   ')}` : ''}`
    );
    return {
      output: clip(note + list.join('\n\n')),
      sources: results.map((r) => ({
        url: r.url,
        title: r.title,
        ...(r.snippet ? { snippet: sourceSnippet(r.snippet) } : {}),
        ...(r.date ? { date: r.date } : {}),
      })),
    };
  },
};

const webFetch: Tool = {
  name: 'web_fetch',
  description:
    'Fetch a URL (http or https). Web pages come back as markdown with their links; long ones come in parts, so pass start to read on. ' +
    'Pages that need JavaScript or turn away direct requests are loaded through a browser service automatically. ' +
    'Files that are not text (PDFs, images, Office documents, archives, ...) are saved to the workspace under downloads/, to open with read_file or a script. ' +
    'Pass save_as to save any response, text included, to a workspace path instead of reading it.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      start: { type: 'integer', description: 'Character offset to read from, for pages longer than one result. Default 0.' },
      raw: { type: 'boolean', description: 'Return HTML source instead of converting it to markdown. Default false.' },
      save_as: { type: 'string', description: 'Workspace path to save the response to.' },
    },
    required: ['url'],
  },
  async run(input, { conversationId, observer, signal, workspace: ws, side, planner }) {
    const url = str(input.url, 'url').trim();
    if (!/^https?:\/\//i.test(url)) throw new ToolError('Only http and https URLs can be fetched.');
    if (planner && input.save_as) throw new ToolError('Only the executor can save downloads.');
    if (side && input.save_as) throw new ToolError('A side chat can’t save files. Leave out save_as to read the page.');
    const saveAs = input.save_as ? ws.normalizePath(str(input.save_as, 'save_as')) : '';
    if (saveAs) {
      if (ws.dirAt(saveAs).exists) throw new ToolError(`"${saveAs}" is a folder.`);
      requireObserved(observer, saveAs, 'overwrite');
    }
    const res = await download(url, signal, MAX_DOWNLOAD_BYTES, saveAs ? 300_000 : 60_000);
    const textual =
      !saveAs && res.bytes.length <= MAX_TEXT_BYTES && (TEXT_TYPE.test(res.type) || (!res.type && !isBinary(res.bytes)));

    if (!textual) {
      if (!res.ok) throw new ToolError(`HTTP ${res.status} from ${res.url}.`);
      if (planner) throw new ToolError('Only the executor can download binary files.');
      if (side) throw new ToolError(`${res.url} is a file${res.type ? ` (${res.type})` : ''}, not a page, and a side chat can’t save files to open them.`);
      const path = saveAs || ws.freePath(res.filename, 'downloads');
      ws.ensureParent(path);
      const file = ws.fileAt(path);
      await file.write(res.bytes);
      return {
        output: `Saved ${res.url} to ${path} (${formatSize(file.size)}${res.type ? `, ${res.type}` : ''}).${
          saveAs ? '' : ' Open it with read_file, or process it with a script.'
        }`,
        files: [path],
      };
    }

    let text = new TextDecoder().decode(res.bytes);
    let title = '';
    let image = '';
    let status = res.status;
    let via = '';
    const html = /html/.test(res.type) || (!res.type && /^\s*<(!doctype html|html)/i.test(text));
    if (html && !input.raw) {
      ({ title, text, image } = htmlToMarkdown(text, res.url));
      // Little text usually means the page is built by JavaScript, and these statuses a bot wall: a real browser gets past both.
      if (text.length < MIN_PAGE_CHARS || BLOCKED_STATUS.includes(res.status)) {
        try {
          const rendered = await renderPage(res.url, signal);
          if (rendered.text.length > text.length) {
            ({ title, text, status } = rendered);
            image ||= rendered.image;
            via = '[Loaded through Firecrawl, since the page needs JavaScript or turned away a direct request.]';
          }
        } catch (e) {
          if (signal.aborted) throw e;
          via = `[The page may need JavaScript, but loading it through Firecrawl failed: ${e instanceof Error ? e.message : e}]`;
        }
      }
    }
    const ok = status >= 200 && status < 400;
    const start = Math.max(0, Number(input.start) || 0);
    const page = text.slice(start, start + WEB_PAGE_CHARS);
    const end = start + page.length;
    const header = [
      title && `# ${title}`,
      `URL: ${res.url}`,
      image && `Preview image: ${image}`,
      !ok && `HTTP ${status}`,
      via,
      (start > 0 || end < text.length) &&
        `[Characters ${start}-${end} of ${text.length}.${end < text.length ? ` Pass start=${end} to read on.` : ''}]`,
    ].filter(Boolean);
    return {
      output: `${header.join('\n')}\n\n${page || '[no text]'}`,
      isError: !ok,
      ...(ok ? { sources: [{ url: res.url, ...(title ? { title } : {}), snippet: sourceSnippet(text.slice(0, 600)) }] } : {}),
    };
  },
};

// ---- context management --------------------------------------------------------------------

const scopeOf = (ctx: ToolContext) => ({ conversationId: ctx.conversationId, replyId: ctx.messageId, step: ctx.step });

const compressTool: Tool = {
  name: 'compress',
  description:
    'Replace ranges of the conversation history with summaries you write, to free context. History items are tagged [mN · ~size tokens]; ' +
    'a range from..to covers every item between them, including assistant text. The summary becomes your only record of the range ' +
    '(the user still sees the original), so make it self-contained; the system prompt says what to keep. Earlier blocks inside a range are absorbed. ' +
    'Pass every range in one call rather than calling repeatedly.',
  parameters: {
    type: 'object',
    properties: {
      ranges: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'First ref, e.g. "m4".' },
            to: { type: 'string', description: 'Last ref, inclusive. Same as from for one item.' },
            summary: { type: 'string', description: 'What replaces the range.' },
          },
          required: ['from', 'to', 'summary'],
        },
      },
    },
    required: ['ranges'],
  },
  async run(input, ctx) {
    return { output: compress(scopeOf(ctx), input.ranges) };
  },
};

const decompressTool: Tool = {
  name: 'decompress',
  description:
    'Restore a compressed block (bN). By default goes back one level (blocks it absorbed reappear); full restores the original items. Check sizes with context_status first.',
  parameters: {
    type: 'object',
    properties: {
      block_id: { type: 'string', description: 'e.g. "b3".' },
      full: { type: 'boolean', description: 'Restore the original items. Default false.' },
    },
    required: ['block_id'],
  },
  async run(input, ctx) {
    return { output: decompress(scopeOf(ctx), input.block_id, !!input.full) };
  },
};

const searchContextTool: Tool = {
  name: 'search_context',
  description:
    "Search this chat's full history, including the originals inside compressed blocks, for words or a phrase. Use it to find which block to decompress, or to recall a detail.",
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  async run(input, ctx) {
    return { output: searchContext(scopeOf(ctx), input.query) };
  },
};

const retrieveOutputTool: Tool = {
  name: 'retrieve_output',
  description:
    'Get back the output of an earlier tool call as it was: one the app put aside to free context (a placeholder stands in its place), or one inside a compressed block. ' +
    'Reads it from this chat, so nothing runs again. For the current state of a file or page, call the original tool instead.',
  parameters: {
    type: 'object',
    properties: {
      ref: { type: 'string', description: 'The step that made the call, e.g. "m12".' },
      call: { type: 'integer', description: 'Which call of that step, from 1, when it made several.' },
      offset: { type: 'integer', description: 'Character to read from, for long outputs. Default 0.' },
    },
    required: ['ref'],
  },
  async run(input, ctx) {
    return { output: retrieveOutput(scopeOf(ctx), input, pageChars(ctx.budget)) };
  },
};

const contextStatusTool: Tool = {
  name: 'context_status',
  description: 'Show the estimated size of the history, the compressed blocks, and the largest items that could be compressed.',
  parameters: { type: 'object', properties: {} },
  async run(_input, ctx) {
    return { output: contextStatus(scopeOf(ctx), ctx.budget) };
  },
};

// ---- memory -------------------------------------------------------------------------------

const memoryById = (conversationId: string, id: unknown) => {
  const memory = memoryInPool(conversationId, id);
  if (!memory) throw new ToolError(`No memory "${id}". Saved memories and their ids are in the system prompt and the context notes; memory_search finds the rest.`);
  return memory;
};

const ALWAYS_PARAM = {
  type: 'boolean',
  description:
    'true for a standing preference or rule every chat should follow (how to answer, what never to do); false for a fact that only matters when it comes up. Left out, the wording decides.',
};

const SENSITIVE_PARAM = {
  type: 'boolean',
  description: `Whether to keep it from the always-on agent while it answers other people on WhatsApp: ${SENSITIVE}`,
};

/** How a memory stands after a save, for the model. */
const standing = (conversationId: string, id: string) => {
  const sensitive = memoryInPool(conversationId, id)?.sensitive;
  return sensitive === undefined ? '' : sensitive ? ' It is sensitive: kept out of WhatsApp replies.' : ' It isn’t sensitive: WhatsApp replies may use it.';
};

const memorySave: Tool = {
  name: 'memory_save',
  description:
    'Save a fact about the user to memory, so future chats know it. One short, self-contained fact per call, in the third person (e.g. "Works as a nurse on night shifts"). Never a password, one-time code, API key or other secret. Returns its id, and any saved memories that look alike, to merge.',
  parameters: { type: 'object', properties: { text: { type: 'string' }, sensitive: SENSITIVE_PARAM, always: ALWAYS_PARAM }, required: ['text', 'sensitive'] },
  async run(input, { conversationId }) {
    const text = str(input.text, 'text');
    const id = useMemory.getState().add(text, 'model', conversationId, memoryPool(conversationId), typeof input.always === 'boolean' ? input.always : undefined, judged(input.sensitive));
    const alike = await similarMemories(conversationId, id);
    return {
      output: `Saved as memory ${id}.${standing(conversationId, id)}${
        alike.length
          ? `\nSimilar memories were already saved. If one says the same or is now out of date, merge them: memory_update one, memory_forget the other.\n${listMemories(alike)}`
          : ''
      }`,
    };
  },
};

const memoryUpdate: Tool = {
  name: 'memory_update',
  description: 'Replace the text of a saved memory, e.g. when the user corrects it or to merge related memories.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'string' }, text: { type: 'string', description: 'The new text.' }, sensitive: SENSITIVE_PARAM, always: ALWAYS_PARAM },
    required: ['id', 'text', 'sensitive'],
  },
  async run(input, { conversationId }) {
    const memory = memoryById(conversationId, input.id);
    useMemory.getState().update(memory.id, str(input.text, 'text'), typeof input.always === 'boolean' ? input.always : undefined, judged(input.sensitive, memory));
    return { output: `Updated memory ${memory.id}.${standing(conversationId, memory.id)}` };
  },
};

const memoryForget: Tool = {
  name: 'memory_forget',
  description: 'Delete a saved memory that the user wants forgotten or has said is wrong or out of date.',
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  async run(input, { conversationId }) {
    const memory = memoryById(conversationId, input.id);
    useMemory.getState().remove(memory.id);
    // Without its text: what the user wants forgotten shouldn't be written into the chat once more.
    return { output: `Forgot memory ${memory.id}.` };
  },
};

const memorySearch: Tool = {
  name: 'memory_search',
  description:
    "Search everything saved to memory about the user, by meaning and by words. The system prompt holds only the memories meant for every chat; look here before asking the user for something they may have told you before, or to find a memory's id to change it.",
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to look for, in a few words, e.g. "graphics card".' },
      limit: { type: 'integer', description: 'How many memories, 1-50. Default 10.' },
    },
    required: ['query'],
  },
  async run(input, { conversationId }) {
    const query = str(input.query, 'query');
    const found = await searchMemories(conversationId, query, Math.min(50, Math.max(1, Number(input.limit) || 10)));
    return { output: found.length ? listMemories(found) : `No saved memory matches "${query}".` };
  },
};

const searchChatsTool: Tool = {
  name: 'search_chats',
  description:
    "Search the user's other chats in this app for words or a phrase. Returns matching chats (title, chat_id, date) with snippets; open one with read_chat.",
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      limit: { type: 'integer', description: 'How many chats, 1-20. Default 8.' },
    },
    required: ['query'],
  },
  async run(input, { conversationId }) {
    const limit = Math.min(20, Math.max(1, Number(input.limit) || 8));
    return { output: await searchChats(str(input.query, 'query'), conversationId, limit) };
  },
};

const readChatTool: Tool = {
  name: 'read_chat',
  description: 'Read the transcript of another chat by its chat_id (from search_chats). Long chats come in parts; pass offset to read on.',
  parameters: {
    type: 'object',
    properties: {
      chat_id: { type: 'string' },
      offset: { type: 'integer', description: 'Character offset to read from. Default 0.' },
    },
    required: ['chat_id'],
  },
  async run(input, { conversationId, side }) {
    const named = [...chatsNamedIn(conversationId), ...(side?.chats ?? [])];
    return { output: clip(readChat(conversationId, str(input.chat_id, 'chat_id'), Math.max(0, Number(input.offset) || 0), named)) };
  },
};

// ---- skills -------------------------------------------------------------------------------

/** Where a loaded skill's files are copied in the workspace, so its scripts can run there. */
const skillCopyDir = (name: string) => `.skills/${name}`;

function noSkill(name: string, conversationId: string) {
  const names = offeredSkills(conversationId).map((s) => s.name);
  return new ToolError(`No skill "${name}". Available skills: ${names.length ? names.join(', ') : 'none'}.`);
}

/** One of Clanker's own skills, to change. */
function ownSkill(name: string, conversationId: string) {
  const skill = useSkills.getState().skills[name];
  if (skill?.enabled) return skill;
  const found = foundSkills(conversationId).find((s) => s.name === name);
  if (found) {
    throw new ToolError(
      `"${name}" is installed for other agents, in ${foundPath(found)}, so skill_manage can't change it. Leave it as it is unless the user asks you to edit its files there.`
    );
  }
  throw noSkill(name, conversationId);
}

/** Copies a skill's files into the workspace. Returns them as lines for the model. */
function copySkillFiles(workspace: Workspace, name: string, files: { path: string; size: number }[], fileAt: (path: string) => File) {
  const dir = skillCopyDir(name);
  for (const f of files) {
    const dest = `${dir}/${f.path}`;
    workspace.ensureParent(dest);
    const target = workspace.fileAt(dest);
    if (target.exists) target.delete();
    fileAt(f.path).copySync(target);
  }
  return files.map((f) => `- ${dir}/${f.path} (${formatSize(f.size)})`).join('\n');
}

function skillFileText(name: string, path: string, file: File, files: string[]) {
  if (!file.exists) throw new ToolError(`Skill "${name}" has no file "${path}". Its files: ${files.join(', ') || 'none'}.`);
  const bytes = file.bytesSync();
  if (isBinary(bytes)) {
    return `${path} is a binary file (${formatSize(bytes.length)}). Load the skill to copy it into the workspace at ${skillCopyDir(name)}/.`;
  }
  return clip(new TextDecoder().decode(bytes));
}

/** skill_view for a skill installed for another agent, which stays where it is. */
async function viewFound(skill: FoundSkill, path: string, { workspace, planner }: ToolContext) {
  const files = await foundSkillFiles(skill);
  const fileAt = (p: string) => new File(skill.dir, ...p.split('/'));
  if (path) return { output: skillFileText(skill.name, path, fileAt(skillPath(path)), files?.map((f) => f.path) ?? []) };
  const text = clip(readFoundMd(skill));
  const at = foundPath(skill);
  const notes = [`This skill is installed for other agents, in ${at}. Where it names another agent's tools or commands, use yours that do the same.`];
  if (!files) {
    notes.push(`It has too many files to copy into the workspace: read them with skill_view, or use them where they are.`);
  } else if (files.length && planner) {
    notes.push(`Read-only preview. Executor must load the skill before using its files: ${files.map((f) => f.path).join(', ')}`);
  } else if (files.length && workspace.external && skill.dir.startsWith(workspace.dir.uri)) {
    const dir = workspace.normalizePath(at);
    notes.push(`Its files are in the workspace (paths in ${SKILL_FILE} are relative to ${dir}/):\n${files.map((f) => `- ${dir}/${f.path} (${formatSize(f.size)})`).join('\n')}`);
  } else if (files.length) {
    notes.push(`Its files, copied into the workspace (paths in ${SKILL_FILE} are relative to ${skillCopyDir(skill.name)}/):\n${copySkillFiles(workspace, skill.name, files, fileAt)}`);
  }
  return { output: `${text}\n\n[${notes.join('\n')}]` };
}

/** Instructions from a model: a SKILL.md body, or a whole SKILL.md whose body is taken. */
function bodyOf(content: string) {
  const parsed = parseSkillMd(content);
  return parsed.hasFrontmatter ? parsed.body : content;
}

const skillView: Tool = {
  name: 'skill_view',
  description:
    `Load a skill by name: its full instructions (${SKILL_FILE}) and a list of its files. The files are copied into the workspace under .skills/<name>/ so its scripts can run there. ` +
    'Pass file to read one of its files (e.g. a reference it points to) instead.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      file: { type: 'string', description: `A file in the skill, e.g. "references/forms.md". Omit to load ${SKILL_FILE}.` },
    },
    required: ['name'],
  },
  async run(input, ctx) {
    const { workspace, planner, conversationId } = ctx;
    const name = str(input.name, 'name');
    const asked = str(input.file, 'file', false);
    const path = asked.toLowerCase() === SKILL_FILE.toLowerCase() ? '' : asked;
    const skill = useSkills.getState().skills[name];
    if (!skill?.enabled) {
      const found = foundSkills(conversationId).find((s) => s.name === name);
      if (!found) throw noSkill(name, conversationId);
      return viewFound(found, path, ctx);
    }
    if (path) return { output: skillFileText(skill.name, path, skillFile(skill.name, path), skill.files) };
    const text = readSkillMd(skill.name);
    const files = listSkillFiles(skill.name);
    if (!files.length) return { output: clip(text) };
    if (planner) return { output: clip(text) + '\n\n[Read-only preview. Executor must load the skill before using its files: ' + skill.files.join(', ') + ']' };
    const listing = copySkillFiles(workspace, skill.name, files, (p) => skillFile(skill.name, p));
    return {
      output: `${clip(text)}\n\n[This skill's files, copied into the workspace (paths in ${SKILL_FILE} are relative to ${skillCopyDir(skill.name)}/):\n${listing}]`,
    };
  },
};

const SKILL_ACTIONS = ['create', 'patch', 'edit', 'write_file', 'remove_file', 'delete'];

const skillManage: Tool = {
  name: 'skill_manage',
  description:
    'Create, improve or remove skills, your procedural memory for kinds of task. Actions: ' +
    '"create" (name, description, content) saves a new skill; ' +
    `"patch" (name, old_string, new_string, replace_all?) makes a targeted fix to its ${SKILL_FILE}, the preferred way to improve one; ` +
    '"edit" (name, content and/or description) rewrites its instructions or description; ' +
    '"write_file" (name, file_path, file_content) adds or replaces a script, reference or template in it; ' +
    '"remove_file" (name, file_path); "delete" (name) removes a skill a model made.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: SKILL_ACTIONS },
      name: { type: 'string', description: 'Lowercase letters, digits and hyphens, e.g. "excel-pivot-reports".' },
      description: {
        type: 'string',
        description: 'What the skill does and when to use it, in one or two sentences; models choose skills by this.',
      },
      content: { type: 'string', description: `The instructions: the markdown body of ${SKILL_FILE}, without frontmatter.` },
      old_string: { type: 'string', description: `For patch: text in ${SKILL_FILE} to replace, copied exactly.` },
      new_string: { type: 'string', description: 'For patch: the replacement.' },
      replace_all: { type: 'boolean', description: 'For patch: replace every occurrence.' },
      file_path: { type: 'string', description: 'For write_file and remove_file: a path in the skill, e.g. "scripts/convert.py".' },
      file_content: { type: 'string', description: "For write_file: the file's text." },
    },
    required: ['action', 'name'],
  },
  async run(input, { conversationId }) {
    const action = str(input.action, 'action');
    const name = str(input.name, 'name').trim();
    if (!SKILL_ACTIONS.includes(action)) throw new ToolError(`Unknown action "${action}". Use one of: ${SKILL_ACTIONS.join(', ')}.`);
    if (action === 'create') {
      const existing = useSkills.getState().skills[name];
      if (existing) {
        throw new ToolError(
          existing.enabled
            ? `A skill named "${name}" already exists. Improve it with patch or edit, or pick another name.`
            : `A skill named "${name}" exists but the user turned it off. Pick another name.`
        );
      }
      if (foundSkills(conversationId).some((s) => s.name === name)) {
        throw new ToolError(`A skill named "${name}" is already installed for other agents on this computer. Use it, or pick another name.`);
      }
      const content = str(input.content, 'content');
      const description = str(input.description, 'description', false) || parseSkillMd(content).description;
      const skill = saveSkill({ skillMd: buildSkillMd(name, description, bodyOf(content)), name, source: 'model', conversationId });
      return { output: `Saved skill "${skill.name}". New chats are offered it.` };
    }
    const skill = ownSkill(name, conversationId);
    switch (action) {
      case 'patch': {
        const count = patchSkillMd(
          skill.name,
          str(input.old_string, 'old_string'),
          typeof input.new_string === 'string' ? input.new_string : '',
          input.replace_all === true,
          'model',
          conversationId
        );
        return { output: `Patched ${skill.name}/${SKILL_FILE} (${count} ${count === 1 ? 'replacement' : 'replacements'}).` };
      }
      case 'edit': {
        const content = str(input.content, 'content', false);
        const description = str(input.description, 'description', false);
        if (!content && !description) throw new ToolError('Pass content, description or both.');
        const fields = { description: description || undefined, body: content ? bodyOf(content) : undefined };
        updateSkillMd(skill.name, withSkillFields(readSkillMd(skill.name), fields), 'model', conversationId);
        return { output: `Updated skill "${skill.name}".` };
      }
      case 'write_file': {
        const content = typeof input.file_content === 'string' ? input.file_content : '';
        const path = writeSkillFile(skill.name, str(input.file_path, 'file_path'), content, 'model', conversationId);
        return { output: `Wrote ${skill.name}/${path}. Load the skill again to copy it into the workspace.` };
      }
      case 'remove_file':
        removeSkillFile(skill.name, str(input.file_path, 'file_path'), 'model');
        return { output: `Removed ${input.file_path} from ${skill.name}.` };
      default:
        if (skill.source !== 'model' && skill.source !== 'auto') {
          throw new ToolError(`"${skill.name}" was added by the user; only they can delete it, in Skills. Patch it instead if it is wrong.`);
        }
        deleteSkill(skill.name);
        return { output: `Deleted skill "${skill.name}".` };
    }
  },
};

const SKILL_TOOLS: Tool[] = [skillView, skillManage];

const BACKGROUND_TOOLS = [runPython.name, runJavaScript.name, runShell.name];
const MEMORY_TOOLS: Tool[] = [memorySave, memoryUpdate, memoryForget, memorySearch, searchChatsTool, readChatTool];

const TOOLS: Tool[] = [
  askUser,
  spawnAgent,
  messageAgent,
  listFiles,
  readFile,
  searchFiles,
  writeFile,
  editFile,
  movePath,
  deletePath,
  presentFiles,
  checkPageTool,
  runPython,
  runJavaScript,
  runShell,
  transferFile,
  jobOutput,
  jobKill,
  webSearch,
  webFetch,
  getLocation,
  compressTool,
  decompressTool,
  searchContextTool,
  retrieveOutputTool,
  contextStatusTool,
  ...MEMORY_TOOLS,
  ...PLAN_TOOLS,
  ...STUDY_TOOLS,
  ...SKILL_TOOLS,
  ...PHONE_TOOLS,
  ...COMPUTER_TOOLS,
  ...BROWSER_TOOLS,
  ...PLUGIN_TOOLS,
  ...WORKFLOW_TOOLS,
  ...SCHEDULE_TOOLS,
  ...BOARD_TOOLS,
  ...AGENT_TOOLS,
  ...SWARM_TOOLS,
];

/** Android's own shell, or the desktop app's (through its host). */
export const shellAvailable = () => (Platform.OS === 'android' || isDesktop()) && !!ClankerShell;

export const webEnabled = () => useSettings.getState().web;

/** Whether this device can offer a settings entry's tools at all, whether or not they are turned on. */
export const entryAvailable = (entry: ToolEntry) =>
  entry.names.includes('run_shell')
    ? shellAvailable()
    : entry.names.includes('phone_screen')
      ? phoneSupported()
      : entry.names.includes('computer_observe')
        ? computerHostAvailable()
        : entry.names.includes('browser_navigate')
        ? hasNativeBrowser()
        : entry.names.includes(checkPageTool.name)
        ? pageCheckSupported()
        : entry.names.includes(getLocation.name)
        ? locationAvailable()
        : entry.names.some((n) => STUDY_TOOLS.some((t) => t.name === n))
          ? studyAvailable()
          : true;

/** `conversationId` is the chat the tool is for; null is the chat about to be started. */
function enabled(tool: Tool, conversationId?: string | null) {
  if (useSettings.getState().disabledTools.includes(tool.name)) return false;
  // The always-on agent's own tools, and those its background runs go without.
  if (!agentToolOffered(tool.name, conversationId)) return false;
  if (tool === runShell) return shellAvailable() || hasDevices();
  if (tool === transferFile) return hasDevices();
  if (tool === checkPageTool) return pageCheckSupported();
  if (tool === getLocation) return locationAvailable();
  if (PHONE_TOOLS.includes(tool)) return phoneAvailable();
  // Computer use: the desktop app's host, and on (not switched off in Settings → Computer).
  if (COMPUTER_TOOLS.includes(tool)) return computerHostAvailable() && useSettings.getState().computer.mode !== 'off';
  // The side panel's browser: the desktop app's own window, and with web access on.
  if (BROWSER_TOOLS.includes(tool)) return hasNativeBrowser() && webEnabled();
  // Study mode comes with the Study plugin.
  if (STUDY_TOOLS.includes(tool)) return studyAvailable();
  // Connected, granted and turned on under Plugins.
  if (PLUGIN_TOOLS.includes(tool) || isMcpTool(tool.name)) return pluginToolOn(tool.name);
  if (tool === webSearch || tool === webFetch) return webEnabled();
  if (tool === memorySearch) return conversationId !== undefined && memoryReads(conversationId);
  if (MEMORY_TOOLS.includes(tool)) return conversationId !== undefined && memoryOn(conversationId);
  // Loading needs skills to load, unless the model may make them; making them needs the setting.
  if (tool === skillView) return skillsLearn() || usableSkills(conversationId).length > 0;
  if (tool === skillManage) return skillsLearn();
  return true;
}

/** The built-in tools and those of connected MCP servers, which change as servers are added. */
const allTools = (): Tool[] => [...TOOLS, ...mcpTools()];

/**
 * Whether the model is offered the named tool. The memory tools also depend on the chat, so they
 * count as on only when given its id.
 */
export const toolOn = (name: string, conversationId?: string | null) =>
  allTools().some((t) => t.name === name && enabled(t, conversationId));

// Without the job tools a background job's result could never be collected, so the run tools
// lose their background option.
const jobsOn = () => toolOn('job_output');

function withoutBackground(parameters: Tool['parameters']) {
  const { background: _, ...properties } = parameters.properties as Record<string, unknown>;
  if (properties.timeout_seconds === SHELL_PARAMS.timeout_seconds) properties.timeout_seconds = SHELL_TIMEOUT_ALONE;
  return { ...parameters, properties };
}

/**
 * Whether a tool is offered on demand, through tool_search, rather than in the tool list: those of
 * connected MCP servers, which can bring dozens of long definitions each (see ./deferred).
 */
export const isDeferredTool = (name: string) => isMcpTool(name);

/** The deferred tools offered in a chat, with the app each comes from. */
function deferredTools(conversationId?: string | null): DeferredTool[] {
  return mcpTools()
    .filter((t) => enabled(t, conversationId))
    .map(({ name, description, parameters }) => ({ name, description, parameters, group: mcpToolApp(name) ?? 'Other apps' }));
}

/**
 * Tools offered to the model on this device, in the given chat (null: the chat about to be started).
 * `agentDepth`: for a subagent (1 for one the chat's model started), which gets fewer (see ./agents).
 */
export function availableTools(conversationId: string | null, opts?: { agentDepth?: number; asks?: boolean }): ToolSpec[] {
  const depth = opts?.agentDepth ?? 0;
  const agent = depth > 0;
  // Subagents can't collect background jobs, so their run tools have no background option.
  const jobs = jobsOn() && !agent && agentRole(conversationId) !== 'run';
  const direct = TOOLS.filter((t) => enabled(t, conversationId) && !(agent && isSubagentExcluded(t.name) && !(opts?.asks && t.name === askUser.name)) && !SWARM_TOOL_NAMES.includes(t.name)).flatMap(({ name, description, parameters }): ToolSpec[] => {
    if (name === SPAWN_AGENT) {
      const spec = spawnAgentSpec(depth);
      return spec ? [spec] : [];
    }
    if (name === MESSAGE_AGENT) {
      const spec = messageAgentSpec(depth);
      return spec ? [spec] : [];
    }
    return [{ name, description, parameters: jobs || !BACKGROUND_TOOLS.includes(name) ? parameters : withoutBackground(parameters) }];
  });
  const deferred = deferredTools(conversationId);
  return deferred.length ? [...direct, ...deferralSpecs(deferred)] : direct;
}

type CallContext = Omit<ToolContext, 'callId' | 'workspace' | 'observer'> & { computerTask?: boolean };

/** tool_search, tool_describe and tool_call, which reach the deferred tools. */
async function runDeferral(call: ToolCall, ctx: CallContext): Promise<ToolOutcome> {
  const tools = deferredTools(ctx.conversationId);
  if (!tools.length) return { output: `Unknown tool "${call.name}".`, isError: true };
  if ('_raw' in call.input) {
    return { output: `The arguments were not valid JSON: ${String(call.input._raw).slice(0, 500)}`, isError: true };
  }
  if (call.name === TOOL_SEARCH) {
    const queries = queriesOf(call.input);
    if (!queries.length) return { output: 'Pass queries: one or more keyword searches.', isError: true };
    return { output: clip(searchTools(tools, queries, Number(call.input.limit) || undefined)) };
  }
  if (call.name === TOOL_DESCRIBE) {
    const outcome = describeTools(tools, namesOf(call.input));
    return { ...outcome, output: clip(outcome.output) };
  }
  const target = callTarget(call.input);
  if ('error' in target) return { output: target.error, isError: true };
  if (!tools.some((t) => t.name === target.name)) {
    const direct = toolOn(target.name, ctx.conversationId) && !isDeferredTool(target.name);
    return {
      output: direct
        ? `${target.name} is in your tool list: call it directly rather than through ${TOOL_CALL}.`
        : `No tool "${target.name}" in the ${TOOL_SEARCH} catalog. Find the right name with ${TOOL_SEARCH}.`,
      isError: true,
    };
  }
  // Run as the tool itself, so plan mode and everything else treat it the same as a direct call.
  return executeTool({ ...call, name: target.name, input: target.input }, ctx);
}

export async function executeTool(call: ToolCall, ctx: CallContext): Promise<ToolOutcome> {
  const refusal = computerToolRefusal(call.name, ctx.conversationId, !!ctx.computerTask, useComputerSession.getState());
  if (refusal) return { output: refusal, isError: true };
  if (DEFERRAL_TOOLS.includes(call.name)) return runDeferral(call, ctx);
  const tool = allTools().find((t) => t.name === call.name);
  if (!tool || !enabled(tool, ctx.conversationId)) {
    return { output: `Unknown tool "${call.name}".`, isError: true };
  }
  if (ctx.side && !SIDE_TOOLS.includes(call.name)) return { output: SIDE_REFUSAL, isError: true };
  if (ctx.agent && isSubagentExcluded(call.name) && !(ctx.agent.asks && call.name === askUser.name)) return { output: SUBAGENT_REFUSAL, isError: true };
  if (SWARM_TOOL_NAMES.includes(call.name) && !ctx.swarm) return { output: 'Not run: swarm_board is only for /megaswarm workers.', isError: true };
  if (call.name === SPAWN_AGENT && !spawnAgentSpec(ctx.agent?.depth ?? 0)) {
    return { output: 'Not run: subagents can’t be nested this deep (see the maximum depth in Settings). Do the work yourself.', isError: true };
  }
  if (call.name === MESSAGE_AGENT && !messageAgentSpec(ctx.agent?.depth ?? 0)) {
    return { output: 'Not run: there are no subagents working in the background to message here.', isError: true };
  }
  // Permission modes (see lib/permissions): plan mode refuses anything that changes something,
  // and Accept edits waits for the user on a shell command that looks hard to undo.
  const elsewhere = targetsDevice(call);
  const gated = ctx.approved
    ? undefined
    : await gateToolCall(call, { ...ctx, elsewhere, title: () => describeCall(call.name, call.input) }).catch((e) => ({
        output: e instanceof Error ? e.message : String(e),
        isError: true as const,
      }));
  if (gated) return gated;
  if ('_raw' in call.input) {
    return { output: `The arguments were not valid JSON: ${String(call.input._raw).slice(0, 500)}`, isError: true };
  }
  // A device path or device: the call goes to that device's host instead of the workspace.
  const observer = observerFor(ctx.conversationId, ctx.agent?.id);
  // Stop doesn't wait for the call to notice: the reply (or subagent) moves on at once, and the
  // tool's own abort handler kills its command, script worker or request meanwhile.
  if (elsewhere) {
    try {
      return await untilAborted(runOnDevice(call, { ...ctx, callId: call.id, workspace: workspaceFor(ctx.conversationId), observer }), ctx.signal);
    } catch (e) {
      return { output: e instanceof Error ? e.message : String(e), isError: true };
    }
  }
  try {
    const jobs = jobsOn() && !ctx.agent && !ctx.swarm && !ctx.approved && agentRole(ctx.conversationId) !== 'run';
    const input = jobs ? call.input : { ...call.input, background: undefined };
    const workspace = workspaceFor(ctx.conversationId);
    const read = call.name === 'read_file' && !ctx.side && typeof input.path === 'string' && !grantedAt(ctx.conversationId, input.path)
      ? input.path : undefined;
    const before = read && signature(workspace, read);
    const outcome = await untilAborted(tool.run(input, { ...ctx, conversationId: chatFor(call.name, ctx.conversationId), jobs, callId: call.id, workspace, observer }), ctx.signal);
    if (!outcome.isError && !ctx.side && call.name !== presentFiles.name) {
      // Don't grant edit permission for a newer version than the one returned by an async read.
      if (read && before === signature(workspace, read)) markObserved(observer, [read]);
      observeWrites(observer, call.name, outcome.files);
      // Scripts record what they wrote as in sync; anything else that changed files must be resent.
      if (outcome.files?.length && call.name !== runPython.name && call.name !== 'run_javascript') {
        forgetSynced(workspaceFor(ctx.conversationId), outcome.files);
      }
    }
    return outcome;
  } catch (e) {
    return { output: e instanceof Error ? e.message : String(e), isError: true };
  } finally {
    // Any tool may have written files (scripts and the shell included), so what's known of them goes.
    workspaceFilesChanged();
  }
}

export { callTool, describeCall, lineChanges, phoneAvailable, phoneSupported };
