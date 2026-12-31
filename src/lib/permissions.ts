import { whereCallRuns } from '@/lib/devices/runs';
import { engineSync } from '@/platform/link';
import { useChats, type PermissionMode } from '@/store/chats';
import { agentRole, deferCall, threadAsk } from './agent/bridge';
import { askText } from './agent/policy';
import { changesThings } from './commands';
import { notifyQuestion } from './notifications';
import { uid } from './storage';

export type { PermissionMode };

/**
 * Permission modes: what the chat's model may do without asking. One per chat, cycled in the
 * composer with Shift+Tab (see MODES); /plan switches to plan mode too (see lib/commands).
 * - accept: file edits and scripts run, but a shell command that looks destructive asks first (the default);
 * - auto: every tool runs without asking;
 * - plan: nothing that changes anything runs; the model researches and proposes a plan to approve.
 */
export const MODES: PermissionMode[] = ['accept', 'auto', 'plan'];
export const DEFAULT_MODE: PermissionMode = 'accept';

export const MODE_LABEL: Record<PermissionMode, string> = { accept: 'Accept edits', auto: 'Auto', plan: 'Plan' };

/** The mode after `mode` in the composer's Shift+Tab cycle. */
export function nextMode(mode: PermissionMode): PermissionMode {
  return MODES[(MODES.indexOf(mode) + 1) % MODES.length];
}

/** The chat's permission mode: what it set, or the default. */
export function chatMode(conversationId: string): PermissionMode {
  return useChats.getState().conversations[conversationId]?.mode ?? DEFAULT_MODE;
}

export const PLAN_REFUSAL =
  'Not run: plan mode is on, so you may only look into the task (read, search, browse, ask the user), not change anything. Put this step in your plan and submit it with exit_plan_mode; it can be carried out once the user approves.';

const DENIED =
  'Not run: the user didn’t approve this command. Try a safer way, or ask them how they want it handled.';

const UNATTENDED =
  'Not run: this command looks hard to undo, and there is no way to ask the user for permission from a swarm worker or a workflow step. Use a safer command, or report that it needs the chat to be in Auto mode.';

// ---- risky commands ------------------------------------------------------------------------------

/** First words of a command that delete, kill or change the machine itself. */
const RISKY_FIRST = new Set([
  'sudo', 'doas', 'rm', 'rmdir', 'del', 'erase', 'rd', 'ri', 'rimraf',
  'kill', 'pkill', 'killall', 'taskkill', 'stop-process',
  'reg', 'sc', 'schtasks', 'net', 'vssadmin', 'wevtutil',
  'format', 'format-volume', 'diskpart', 'dd', 'mkfs', 'clear-disk',
  'shutdown', 'reboot', 'restart-computer', 'stop-computer',
  'chmod', 'chown', 'set-mpreference', 'set-executionpolicy', 'set-mcuacpolicy', 'set-service', 'new-service',
]);

/**
 * What a permission ask carries: why it stopped, and the word "always allow this chat" grants.
 * `id` is what to answer it by where the call's own id won't do (a subagent's, which another
 * agent's call may share). `what` is what is asked about when that isn't a command in the call
 * (a click in the browser, say). `once`: it's asked every time, with no "always" to answer.
 */
export type ApprovalAsk = { reason: string; key: string; id?: string; what?: string; once?: true };

