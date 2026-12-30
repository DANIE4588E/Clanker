import Feather from '@expo/vector-icons/Feather';
import { Image } from 'expo-image';
import { memo, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { attachmentUri } from '@/lib/attachments';
import { stopJob } from '@/lib/chat';
import { openWorkspaceFile, shareWorkspaceFile } from '@/lib/openFile';
import type { ToolPart } from '@/lib/providers';
import { HANDOFF, handoffSummary, handoffText, type Phase } from '@/lib/orchestrationView';
import { fonts, useTheme } from '@/lib/theme';
import { callTool, describeCall, lineChanges } from '@/lib/tools';
import { approveToolCall, denyToolCall } from '@/lib/permissions';
import { questionsOf } from '@/lib/tools/ask';
import { todosOf } from '@/lib/tools/plan';
import { todoText } from '@/lib/planning';
import type { Workspace } from '@/lib/workspace';
import { reachFile, useReplyHost } from '@/lib/useReplyHost';
import { useWorkspace } from '@/lib/useWorkspace';
import { CodeBlock } from './CodeBlock';
import { LineIcon, type LineIconName } from './LineIcon';
import { SubagentCall } from './Subagents';
import { NestedScroll } from './NestedScroll';
import { pluginOfTool, pluginTools } from '@/lib/plugins/catalog';
import { areasSelect, SelectionArea, useSelectable, useTextSelection } from './SelectionArea';

const ICONS: Record<string, keyof typeof Feather.glyphMap> = {
  ask_user: 'help-circle',
  read_file: 'file-text',
  write_file: 'file-plus',
  edit_file: 'edit-3',
  delete_path: 'trash-2',
  move_path: 'copy',
  list_files: 'folder',
  search_files: 'search',
  run_python: 'code',
  run_javascript: 'code',
  run_shell: 'terminal',
  job_output: 'clock',
  job_kill: 'x-octagon',
  web_search: 'globe',
  web_fetch: 'link',
  get_location: 'map-pin',
  compress: 'minimize-2',
  decompress: 'maximize-2',
  search_context: 'search',
  retrieve_output: 'rotate-ccw',
  context_status: 'bar-chart-2',
  exit_plan_mode: 'map',
  todo_write: 'check-square',
  goal_start: 'target',
  goal_edit: 'target',
  goal_delete: 'target',
  goal_done: 'flag',
  enter_study_mode: 'book-open',
  exit_study_mode: 'book-open',
  tool_search: 'search',
  tool_describe: 'book-open',
  spawn_agent: 'git-branch',
  message_agent: 'message-circle',
  orchestrator_handoff: 'repeat',
};

/** A call's icon; a tool_call call takes that of the tool it runs. */
export const toolIcon = (name: string, input: Record<string, unknown> = {}): LineIconName => {
  const tool = callTool(name, input);
  return ICONS[tool] ?? toolOf(tool)?.icon ?? (pluginOfTool(tool) ? 'plug' : 'tool');
};

const toolOf = (name: string) => {
  const plugin = pluginOfTool(name);
  return plugin ? pluginTools(plugin).find((t) => t.name === name) : undefined;
};

const JOB_LABELS = {
  running: 'in background',
  done: 'background · done',
  error: 'background · failed',
  killed: 'stopped',
  lost: 'lost on restart',
};

const LANGUAGES: Record<string, string> = {
  py: 'python',
  js: 'javascript',
  mjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  jsx: 'javascript',
  html: 'xml',
  htm: 'xml',
  xml: 'xml',
  svg: 'xml',
  css: 'css',
  json: 'json',
  md: 'markdown',
  sh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
};

function seconds(ms: number) {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

const basename = (path: string) => path.split('/').pop() ?? path;

/** The part of the call worth showing in full: the script, the command, or the written content. */
function CallInput({ part }: { part: ToolPart }) {
  const { colors } = useTheme();
  const selectable = useSelectable();
  const input = part.input;
  // While the model is still writing the call, the code shows its growing end.
  const live = part.status === 'writing';
  if (part.name === 'ask_user') {
    // An answered call's output repeats the questions with their answers.
    if (part.status === 'done') return null;
    const text = questionsOf(input)
      .map((q) => [q.question, ...q.options.map((o) => `  · ${o.label}`)].join('\n'))
      .join('\n\n');
    return (
      <Text selectable={selectable} style={[styles.summary, { color: colors.textSecondary }]}>
        {text}
      </Text>
    );
  }
  if (part.name === 'todo_write') {
    // The output only says how many are done; the list itself is what the call carried.
    const list = todoText(todosOf(input));
    return list ? (
      <Text selectable={selectable} style={[styles.mono, { color: colors.textSecondary }]}>
        {list}
      </Text>
    ) : null;
  }
  if ((part.name === 'run_python' || part.name === 'run_javascript') && typeof input.code === 'string') {
    return <CodeBlock code={input.code} language={part.name === 'run_python' ? 'python' : 'javascript'} live={live} />;
  }
  if (part.name === 'run_shell' && typeof input.command === 'string') {
    return <CodeBlock code={input.command} language="bash" live={live} />;
  }
  if (part.name === 'write_file' && typeof input.content === 'string' && input.encoding !== 'base64') {
    const ext = String(input.path ?? '').split('.').pop()?.toLowerCase() ?? '';
    const code = !live && input.content.length > 20_000 ? input.content.slice(0, 20_000) + '\n…' : input.content;
    return <CodeBlock code={code} language={LANGUAGES[ext]} live={live} />;
  }
  if (part.name === 'edit_file') {
    return (
      <CodeBlock
        code={`- ${String(input.old_string ?? '').replace(/\n/g, '\n- ')}\n+ ${String(input.new_string ?? '').replace(/\n/g, '\n+ ')}`}
        language="diff"
        live={live}
      />
    );
  }
  const json = JSON.stringify(input, null, 2);
  return json === '{}' ? null : (
    <Text selectable={selectable} style={[styles.mono, { color: colors.textSecondary }]}>
      {json}
    </Text>
  );
}

/** Chips for files a tool created or changed; tap to open, long-press to share. */
export function FileChips({ files }: { files: string[] }) {
  const { colors } = useTheme();
  const ws = useWorkspace();
  const host = useReplyHost();
  const run = (fn: (ws: Workspace, p: string) => Promise<void>, path: string) =>
    reachFile(ws, host, path).then((at) => fn(at.ws, at.path)).catch((e) => Alert.alert('Could not open file', e instanceof Error ? e.message : String(e)));
  return (
    <View style={styles.chips}>
      {files.map((path) => (
        <Pressable
          key={path}
          onPress={() => run(openWorkspaceFile, path)}
          onLongPress={() => run(shareWorkspaceFile, path)}
          accessibilityRole="button"
          accessibilityLabel={`Open ${basename(path)}`}
          style={({ pressed }) => [
            styles.chip,
            { backgroundColor: colors.surface, borderColor: colors.border },
            pressed && { backgroundColor: colors.surfaceHover },
          ]}
        >
          <Feather name="file" size={14} color={colors.textSecondary} />
          <Text numberOfLines={1} style={[styles.chipText, { color: colors.text }]}>
            {basename(path)}
          </Text>
          <Feather name="external-link" size={13} color={colors.textTertiary} />
        </Pressable>
      ))}
    </View>
  );
}

/**
 * The orchestrator's handoff: which role took the work over, on what model, why, and what it was
 * told. It stays in the reply once it's done, so the run can be read back afterwards; tapping it
 * opens what was handed over (the plan, or the executor's report).
 */
function HandoffCall({ part, phase }: { part: ToolPart; phase?: Phase }) {
  const { colors } = useTheme();
  const selectable = useTextSelection() && !areasSelect;
  const [open, setOpen] = useState(false);
  const running = part.status === 'writing' || part.status === 'running';
  const failed = part.status === 'error';
  const label = handoffText(phase, part);
  const summary = handoffSummary(part);
  const detail = [summary, part.output && part.output !== summary ? part.output : ''].filter(Boolean).join('\n\n');
  return (
    <View style={styles.container}>
      <Pressable
        onPress={() => detail && setOpen(!open)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`${label}${failed ? ', refused' : ''}, ${open ? 'hide' : 'show'} what was handed over`}
        accessibilityState={{ expanded: !!detail && open }}
        disabled={!detail}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
      >
        <Feather name="repeat" size={14} color={failed ? colors.danger : colors.textSecondary} />
        <Text numberOfLines={1} style={[styles.label, { color: failed ? colors.danger : colors.textSecondary }]}>
          {label}
        </Text>
        {running && <ActivityIndicator size="small" color={colors.textTertiary} style={styles.spinner} />}
        {!!detail && (
          <Feather
            name="chevron-down"
            size={14}
            color={colors.textTertiary}
            style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
          />
        )}
      </Pressable>
      {open && !!detail && (
        <SelectionArea style={[styles.details, { borderLeftColor: colors.border }]}>
          <Text selectable={selectable} style={[styles.summary, { color: colors.textSecondary }]}>
            {detail}
          </Text>
        </SelectionArea>
      )}
    </View>
  );
}

/**
 * A tool call in a reply. `conversationId` and `agentBase` (the reply's id) let a spawn_agent call
 * be opened in the Subagents view; it shows as a subagent row (see Subagents). `phase` says which
 * role of the reply's run made the call, for the one call that changes hands.
 */
function ToolCallInner(props: { part: ToolPart; conversationId?: string; agentBase?: string; phase?: Phase }) {
  if (props.part.name === 'spawn_agent') {
    const { part, conversationId, agentBase } = props;
    return <SubagentCall part={part} conversationId={conversationId} agentKey={agentBase ? `${agentBase}/${part.id}` : undefined} />;
  }
  if (props.part.name === HANDOFF) return <HandoffCall part={props.part} phase={props.phase} />;
  return <PlainToolCall part={props.part} />;
}

/**
 * The three ways to answer a held call, on the flat row at the top of the message box (see NeedsYou).
 * The card under the reply (see ApprovalCard) shows the whole command. Bare text answers, like every
 * other action in the app.
 */
export function ApprovalActions({ part }: { part: ToolPart }) {
  const { colors } = useTheme();
  const approval = part.approval;
  if (!approval) return null;
  // A subagent's ask has an id of its own; what is asked about may not be a command (a click in the browser, say).
  const id = approval.id ?? part.id;
  const other = !!approval.what;
  return (
    <View style={styles.approvalRow}>
      <Pressable onPress={() => approveToolCall(id, 'once')} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.approvalPlain, pressed && { opacity: 0.5 }]}>
        <Text style={[styles.approvalButtonText, { color: colors.accentText }]}>{other ? 'Allow once' : 'Run once'}</Text>
      </Pressable>
      <Pressable onPress={() => approveToolCall(id, 'always')} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.approvalPlain, pressed && { opacity: 0.5 }]}>
        <Text style={[styles.approvalButtonText, { color: colors.textSecondary }]}>Always allow “{approval.key}” in this chat</Text>
      </Pressable>
      <Pressable onPress={() => denyToolCall(id)} accessibilityRole="button" hitSlop={8} style={({ pressed }) => [styles.approvalPlain, pressed && { opacity: 0.5 }]}>
        <Text style={[styles.approvalButtonText, { color: colors.danger }]}>{other ? 'Don’t allow' : 'Don’t run'}</Text>
      </Pressable>
    </View>
  );
}

