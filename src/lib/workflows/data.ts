import type { Result, StepContext } from './types';

/**
 * The data a workflow step gets: its inputs, what the steps before it produced, and the loop it is
 * in. An agent step never sees this object — graph.ts fills its `{{...}}` references before running
 * it. A script step gets it whole, as the `workflow` name in Python and JavaScript, `$workflow` in
 * PowerShell and `$WORKFLOW_JSON` in a POSIX shell, each encoded so the data can't break out of the
 * code it is put in front of.
 */
export type WorkflowData = {
  inputs: Record<string, string>;
  steps: Record<string, Result>;
  loop?: { item: unknown; index: number };
};

/** The step's data as a plain object (the runner's `steps` record is prototype-less). */
export function workflowData(context: StepContext): WorkflowData {
  const data: WorkflowData = { inputs: { ...context.inputs }, steps: {} };
  for (const [id, result] of Object.entries(context.steps ?? {})) {
    if (!result || typeof result !== 'object') continue;
    const kept: Result = { output: typeof result.output === 'string' ? result.output : '' };
    if (result.json !== undefined) kept.json = result.json;
    if (result.exitCode !== undefined) kept.exitCode = result.exitCode;
    data.steps[id] = kept;
  }
  if (context.loop) data.loop = { item: context.loop.item, index: context.loop.index };
  return data;
}