/** The risky word in a command line, or null when it looks safe. Checked per statement, quoted parts included. */
export function riskyCommand(text: string): string | null {
  const statements = text.split(/&&|\|\||[;\n|]/);
  const parts: string[] = [];
  for (const s of statements) {
    parts.push(s);
    // A shell run with an inline command: `powershell -Command "Remove-Item x"` hides its verb.
    for (const q of s.match(/(["'])([\s\S]*?)\1/g) ?? []) parts.push(q.slice(1, -1));
  }
  for (const part of parts) {
    let line = part.trim().replace(/^['"]+|['"]+$/g, '').trim();
    // `sudo` and environment assignments come before the program; `npx` runs the one after it.
    while (/^(sudo|doas|\w+=\S+)\s/.test(line)) line = line.replace(/^(sudo|doas|\w+=\S+)\s+/, '');
    while (/^(npx|command)\s+\S/.test(line)) line = line.replace(/^(npx|command)\s+/, '');
    const first = (line.split(/\s+/)[0] ?? '').toLowerCase().replace(/\.exe$|\.ps1$|\.bat$|\.cmd$/, '');
    const bare = first.split(/[\\/]/).pop() ?? first;
    if (bare && RISKY_FIRST.has(bare)) return bare;
    if (/^remove-[a-z][\w-]*$/.test(bare)) return bare;
  }
  return null;
}

/**
 * What the mode says about one tool call: run it, refuse it (plan mode), or ask the user first.
 * Pure, so the tests can run every case; the asking itself is gateToolCall below.
 */
export function decideToolPermission(
  name: string,
  input: Record<string, unknown>,
  mode: PermissionMode,
  grants: string[]
): 'allow' | { block: string } | { ask: ApprovalAsk } {
  if (mode === 'plan' && changesThings(name)) return { block: PLAN_REFUSAL };
  if (mode === 'accept' && name === 'run_shell' && typeof input.command === 'string') {
    const key = riskyCommand(input.command);
    if (key && !grants.includes(key)) return { ask: { reason: `This command looks hard to undo (${key}).`, key } };
  }
  return 'allow';
}

// ---- asking --------------------------------------------------------------------------------------

type Choice = 'once' | 'always' | 'deny';

// Calls waiting for the user, by ask id (the call's, unless the ask has its own). The reply is paused on them; nothing survives a restart,
// where the store marks the call interrupted like any other that was running.
const waiting = new Map<string, { conversationId: string; decide: (c: Choice) => void }>();
// Choices for calls that show already but haven't started: earlier calls of their step still run.
const early = new Map<string, Choice>();

function decide(callId: string, choice: Choice) {
  const call = waiting.get(callId);
  if (call) call.decide(choice);
  else early.set(callId, choice);
}

/** Runs the call once, or always (the chat stops being asked about that command). */
export const approveToolCall = engineSync(
  'approveToolCall',
  whereCallRuns('approveToolCall', (callId: string, choice: 'once' | 'always') => decide(callId, choice))
);

export const denyToolCall = engineSync('denyToolCall', whereCallRuns('denyToolCall', (callId: string) => decide(callId, 'deny')));

const markApproval = (conversationId: string, messageId: string | undefined, callId: string, approval: ApprovalAsk | undefined) => {
  if (messageId) useChats.getState().patchTool(conversationId, messageId, callId, { approval });
};

/** Counts the time a call waited for the user, apart from the time it then took to run. */
const addWait = (conversationId: string, messageId: string | undefined, callId: string, ms: number) => {
  if (!messageId) return;
  const chats = useChats.getState();
  const reply = chats.conversations[conversationId]?.messages?.find((m) => m.id === messageId);
  const part = reply?.content.find((p) => p.type === 'tool' && p.id === callId);
  if (part?.type === 'tool') chats.patchTool(conversationId, messageId, callId, { waitedMs: (part.waitedMs ?? 0) + ms });
};

/**
 * The permission gate every tool call passes through (see executeTool): plan mode refuses anything
 * that changes something, Accept edits waits for the user on a risky shell command, and everything
 * else runs. Returns the refusal outcome, or undefined to let the call go on.
 *
 * The always-on agent's chats go by rules of their own (see lib/agent): its check-ins act without
 * asking, in other background runs what needs the user is saved for them, and in its chat they're asked.
 */
export async function gateToolCall(
  call: { id: string; name: string; input: Record<string, unknown> },
  ctx: {
    conversationId: string;
    messageId?: string;
    signal: AbortSignal;
    /** Shows the ask where the caller keeps its calls, when they aren't the reply's own (a subagent). */
    onApproval?: (approval: ApprovalAsk | undefined) => void;
    /** Nothing can show an ask for this caller: it's refused rather than left waiting unseen. */
    unattended?: boolean;
    /** The call works on a device rather than in the chat's folder. */
    elsewhere?: boolean;
    /** The call in a few words, for an ask. */
    title?: () => string;
  }
): Promise<{ output: string; isError?: true } | undefined> {
  const chat = useChats.getState().conversations[ctx.conversationId];
  const mode = chat?.mode ?? DEFAULT_MODE;
  let asked = decideToolPermission(call.name, call.input, mode, chat?.grants ?? []);
  // A workflow's steps (unattended) go by what the user trusted. Arguments that didn't parse get the tool's own error.
  const role = ctx.unattended || '_raw' in call.input ? undefined : agentRole(ctx.conversationId);
  const title = ctx.title?.() ?? call.name;
  if (role === 'run') return deferCall(call, { conversationId: ctx.conversationId, messageId: ctx.messageId, elsewhere: !!ctx.elsewhere, title });
  if (role && asked === 'allow') {
    const ask = threadAsk(call, !!ctx.elsewhere);
    // What every run goes by is confirmed each time, also in Auto.
    const once = call.name === 'agent_instructions';
    if (ask && (once || (mode === 'accept' && !chat?.grants?.includes(ask.key)))) {
      asked = { ask: { ...ask, what: askText(title, call.input), ...(once ? { once: true } : {}) } };
    }
  }
  if (asked === 'allow') return undefined;
  if ('block' in asked) return { output: asked.block, isError: true };
  if (ctx.unattended) return { output: UNATTENDED, isError: true };
  const allowed = await askApproval({ ...ctx, callId: call.id }, asked.ask, call.input);
  return allowed ? undefined : { output: DENIED, isError: true };
}

/**
 * Waits for the user's answer to an ask, shown under the reply (see ApprovalCard). True when they
 * allowed it; "always" is remembered as the chat's grant of the ask's key.
 */
export async function askApproval(
  ctx: {
    conversationId: string;
    messageId?: string;
    callId: string;
    signal: AbortSignal;
    onApproval?: (approval: ApprovalAsk | undefined) => void;
    unattended?: boolean;
  },
  ask: ApprovalAsk,
  input: Record<string, unknown> = {}
): Promise<boolean> {
  if (ctx.unattended) return false;
  const id = ctx.onApproval ? `${ctx.messageId}/${ctx.callId}/${uid()}` : ctx.callId;
  const mark = (approval: ApprovalAsk | undefined) =>
    ctx.onApproval ? ctx.onApproval(approval) : markApproval(ctx.conversationId, ctx.messageId, ctx.callId, approval);

  const command = ask.what ?? (typeof input.command === 'string' ? input.command : '');
  mark(ctx.onApproval ? { ...ask, id } : ask);
  void notifyQuestion(ctx.conversationId, `${ask.what ? 'Allow this?' : 'Run this command?'} ${command.split('\n')[0].slice(0, 120)}`);
  const askedAt = Date.now();
  let choice: Choice;
  try {
    choice =
      early.get(id) ??
      (await new Promise<Choice>((resolve, reject) => {
        const onAbort = () => {
          waiting.delete(id);
          reject(new Error('Stopped before the user approved the command.'));
        };
        ctx.signal.addEventListener('abort', onAbort, { once: true });
        waiting.set(id, {
          conversationId: ctx.conversationId,
          decide: (c) => {
            ctx.signal.removeEventListener('abort', onAbort);
            waiting.delete(id);
            resolve(c);
          },
        });
      }));
  } catch (e) {
    mark(undefined);
    throw e;
  } finally {
    early.delete(id);
  }
  mark(undefined);
  if (!ctx.onApproval) addWait(ctx.conversationId, ctx.messageId, ctx.callId, Date.now() - askedAt);
  if (choice === 'always') useChats.getState().grantTool(ctx.conversationId, ask.key);
  return choice !== 'deny';
}