function PlainToolCall({ part }: { part: ToolPart }) {
  const { colors } = useTheme();
  // Inside the selection area: plain where the native scope does the selecting.
  const selectable = useTextSelection() && !areasSelect;
  const [open, setOpen] = useState(false);
  const job = part.background;
  const writing = part.status === 'writing';
  // A command waiting for permission: the reply asks under its work (see ApprovalCard).
  const approval = part.status === 'running' ? part.approval : undefined;
  // A background job's row tracks the job, not the call that started it.
  const running = writing || part.status === 'running' || job?.status === 'running';
  const failed = part.status === 'error' || job?.status === 'error';
  const output = job?.output ?? part.output;
  // Worked out again only when the input changes, not when the call's status or output does.
  const { label, changes } = useMemo(
    () => ({ label: describeCall(part.name, part.input), changes: lineChanges(part.name, part.input) }),
    [part.name, part.input]
  );

  return (
    <View style={styles.container}>
      <Pressable
        onPress={() => setOpen(!open)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${writing ? 'writing' : approval ? 'waiting for your approval' : running ? 'running' : failed ? 'failed' : 'done'}`}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
      >
        <LineIcon name={toolIcon(part.name, part.input)} size={14} color={failed ? colors.danger : colors.textSecondary} />
        <Text numberOfLines={1} style={[styles.label, { color: failed ? colors.danger : colors.textSecondary }]}>
          {label}
        </Text>
        {!!changes?.added && <Text style={[styles.meta, { color: colors.success }]}>+{changes.added}</Text>}
        {!!changes?.removed && <Text style={[styles.meta, { color: colors.danger }]}>−{changes.removed}</Text>}
        {job && <Text style={[styles.meta, { color: colors.textTertiary }]}>{JOB_LABELS[job.status]}</Text>}
        {running ? (
          <ActivityIndicator size="small" color={colors.textTertiary} style={styles.spinner} />
        ) : (
          !job &&
          part.durationMs != null && (
            <Text style={[styles.meta, { color: colors.textTertiary }]}>{seconds(part.durationMs)}</Text>
          )
        )}
        <Feather
          name="chevron-down"
          size={14}
          color={colors.textTertiary}
          style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }}
        />
      </Pressable>

      {open && (
        <SelectionArea style={[styles.details, { borderLeftColor: colors.border }]}>
          {part.name === 'compress' && Array.isArray(part.input.ranges) ? (
            (part.input.ranges as { from?: string; to?: string; summary?: string }[]).map((r, i) => (
              <Text key={i} selectable={selectable} style={[styles.summary, { color: colors.textSecondary }]}>
                <Text style={{ fontWeight: '600' }}>{r.to && r.to !== r.from ? `${r.from}–${r.to}` : r.from}: </Text>
                {r.summary}
              </Text>
            ))
          ) : (
            <CallInput part={part} />
          )}
          {output != null && (
            <NestedScroll style={[styles.output, { backgroundColor: colors.codeBg }]} contentContainerStyle={styles.outputContent}>
              <Text selectable={selectable} style={[styles.mono, { color: failed ? colors.danger : colors.text }]}>
                {output.length > 20_000 ? output.slice(0, 20_000) + '\n…' : output || '(no output)'}
              </Text>
            </NestedScroll>
          )}
        </SelectionArea>
      )}

      {!!part.images?.length && (
        <View style={styles.chips}>
          {part.images.map((img) => (
            <Image
              key={img.file}
              source={{ uri: attachmentUri(img.file) }}
              style={[styles.thumb, { borderColor: colors.border }]}
              contentFit="cover"
            />
          ))}
        </View>
      )}
      {!!part.files?.length && <FileChips files={part.files} />}
    </View>
  );
}

/** Commands and scripts a finished reply left running, each with a way to stop it: the reply's own Stop button is gone by then. */
export function RunningJobs({ parts, conversationId }: { parts: ToolPart[]; conversationId: string }) {
  const { colors } = useTheme();
  return parts.map((part) => (
    <View key={part.id} style={styles.row}>
      <ActivityIndicator size="small" color={colors.textTertiary} style={styles.spinner} />
      <Text numberOfLines={1} style={[styles.meta, styles.jobLabel, { color: colors.textSecondary }]}>
        Still running: {describeCall(part.name, part.input)}
      </Text>
      <Pressable
        onPress={() => stopJob(conversationId, part.background!.job)}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Stop this background job"
        style={({ pressed }) => [styles.jobStop, pressed && { opacity: 0.5 }]}
      >
        <Text style={[styles.approvalButtonText, { color: colors.danger }]}>Stop</Text>
      </Pressable>
    </View>
  ));
}

export const ToolCall = memo(ToolCallInner);

const styles = StyleSheet.create({
  container: { marginVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, alignSelf: 'flex-start', maxWidth: '100%' },
  jobLabel: { flexShrink: 1 },
  jobStop: { paddingHorizontal: 6, paddingVertical: 6 },
  label: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  meta: { fontSize: 12 },
  spinner: { transform: [{ scale: 0.7 }], marginVertical: -4 },
  details: { borderLeftWidth: 3, paddingLeft: 12, marginLeft: 5, marginBottom: 6, gap: 6 },
  // The padding goes on the content: on the scroll view itself Android leaves it out of the scroll range and cuts off the end.
  output: { maxHeight: 260, borderRadius: 8 },
  outputContent: { padding: 10 },
  mono: { fontFamily: fonts.mono, fontSize: 12.5, lineHeight: 18 },
  summary: { fontSize: 14, lineHeight: 20 },
  approvalRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  approvalPlain: { paddingHorizontal: 8, paddingVertical: 6 },
  approvalButtonText: { fontSize: 13, fontWeight: '600' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4, marginBottom: 4 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  chipText: { fontSize: 14, flexShrink: 1 },
  thumb: { width: 96, height: 96, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
});
