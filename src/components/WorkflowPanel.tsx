import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { fonts, useTheme } from '@/lib/theme';
import { uid } from '@/lib/storage';
import { useChats } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { useWorkflows, useFlowHistory } from '@/store/workflows';
import { manualRun, retryRun, reviewRun, stopRun } from '@/lib/workflows/launch';
import { saveWorkflow } from '@/lib/workflows/library';
import type { FlowRun, StepLog, Values, Workflow } from '@/lib/workflows/types';
import { RunGraph } from './workflows/RunGraph';
import { Studio } from './workflows/studio/Studio';
import { withLayout } from './workflows/studio/layout';
import { StepList } from './workflows/StepList';
import { RunToneIcon, runToneColor } from './workflows/bits';
import { RUN_TONE_LABELS, formatDuration, type RunTone } from './workflows/model';
import {
  Btn,
  Card,
  Divider,
  Field,
  FilterChip,
  IconTile,
  Notice,
  Pill,
  RoundBtn,
  SectionHead,
  StatusBadge,
  StatusDot,
  ago,
  tint,
  useElapsed,
} from './workflows/ui';

type Props = { chatId?: string; projectId?: string; runId?: string; workflowId?: string };
type Page = { kind: 'library' } | { kind: 'edit'; value: Workflow } | { kind: 'launch' | 'run'; id: string };
type Hover = { pressed: boolean; hovered?: boolean };

const initial = (p: Props): Page =>
  p.runId ? { kind: 'run', id: p.runId } : p.workflowId ? { kind: 'launch', id: p.workflowId } : { kind: 'library' };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Workflows: the saved library, a workflow's launch form, its editor, and each run's progress,
 * review and step logs. Shown on the Workflows page and in the desktop workbench's Workflows tab.
 */
export function WorkflowPanel(props: Props) {
  return <Panel key={JSON.stringify([props.chatId, props.projectId, props.runId, props.workflowId])} {...props} />;
}