/** The data as JSON text, with the line separators that mean something in source code escaped. */
export function dataJson(data: WorkflowData): string {
  return JSON.stringify(data)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Python: the JSON arrives as base64, so no quote, newline or `#` in the data can end the statement
 * early. Pyodide has no subprocess, but base64 and json are always there.
 */
export function pythonData(data: WorkflowData): string {
  return `import base64 as _wf_b64, json as _wf_json\nworkflow = _wf_json.loads(_wf_b64.b64decode("${base64Utf8(dataJson(data))}").decode("utf-8"))`;
}

/**
 * JavaScript: the JSON goes in as a string and is parsed at run time, so any key a step produced
 * stays an own property (`__proto__` in an object literal would set the prototype instead). It goes
 * on globalThis rather than being declared, so a script naming its own `workflow` shadows it rather
 * than failing to parse.
 */
export function javascriptData(data: WorkflowData): string {
  return `globalThis.workflow = JSON.parse(${JSON.stringify(dataJson(data))});`;
}

/**
 * PowerShell: base64 in and decoded at run time, because PowerShell 5.1 takes smart quotes as quote
 * marks as well — a “ or ’ anywhere in a step's text could otherwise open a string the script never
 * wrote. Base64 keeps the line to characters that mean nothing but themselves.
 */
export function powershellData(data: WorkflowData): string {
  return `$workflow = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("${base64Utf8(dataJson(data))}")) | ConvertFrom-Json`;
}

/** POSIX shell: $WORKFLOW_JSON holds the JSON text as it came; the script parses it itself (jq, python, node). */
export function posixData(data: WorkflowData): string {
  return `WORKFLOW_JSON='${shQuote(dataJson(data))}'\nexport WORKFLOW_JSON`;
}

/** Inside PowerShell's `'...'`, the only escape is to double the quote. */
export function psQuote(text: string): string {
  return text.replace(/'/g, "''");
}

/** Inside POSIX sh's `'...'` nothing is escaped at all, so a quote has to step outside the quotes. */
export function shQuote(text: string): string {
  return text.replace(/'/g, `'\\''`);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** UTF-8 text as base64, without leaning on Buffer, btoa or TextEncoder (Hermes has no TextEncoder). */
export function base64Utf8(text: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i++;
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

/** Only an object or an array counts as a step's JSON: that is what `{{steps.id.json.field}}` reads. */
function structure(text: string): unknown {
  const t = text.trim();
  if (t[0] !== '{' && t[0] !== '[') return undefined;
  try {
    const value = JSON.parse(t);
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the JSON documents in a piece of text are, in order: every balanced `{...}` / `[...]` that
 * parses. Brackets inside strings don't count, so a `"{"}` in a value doesn't open anything.
 */
function jsonDocs(text: string): unknown[] {
  const found: unknown[] = [];
  let budget = text.length * 3;
  for (let start = 0; start < text.length && budget > 0; start++) {
    const open = text[start];
    if (open !== '{' && open !== '[') continue;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let at = start; at < text.length && --budget >= 0; at++) {
      const c = text[at];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth) continue;
        const value = structure(text.slice(start, at + 1));
        if (value !== undefined) {
          found.push(value);
          start = at;
        }
        break;
      }
    }
  }
  return found;
}

/**
 * The lines the app's own run tools put around a script's output: what a shell exited with, stderr,
 * what a script returned, which files it wrote. A step's JSON is looked for before these first, so a
 * document printed to stdout wins over one a failing command happened to write to stderr.
 */
const TOOL_SUFFIX =
  /^\s*(?:=>|\[(?:stderr|error|exit code:|timed out|output past|files written|files deleted|Hidden files|Snapshot skipped))/i;

/** The output as the script wrote it, with the tool's own report cut off the end. */
function scriptOutput(output: string): string {
  const lines: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (TOOL_SUFFIX.test(line)) break;
    lines.push(line);
  }
  return lines.join('\n');
}

/** How much of the end of a long output is searched for JSON. */
const TAIL = 60_000;

/**
 * What a step's output means as JSON, for `{{steps.id.json.field}}` and the script's
 * `workflow.steps.<id>.json`: the last ```json``` block, else the whole output when it is one
 * document, else the last document the step itself wrote (past the tool's `[exit code: N]`,
 * `[stderr]`, `=> …` and `[files written: …]` report), else the last document anywhere in it.
 * Undefined when there is no object or array to find.
 */
export function extractJson(output: string): unknown {
  if (!output) return undefined;
  const blocks = [...output.matchAll(/```[ \t]*(?:json|jsonc)?[ \t]*\r?\n([\s\S]*?)```/gi)].map((m) => m[1]);
  for (let i = blocks.length - 1; i >= 0; i--) {
    const value = structure(blocks[i]);
    if (value !== undefined) return value;
  }
  const tail = output.slice(-TAIL);
  const whole = structure(tail);
  if (whole !== undefined) return whole;
  const own = scriptOutput(tail);
  const fromScript = jsonDocs(own);
  if (fromScript.length) return fromScript[fromScript.length - 1];
  const anywhere = jsonDocs(tail);
  return anywhere.length ? anywhere[anywhere.length - 1] : undefined;
}

// ---- What the run tools said -------------------------------------------------------------------

/** A run tool's output, with the app's own report told apart from what the step itself printed. */
export type ToolReport = {
  /** What the command or script printed, with the tool's notes taken off. This is the step's output. */
  stdout: string;
  /** What it wrote to stderr, when the tool reported any. */
  stderr: string;
  /** What a JavaScript script finished with, apart from what it printed. */
  value?: string;
  /** The command's exit code — a shell's only, and only from the footer the tool wrote. */
  exitCode?: number;
  /** The command was killed for taking too long. */
  timedOut: boolean;
  /** What the Python or JavaScript runtime said went wrong, if anything. */
  error?: string;
  /** The tool's other notes, such as the files a script wrote. */
  notes: string[];
};

const FOOT_CODE = /^\[exit code: (-?\d+)\]$/;
const FOOT_TIMEOUT = /^\[timed out; the process was killed\]$/;
const CLOSE_NOTE = /^\[(?:stderr\]|output past 256 KB was dropped\]|still running: a program this command started|files written: |files deleted: )/;
const OPEN_NOTE = /^\[(?:error\]|Hidden files |Snapshot skipped )/;

/** Sorts one of the tool's own blocks into the report. */
function note(block: string, report: ToolReport): void {
  if (block.startsWith('[stderr]')) report.stderr = [report.stderr, block.slice('[stderr]'.length).trim()].filter(Boolean).join('\n');
  else if (block.startsWith('[error]')) report.error = [report.error, block.slice('[error]'.length).trim()].filter(Boolean).join('\n');
  else report.notes.push(block);
}

/**
 * Reads a run tool's output back into what the step did and what the tool said about it. A shell
 * closes with `[exit code: N]` or `[timed out; …]` and, before that, `[stderr]`; a script opens with
 * `[error]` and closes with `[stderr]` and the files it wrote. Only those blocks, in those places,
 * belong to the tool: a step that prints `[exit code: 0]` itself keeps it in its own output, and it
 * can neither set the step's exit code nor turn a tool's refusal into a success.
 */
export function readToolReport(output: string, kind: 'shell' | 'script'): ToolReport {
  const report: ToolReport = { stdout: '', stderr: '', timedOut: false, notes: [] };
  const blocks = output.split(/\r?\n\r?\n/);
  // The shell's footer is the very last thing the tool wrote, and only a shell writes one.
  if (kind === 'shell' && blocks.length) {
    const last = blocks[blocks.length - 1].trim();
    const code = FOOT_CODE.exec(last);
    if (code) {
      report.exitCode = Number(code[1]);
      blocks.pop();
    } else if (FOOT_TIMEOUT.test(last)) {
      report.timedOut = true;
      blocks.pop();
    }
  }
  while (blocks.length && CLOSE_NOTE.test(blocks[blocks.length - 1].trim())) note(blocks.pop()!.trim(), report);
  while (blocks.length && OPEN_NOTE.test(blocks[0].trim())) note(blocks.shift()!.trim(), report);
  const printed: string[] = [];
  for (const block of blocks) {
    const text = block.trim();
    if (kind === 'script' && text.startsWith('=> ')) {
      report.value = text.slice(3).trim();
      continue;
    }
    if (CLOSE_NOTE.test(text) || OPEN_NOTE.test(text)) {
      note(text, report);
      continue;
    }
    printed.push(block);
  }
  report.stdout = printed.join('\n\n').replace(/\s+$/, '');
  return report;
}