function Panel(props: Props) {
  const { colors: c } = useTheme();
  const all = useWorkflows((s) => s.workflows);
  const runs = useFlowHistory((s) => s.runs);
  const projects = useProjects((s) => s.projects);
  const context = useChats((s) => (props.chatId ? s.conversations[props.chatId]?.projectId : undefined)) ?? props.projectId;
  const [project, setProject] = useState(
    props.chatId ? context : (runs[props.runId ?? '']?.projectId ?? all[props.workflowId ?? '']?.projectId ?? context),
  );
  const [page, setPage] = useState<Page>(() => initial(props));
  const [inputs, setInputs] = useState<Values>({});
  const [error, setError] = useState('');

  function go(next: Page) {
    setPage(next);
    setError('');
    setInputs({});
  }
  const { chatId } = props;
  const back = () => go({ kind: 'library' });
  // Workflows drawn with the old small cards are spread out to fit the studio's blocks.
  const edit = (value: Workflow) => go({ kind: 'edit', value: withLayout(value) });
  const launch = (id: string) => go({ kind: 'launch', id });
  const view = (id: string) => go({ kind: 'run', id });
  /** Runs an action, showing what it threw in the banner rather than failing silently. */
  const act = (action: () => void) => () => {
    setError('');
    try {
      action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const projectName = (id?: string) => (id ? (projects[id]?.name ?? 'Project') : 'Global');

  const visible = Object.values(all)
    .filter((w) => !w.projectId || project === w.projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const history = Object.values(runs)
    .filter((r) => r.projectId === project)
    .sort((a, b) => b.startedAt - a.startedAt);

  // ── Library ───────────────────────────────────────────────────────────────
  function library() {
    const projectList = Object.values(projects);
    return (
      <>
        <View style={s.hero}>
          <View style={{ flex: 1, minWidth: 200, gap: 4 }}>
            <Text style={[s.h1, { color: c.text }]}>Workflows</Text>
            <Text style={[s.lead, { color: c.textSecondary }]}>
              Chain agents, scripts and decisions into one task you can run with a slash command.
            </Text>
          </View>
          <View style={s.row}>
            <Btn
              label="New workflow"
              icon="plus"
              tone="primary"
              onPress={() => edit({ id: uid(), name: '', slug: '', updatedAt: 0, projectId: project, inputs: [], steps: [], edges: [] })}
            />
          </View>
        </View>

        {!chatId && projectList.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips} style={s.chipScroll}>
            <FilterChip label="No project" icon="globe" selected={!project} onPress={() => setProject(undefined)} />
            {projectList.map((p) => (
              <FilterChip key={p.id} label={p.name} icon="folder" selected={project === p.id} onPress={() => setProject(p.id)} />
            ))}
          </ScrollView>
        )}

        <View style={s.group}>
          <SectionHead title={project ? `${projectName(project)} & global` : 'Global library'} count={visible.length} />
          {visible.length ? (
            <Card padded={false}>
              {visible.map((w, i) => (
                <View key={w.id}>
                  {i > 0 && <Divider inset={68} />}
                  <WorkflowRow workflow={w} scope={w.projectId ? projectName(w.projectId) : 'Global'} onOpen={() => launch(w.id)} onEdit={() => edit(w)} />
                </View>
              ))}
            </Card>
          ) : (
            <View style={[s.empty, { borderColor: c.border }]}>
              <IconTile icon="activity" color={c.accentText} size={48} />
              <Text style={[s.emptyTitle, { color: c.text }]}>No workflows yet</Text>
              <Text style={[s.emptyText, { color: c.textSecondary }]}>
                Build one here, or ask your agent to design one in chat.
              </Text>
            </View>
          )}
        </View>

        {!!history.length && (
          <View style={s.group}>
            <SectionHead title="Recent runs" count={history.length} />
            <Card padded={false}>
              {history.map((r, i) => (
                <View key={r.id}>
                  {i > 0 && <Divider inset={62} />}
                  <RunRow run={r} onPress={() => view(r.id)} />
                </View>
              ))}
            </Card>
          </View>
        )}
      </>
    );
  }

  // ── Editor ────────────────────────────────────────────────────────────────
  function editor(w: Workflow) {
    return (
      <Studio
        value={w}
        isNew={!w.updatedAt}
        projects={Object.values(projects).map((p) => ({ id: p.id, name: p.name }))}
        onChange={(value) => setPage({ kind: 'edit', value })}
        onSave={act(() => launch(saveWorkflow(w).id))}
        onBack={back}
        onDelete={act(() => {
          useWorkflows.getState().remove(w.id);
          back();
        })}
      />
    );
  }

  // ── Launch ────────────────────────────────────────────────────────────────
  function launcher(id: string) {
    const w = all[id];
    if (!w) return <Missing icon="activity" title="Workflow not found" text="This workflow was deleted, or hasn’t synced to this device yet." />;
    const fields = [...w.inputs, ...(w.inputs.some((i) => i.name === 'prompt') ? [] : [{ name: 'prompt', label: 'Prompt' }])];
    const runs = history.filter((r) => r.workflow.id === w.id).slice(0, 3);
    return (
      <>
        <View style={s.titleRow}>
          <IconTile icon="activity" color={c.accentText} size={52} />
          <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
            <Text numberOfLines={2} style={[s.h1, { color: c.text }]}>
              {w.name || 'Untitled'}
            </Text>
            <View style={s.pills}>
              <Pill text={`/${w.slug}`} mono />
              <Pill text={projectName(w.projectId)} icon={w.projectId ? 'folder' : 'globe'} />
              <Pill text={plural(w.steps.length, 'step')} icon="layers" />
            </View>
          </View>
          <RoundBtn icon="edit-2" label="Edit workflow" onPress={() => edit(w)} />
        </View>

        <Card>
          <View style={s.cardHead}>
            <Text style={[s.h2, { color: c.text }]}>Run it</Text>
            <Text style={[s.meta, { color: c.textTertiary }]}>
              {project ? projectName(project) : 'Chat workspace'} · {chatId ? 'this chat' : 'a new chat'}
            </Text>
          </View>
          {fields.map((i) => (
            <Field
              key={i.name}
              label={i.label || i.name}
              required={'required' in i && i.required}
              optional={!('required' in i && i.required)}
              value={inputs[i.name] ?? ''}
              onChangeText={(v) => setInputs({ ...inputs, [i.name]: v })}
              placeholder={('default' in i && i.default) || (i.name === 'prompt' ? 'Anything extra the steps should know…' : '')}
              multiline={i.name === 'prompt'}
            />
          ))}
          <Btn
            label="Run workflow"
            icon="play"
            tone="primary"
            onPress={act(() => view(manualRun({ workflowId: w.id, chatId, projectId: project, inputs })))}
          />
          <View style={s.inlineNote}>
            <Feather name="shield" size={13} color={c.textTertiary} />
            <Text style={[s.meta, { color: c.textTertiary, flex: 1 }]}>
              A new or changed workflow asks for your review before it first runs on this device.
            </Text>
          </View>
        </Card>

        {!!runs.length && (
          <View style={s.group}>
            <SectionHead title="Latest runs" />
            <Card padded={false}>
              {runs.map((r, i) => (
                <View key={r.id}>
                  {i > 0 && <Divider inset={62} />}
                  <RunRow run={r} onPress={() => view(r.id)} />
                </View>
              ))}
            </Card>
          </View>
        )}

        <View style={s.group}>
          <SectionHead title="Steps" count={w.steps.length} />
          <Card>
            <StepList graph={w} />
          </Card>
        </View>
      </>
    );
  }

  // ── Run ───────────────────────────────────────────────────────────────────
  function runPage(id: string) {
    const r = runs[id];
    if (!r)
      return (
        <Missing
          icon="hard-drive"
          title="Run log not on this device"
          text="Its step-by-step log stays on the device that ran it. Check there, or read the summary in the chat."
        />
      );
    return <RunView run={r} canOpen={!!all[r.workflow.id]} onOpen={() => launch(r.workflow.id)} onRetry={act(() => view(retryRun(r.id)))} act={act} />;
  }

  const body =
    page.kind === 'edit' ? editor(page.value) : page.kind === 'launch' ? launcher(page.id) : page.kind === 'run' ? runPage(page.id) : library();

  if (page.kind === 'edit') {
    return (
      <View style={{ flex: 1, backgroundColor: c.background }}>
        {!!error && (
          <View style={s.bannerFloat} pointerEvents="box-none">
            <Notice tone="danger" title="That didn’t work" onDismiss={() => setError('')}>
              {error}
            </Notice>
          </View>
        )}
        {body}
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      {page.kind !== 'library' && (
        <View style={[s.topbar, { borderBottomColor: c.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to workflows"
            onPress={back}
            style={({ pressed, hovered }: Hover) => [s.back, (pressed || hovered) && { backgroundColor: c.surfaceHover }]}
          >
            <Feather name="chevron-left" size={18} color={c.text} />
            <Text style={[s.backText, { color: c.text }]}>All workflows</Text>
          </Pressable>
        </View>
      )}
      {!!error && (
        <View style={s.banner}>
          <Notice tone="danger" title="That didn’t work" onDismiss={() => setError('')}>
            {error}
          </Notice>
        </View>
      )}
      <ScrollView
        key={page.kind === 'run' ? page.id : page.kind}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.page}
      >
        {body}
      </ScrollView>
    </View>
  );
}

// ── Library rows ────────────────────────────────────────────────────────────

function WorkflowRow({ workflow: w, scope, onOpen, onEdit }: { workflow: Workflow; scope: string; onOpen: () => void; onEdit: () => void }) {
  const { colors: c } = useTheme();
  // The row and its buttons are siblings (a button can't hold buttons on web), so the row's
  // highlight is kept in state and drawn on the whole strip.
  const [hot, setHot] = useState(false);
  return (
    <View style={[s.listRow, s.listRowSplit, hot && { backgroundColor: c.surfaceHover }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${w.name}`}
        onPress={onOpen}
        onHoverIn={() => setHot(true)}
        onHoverOut={() => setHot(false)}
        onPressIn={() => setHot(true)}
        onPressOut={() => setHot(false)}
        style={s.listMain}
      >
        <IconTile icon="activity" color={c.accentText} size={38} />
        <View style={s.listText}>
          <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
            {w.name || 'Untitled'}
          </Text>
          <Text numberOfLines={1} style={[s.meta, { color: c.textTertiary }]}>
            <Text style={{ fontFamily: fonts.mono }}>/{w.slug}</Text>
            {`  ·  ${plural(w.steps.length, 'step')}  ·  ${scope}`}
          </Text>
        </View>
      </Pressable>
      <RoundBtn icon="edit-2" label={`Edit ${w.name}`} onPress={onEdit} />
      <Btn label="Run" icon="play" tone="primary" small onPress={onOpen} />
    </View>
  );
}

function RunRow({ run: r, onPress }: { run: FlowRun; onPress: () => void }) {
  const { colors: c } = useTheme();
  const elapsed = useElapsed(r);
  const detail = r.trustOnly
    ? 'Trusted without running'
    : [r.status === 'review' ? 'Waiting for your review' : elapsed, r.device].filter(Boolean).join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Run of ${r.workflow.name}`}
      onPress={onPress}
      style={({ pressed, hovered }: Hover) => [s.listRow, (pressed || hovered) && { backgroundColor: c.surfaceHover }]}
    >
      <StatusDot run={r} />
      <View style={s.listText}>
        <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
          {r.workflow.name}
        </Text>
        <Text numberOfLines={1} style={[s.meta, { color: c.textTertiary }]}>
          {detail}
        </Text>
      </View>
      <Text style={[s.meta, { color: c.textTertiary }]}>{ago(r.startedAt)}</Text>
      <Feather name="chevron-right" size={17} color={c.textTertiary} />
    </Pressable>
  );
}

function Missing({ icon, title, text }: { icon: keyof typeof Feather.glyphMap; title: string; text: string }) {
  const { colors: c } = useTheme();
  return (
    <View style={[s.empty, { borderColor: c.border, marginTop: 24 }]}>
      <IconTile icon={icon} color={c.textSecondary} size={48} />
      <Text style={[s.emptyTitle, { color: c.text }]}>{title}</Text>
      <Text style={[s.emptyText, { color: c.textSecondary }]}>{text}</Text>
    </View>
  );
}

// ── Run view ────────────────────────────────────────────────────────────────

function RunView({
  run: r,
  canOpen,
  onOpen,
  onRetry,
  act,
}: {
  run: FlowRun;
  canOpen: boolean;
  onOpen: () => void;
  onRetry: () => void;
  act: (fn: () => void) => () => void;
}) {
  const { colors: c } = useTheme();
  const elapsed = useElapsed(r);
  const busy = r.status === 'running';
  const review = r.status === 'review';
  const started = new Date(r.startedAt);

  const header = (
    <View style={{ gap: 10 }}>
      <View style={s.titleRow}>
        <StatusDot run={r} size={48} />
        <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
          <Text numberOfLines={2} style={[s.h1, { color: c.text }]}>
            {r.workflow.name}
          </Text>
          <View style={s.pills}>
            <StatusBadge run={r} />
            {!r.trustOnly && !review && !!elapsed && <Pill text={elapsed} icon="clock" />}
          </View>
        </View>
      </View>
      <Card padded={false}>
        <MetaRow icon="folder" label="Workspace" value={r.workspace} />
        {!r.trustOnly && (
          <>
            <Divider inset={44} />
            <MetaRow icon="cpu" label="Model" value={r.model} />
          </>
        )}
        <Divider inset={44} />
        <MetaRow icon="monitor" label="Device" value={r.device} />
        <Divider inset={44} />
        <MetaRow
          icon="calendar"
          label="Started"
          value={started.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
        />
      </Card>
    </View>
  );

  if (r.trustOnly) {
    return (
      <>
        {header}
        <Notice tone="info" icon="shield" title="Trusted without running">
          {`This version may now run on ${r.device} for ${r.workspace}. No steps ran.`}
        </Notice>
        {canOpen && <Btn label="Open workflow" icon="arrow-right" onPress={onOpen} />}
      </>
    );
  }

  const fields = r.workflow.inputs.map((f) => f.name);
  const inputRows = [...fields, ...Object.keys(r.inputs).filter((k) => !fields.includes(k))]
    .map((k) => [r.workflow.inputs.find((f) => f.name === k)?.label || k, r.inputs[k] ?? ''] as const)
    .filter(([, v], i) => review || !!v || i < fields.length);
  const live = r.logs.filter((l) => l.status === 'running').map((l) => l.title);

  return (
    <>
      {header}

      {!!r.error && (
        <Notice tone="danger" title="The run failed">
          {r.error}
        </Notice>
      )}

      {busy && (
        <Card style={s.liveCard}>
          <View style={s.liveRow}>
            <ActivityIndicator size="small" color={c.accentText} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[s.rowTitle, { color: c.text }]}>{live.length ? 'Now running' : 'Starting…'}</Text>
              {!!live.length && (
                <Text numberOfLines={2} style={[s.meta, { color: c.textSecondary }]}>
                  {live.join('  ·  ')}
                </Text>
              )}
            </View>
            <Btn label="Stop" icon="square" tone="danger" small onPress={act(() => stopRun(r.id))} />
          </View>
        </Card>
      )}

      {review && (
        <Notice tone="warn" icon="shield" title="Review before it runs">
          Trusting lets this version run with future inputs, including from schedules, in this workspace on this device. Read each
          command and agent instruction below: steps can change files and contact outside services.
        </Notice>
      )}

      {!!inputRows.some(([, v]) => v) || review ? (
        <View style={s.group}>
          <SectionHead title="Inputs" />
          <Card padded={false}>
            {inputRows.length ? (
              inputRows.map(([k, v], i) => (
                <View key={k}>
                  {i > 0 && <Divider inset={16} />}
                  <View style={s.kv}>
                    <Text style={[s.kvKey, { color: c.textSecondary }]}>{k}</Text>
                    <Text selectable style={[s.kvValue, { color: v ? c.text : c.textTertiary }]}>
                      {v || 'empty'}
                    </Text>
                  </View>
                </View>
              ))
            ) : (
              <Text style={[s.meta, { color: c.textTertiary, padding: 16 }]}>This workflow takes no inputs.</Text>
            )}
          </Card>
        </View>
      ) : null}

      {review ? (
        <>
          <View style={s.group}>
            <SectionHead title="What it will do" count={r.workflow.steps.length} />
            <Card>
              <StepList graph={r.workflow} full />
            </Card>
          </View>
          <View style={[s.footer, { borderTopColor: c.border }]}>
            <Btn label="Trust and run" icon="play" tone="primary" onPress={act(() => reviewRun(r.id, r.revision, true))} />
            <Btn label="Trust only" icon="shield" onPress={act(() => reviewRun(r.id, r.revision, false))} />
            <View style={{ flex: 1 }} />
            <Btn label="Cancel run" tone="ghost" onPress={act(() => stopRun(r.id))} />
          </View>
        </>
      ) : (
        <>
          <View style={s.group}>
            <SectionHead title="Progress" />
            <RunGraph run={r} hideStatus />
          </View>

          {!!r.logs.length && (
            <View style={s.group}>
              <SectionHead title="Step log" count={r.logs.length} />
              <View style={{ gap: 8 }}>
                {r.logs.map((l) => (
                  <LogCard key={`${l.key}:${l.startedAt}`} log={l} />
                ))}
              </View>
            </View>
          )}

          {!busy && (r.status !== 'done' || canOpen) && (
            <View style={[s.footer, { borderTopColor: c.border }]}>
              {r.status !== 'done' && <Btn label="Retry from snapshot" icon="rotate-ccw" tone="primary" onPress={onRetry} />}
              {canOpen && <Btn label="Open workflow" icon="arrow-right" onPress={onOpen} />}
            </View>
          )}
          {!busy && r.status !== 'done' && (
            <Text style={[s.meta, { color: c.textTertiary, marginTop: -6 }]}>
              Retrying reuses the steps that succeeded. Check for half-finished file or network changes first.
            </Text>
          )}
        </>
      )}
    </>
  );
}

function MetaRow({ icon, label, value }: { icon: keyof typeof Feather.glyphMap; label: string; value: string }) {
  const { colors: c } = useTheme();
  return (
    <View style={s.metaRow}>
      <Feather name={icon} size={15} color={c.textTertiary} />
      <Text style={[s.metaLabel, { color: c.textSecondary }]}>{label}</Text>
      <Text selectable numberOfLines={2} style={[s.metaValue, { color: c.text }]}>
        {value || '—'}
      </Text>
    </View>
  );
}

/** One step attempt: its status, timing and output, which folds away when long. */
function LogCard({ log: l }: { log: StepLog }) {
  const { colors: c } = useTheme();
  const tone = l.status as RunTone;
  const color = runToneColor(tone, c);
  const lines = (l.output ?? '').split('\n').length;
  const long = lines > 8 || (l.output ?? '').length > 600;
  const [open, setOpen] = useState(l.status === 'error');
  const facts = [
    RUN_TONE_LABELS[tone],
    l.endedAt ? formatDuration(l.endedAt - l.startedAt) : null,
    l.exitCode != null ? `exit ${l.exitCode}` : null,
  ].filter(Boolean);
  const looped = l.key !== l.stepId;
  return (
    <View style={[s.log, { backgroundColor: c.surface, borderLeftColor: color }]}>
      <View style={s.logHead}>
        {l.status === 'running' ? <ActivityIndicator size={14} color={color} /> : <RunToneIcon tone={tone} size={15} />}
        <Text numberOfLines={1} style={[s.rowTitle, { color: c.text, flex: 1 }]}>
          {l.title}
        </Text>
        <Text style={[s.meta, { color: c.textTertiary, fontVariant: ['tabular-nums'] }]}>{facts.join(' · ')}</Text>
      </View>
      {looped && <Text style={[s.logKey, { color: c.textTertiary }]}>{l.key}</Text>}
      {!!l.output && (
        <>
          <View style={[s.output, { backgroundColor: c.codeBg, borderColor: tint(color, 0.25) }]}>
            <Text selectable numberOfLines={long && !open ? 8 : undefined} style={[s.outputText, { color: c.textSecondary }]}>
              {l.output}
            </Text>
          </View>
          {long && (
            <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} hitSlop={6} style={s.more}>
              <Text style={[s.moreText, { color: c.accentText }]}>{open ? 'Show less' : `Show all ${lines} lines`}</Text>
              <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={c.accentText} />
            </Pressable>
          )}
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { padding: 16, gap: 22, paddingBottom: 96, maxWidth: 820, width: '100%', alignSelf: 'center' },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  pills: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  group: { gap: 8 },

  topbar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 6, paddingRight: 12, height: 36, borderRadius: 10 },
  backText: { fontSize: 14.5, fontWeight: '500' },
  bannerFloat: { position: 'absolute', top: 64, left: 0, right: 0, paddingHorizontal: 16, maxWidth: 620, width: '100%', alignSelf: 'center', zIndex: 40 },
  banner: { paddingHorizontal: 16, paddingTop: 12, maxWidth: 820, width: '100%', alignSelf: 'center' },

  hero: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 14, paddingTop: 4 },
  h1: { fontSize: 24, fontWeight: '700', letterSpacing: -0.4 },
  h2: { fontSize: 16, fontWeight: '600' },
  lead: { fontSize: 14, lineHeight: 20 },
  meta: { fontSize: 12.5, lineHeight: 17 },
  fieldLabel: { fontSize: 13, fontWeight: '600' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  cardHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  inlineNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, marginTop: -4 },

  chipScroll: { marginHorizontal: -16, flexGrow: 0 },
  chips: { gap: 8, paddingHorizontal: 16 },

  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 64 },
  listRowSplit: { paddingLeft: 0, paddingVertical: 0, gap: 6 },
  listMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 14, paddingVertical: 12, alignSelf: 'stretch' },
  listText: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { fontSize: 15, fontWeight: '600' },

  empty: { alignItems: 'center', gap: 8, paddingVertical: 32, paddingHorizontal: 24, borderRadius: 16, borderWidth: 1, borderStyle: 'dashed' },
  emptyTitle: { fontSize: 16, fontWeight: '600', marginTop: 6 },
  emptyText: { fontSize: 13.5, lineHeight: 19, textAlign: 'center', maxWidth: 360 },

  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth },

  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 44 },
  metaLabel: { fontSize: 13.5, width: 84 },
  metaValue: { flex: 1, fontSize: 13.5, textAlign: 'right' },

  liveCard: { paddingVertical: 12 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },

  kv: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 11, alignItems: 'flex-start' },
  kvKey: { fontSize: 13.5, width: 110 },
  kvValue: { flex: 1, fontSize: 13, fontFamily: fonts.mono, lineHeight: 19 },

  log: { borderRadius: 12, borderLeftWidth: 3, padding: 12, gap: 8 },
  logHead: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  logKey: { fontSize: 11.5, fontFamily: fonts.mono, marginTop: -4, marginLeft: 24 },
  output: { borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10, paddingVertical: 8 },
  outputText: { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.mono },
  more: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' },
  moreText: { fontSize: 13, fontWeight: '600' },
});
