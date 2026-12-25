import Feather from '@expo/vector-icons/Feather';
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type HostInstance, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { ContextMenu, type MenuAnchor, type MenuItem } from '@/components/ContextMenu';
import { fonts, useTheme } from '@/lib/theme';
import type { FlowGraph, StepKind, Workflow } from '@/lib/workflows/types';
import { KIND_META } from '../bits';
import { KIND_LABELS, STEP_KINDS, parallelWritePairs } from '../model';
import { Btn, tint } from '../ui';
import { EditedFlow } from './calls';
import { BLOCK_BLURBS, graphAt, needsLayout, replaceAt, withLayout } from './layout';
import { StudioCanvas, type StudioHandle } from './StudioCanvas';

/**
 * The workflow studio: a full-height node editor. The top bar holds the name and slash command
 * (tap to edit), where the workflow is available, and Save. Blocks drag in from the palette on the
 * left (a strip along the bottom on narrow screens) or come out of a wire dropped on empty canvas.
 * Loops open their inner steps on the same canvas, with a breadcrumb back out.
 */

type Hover = { pressed: boolean; hovered?: boolean };
type Project = { id: string; name: string };

const WIDE = 720;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      // A command starts with a letter and holds at most 64 characters (see lib/workflows/inputs).
      .replace(/^[^a-z]+/, '')
      .slice(0, 64)
      .replace(/-+$/, '')
  );
}

export function Studio({
  value,
  isNew,
  projects,
  onChange,
  onSave,
  onBack,
  onDelete,
}: {
  value: Workflow;
  isNew: boolean;
  projects: Project[];
  onChange(w: Workflow): void;
  onSave(): void;
  onBack(): void;
  onDelete(): void;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const [openPath, setPath] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: MenuItem[] } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [help, setHelp] = useState(false);
  const ghost = useRef<((g: Ghost | null) => void) | null>(null);
  const canvas = useRef<StudioHandle | null>(null);
  const root = useRef<HostInstance>(null);
  const [rootWin, setRootWin] = useState({ x: 0, y: 0 });
  const measureRoot = () => root.current?.measureInWindow((x, y) => setRootWin((r) => (r.x === x && r.y === y ? r : { x, y })));
  const wide = width >= WIDE;

  // A loop on the breadcrumb that was deleted (or stopped being a loop) drops back to the top.
  const path = useMemo(() => (graphAt(value, openPath) ? openPath : []), [value, openPath]);
  const graph = graphAt(value, path) ?? value;


  const owner = useMemo(() => ({ id: value.id, projectId: value.projectId }), [value.id, value.projectId]);
  const setGraph = (g: FlowGraph) => onChange(replaceAt(value, path, g));

  const crumbs = useMemo(() => {
    const out: { id: string; title: string }[] = [];
    let g: FlowGraph = value;
    for (const id of path) {
      const s = g.steps.find((x) => x.id === id);
      if (!s?.loop) break;
      out.push({ id, title: s.title || 'Loop' });
      g = s.loop.graph;
    }
    return out;
  }, [value, path]);

  // Blocks that aren't wired in don't run, so they can't clash with anything.
  const pairs = useMemo(() => {
    const idle = new Set(graph.steps.filter((s) => s.detached && !graph.edges.some((e) => e.to === s.id)).map((s) => s.id));
    return parallelWritePairs({ steps: graph.steps.filter((s) => !idle.has(s.id)), edges: graph.edges.filter((e) => !idle.has(e.from)) });
  }, [graph]);

  // ── Palette drags ─────────────────────────────────────────────────────────

  const drag = {
    start(kind: StepKind, x: number, y: number) {
      canvas.current?.measure();
      measureRoot();
      ghost.current?.({ kind, x, y });
    },
    move(kind: StepKind, x: number, y: number) {
      ghost.current?.({ kind, x, y });
    },
    end(kind: StepKind, x: number, y: number) {
      ghost.current?.(null);
      canvas.current?.dropBlock(kind, x, y);
    },
    tap(kind: StepKind) {
      canvas.current?.addBlock(kind);
    },
  };

  // ── Top bar ───────────────────────────────────────────────────────────────

  const following = isNew && (!value.slug || value.slug === slugify(value.name));
  const projectName = value.projectId ? (projects.find((p) => p.id === value.projectId)?.name ?? 'Project') : 'Global';
  const projectRef = useRef<HostInstance>(null);
  const moreRef = useRef<HostInstance>(null);
  const below = (ref: { current: HostInstance | null }, items: MenuItem[]) =>
    ref.current?.measureInWindow((x, y, w, h) => setMenu({ anchor: { x: x + w, y: y + h + 4 }, items }));

  const projectItems = (): MenuItem[] => [
    { label: 'Global — every chat', icon: { feather: 'globe' }, selected: !value.projectId, onPress: () => onChange({ ...value, projectId: undefined }) },
    ...projects.map((p, i) => ({
      label: p.name,
      icon: { feather: 'folder' as const },
      separated: i === 0,
      selected: value.projectId === p.id,
      onPress: () => onChange({ ...value, projectId: p.id }),
    })),
  ];
  const moreItems = (): MenuItem[] => [
    { label: 'Tidy up layout', icon: { feather: 'layout' }, onPress: () => canvas.current?.autoLayout() },
    { label: 'How steps read the run', icon: { feather: 'help-circle' }, onPress: () => setHelp(true) },
    ...(!isNew ? [{ label: 'Delete workflow', icon: { feather: 'trash-2' as const }, destructive: true, separated: true, onPress: () => setConfirmDelete(true) }] : []),
  ];

  const palette = STEP_KINDS.map((k) => <PaletteBlock key={k} kind={k} compact={!wide} drag={drag} />);

  return (
    <View ref={root} style={[styles.root, { backgroundColor: colors.background }]} onLayout={(e: LayoutChangeEvent) => {
        setWidth(e.nativeEvent.layout.width);
        measureRoot();
      }}>
      <View style={[styles.topbar, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back to workflows"
          onPress={onBack}
          style={({ hovered, pressed }: Hover) => [styles.iconBtn, (hovered || pressed) && { backgroundColor: colors.surfaceHover }]}
        >
          <Feather name="chevron-left" size={20} color={colors.text} />
        </Pressable>

        <View style={styles.titles}>
          <InlineEdit
            value={value.name}
            placeholder="Untitled workflow"
            label="Workflow name"
            startEditing={isNew && !value.name}
            textStyle={styles.name}
            onChange={(name) => onChange({ ...value, name, ...(following ? { slug: slugify(name) } : {}) })}
          />
          <View style={styles.slugRow}>
            <InlineEdit
              value={value.slug}
              placeholder="command"
              prefix="/"
              label="Slash command"
              mono
              textStyle={[styles.slug, { color: colors.textSecondary }]}
              onChange={(slug) => onChange({ ...value, slug: slug.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '') })}
            />
            {isNew && wide && (
              <Text numberOfLines={1} style={[styles.slugHint, { color: colors.textTertiary }]}>
                {following ? 'made from the name' : 'clear it to follow the name'}
              </Text>
            )}
          </View>
        </View>

        <Pressable
          ref={projectRef}
          accessibilityRole="button"
          accessibilityLabel={`Available in: ${projectName}`}
          onPress={() => below(projectRef, projectItems())}
          style={({ hovered }: Hover) => [styles.project, { borderColor: colors.border, backgroundColor: hovered ? colors.surfaceHover : colors.background }]}
        >
          <Feather name={value.projectId ? 'folder' : 'globe'} size={14} color={colors.textSecondary} />
          {wide && (
            <Text numberOfLines={1} style={[styles.projectText, { color: colors.text }]}>
              {projectName}
            </Text>
          )}
          <Feather name="chevron-down" size={14} color={colors.textTertiary} />
        </Pressable>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Agents can ask you questions"
          accessibilityState={{ checked: !!value.questions }}
          onPress={() => {
            // Left out when off, so turning it on and off again needs no new approval.
            const { questions, ...rest } = value;
            onChange(questions ? rest : { ...rest, questions: true });
          }}
          {...({ title: value.questions ? 'Agents can stop a run to ask you something. Scheduled runs never do.' : 'Agents decide for themselves, or fail with what they needed to know.' } as object)}
          style={({ hovered }: Hover) => [
            styles.project,
            { borderColor: value.questions ? colors.accent : colors.border, backgroundColor: value.questions ? tint(colors.accent, 0.12) : hovered ? colors.surfaceHover : colors.background },
          ]}
        >
          <Feather name="help-circle" size={14} color={value.questions ? colors.accentText : colors.textSecondary} />
          {wide && <Text style={[styles.projectText, { color: colors.text }]}>{value.questions ? 'Questions on' : 'Questions off'}</Text>}
        </Pressable>
        <Btn label="Save" icon="check" tone="primary" small onPress={onSave} />
        <Pressable
          ref={moreRef}
          accessibilityRole="button"
          accessibilityLabel="More options"
          onPress={() => below(moreRef, moreItems())}
          style={({ hovered, pressed }: Hover) => [styles.iconBtn, (hovered || pressed) && { backgroundColor: colors.surfaceHover }]}
        >
          <Feather name="more-horizontal" size={18} color={colors.textSecondary} />
        </Pressable>
      </View>

      {confirmDelete && (
        <View style={[styles.confirm, { backgroundColor: tint(colors.danger, 0.1), borderBottomColor: colors.border }]}>
          <Feather name="alert-triangle" size={16} color={colors.danger} />
          <Text style={[styles.confirmText, { color: colors.text }]}>Delete this workflow? Schedules that run it will stop working.</Text>
          <Btn label="Delete" icon="trash-2" tone="danger" small onPress={onDelete} />
          <Btn label="Keep it" tone="ghost" small onPress={() => setConfirmDelete(false)} />
        </View>
      )}

      <View style={styles.main}>
        {wide && (
          <View style={[styles.sidebar, { borderRightColor: colors.border, backgroundColor: colors.surface }]}>
            <Text style={[styles.sideTitle, { color: colors.textTertiary }]}>Blocks</Text>
            <ScrollView contentContainerStyle={styles.sideList}>{palette}</ScrollView>
            <Text style={[styles.sideHint, { color: colors.textTertiary }]}>Drag a block onto the canvas, or click to add it.</Text>
          </View>
        )}

        <View style={styles.canvasWrap}>
          {graph && (
            <EditedFlow.Provider value={owner}>
              <StudioCanvas
                key={path.join('/')}
                graph={graph}
                inputs={value.inputs}
                inLoop={path.length > 0}
                onGraph={setGraph}
                onInputs={(inputs) => onChange({ ...value, inputs })}
                onOpenLoop={(id) => {
                  // Loop bodies drawn with the old small cards get spread out before they show.
                  const next = [...path, id];
                  const inner = graphAt(value, next);
                  if (inner && needsLayout(inner)) onChange(replaceAt(value, next, withLayout(inner)));
                  setPath(next);
                }}
                handleRef={canvas}
                bottomInset={wide ? 0 : 64}
              />
            </EditedFlow.Provider>
          )}

          {crumbs.length > 0 && (
            <View style={[styles.crumbs, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Pressable accessibilityRole="button" accessibilityLabel="Back to the main workflow" onPress={() => setPath([])} style={styles.crumb}>
                <Feather name="arrow-left" size={14} color={colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.crumbText, { color: colors.textSecondary }]}>
                  {value.name || 'Workflow'}
                </Text>
              </Pressable>
              {crumbs.map((c, i) => (
                <View key={c.id} style={styles.crumbPart}>
                  <Feather name="chevron-right" size={13} color={colors.textTertiary} />
                  <Pressable onPress={() => setPath(path.slice(0, i + 1))} accessibilityRole="button" accessibilityLabel={`Open ${c.title}`} style={styles.crumb}>
                    <Feather name="repeat" size={12} color={i === crumbs.length - 1 ? colors.text : colors.textSecondary} />
                    <Text numberOfLines={1} style={[styles.crumbText, { color: i === crumbs.length - 1 ? colors.text : colors.textSecondary, fontWeight: i === crumbs.length - 1 ? '600' : '500' }]}>
                      {c.title}
                    </Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}

          {pairs.length > 0 && (
            <View style={[styles.caution, wide ? { bottom: 14 } : { top: crumbs.length ? 54 : 12, right: 14 }, { backgroundColor: colors.surface, borderColor: tint(colors.findCurrent, 0.6) }]}>
              <Feather name="alert-triangle" size={14} color={colors.findCurrent} />
              <Text numberOfLines={2} style={[styles.cautionText, { color: colors.textSecondary }]}>
                {pairs
                  .slice(0, 2)
                  .map(([a, b]) => `${a.title || a.kind} and ${b.title || b.kind}`)
                  .join('; ')}
                {pairs.length > 2 ? '…' : ''} can run at the same time. Wire them in order if they write the same files.
              </Text>
            </View>
          )}

          {help && (
            <View style={[styles.help, { backgroundColor: colors.surface, borderColor: colors.border }, Platform.OS === 'web' && ({ boxShadow: '0 12px 32px rgba(0,0,0,0.16)' } as object)]}>
              <View style={styles.helpHead}>
                <Text style={[styles.helpTitle, { color: colors.text }]}>How steps read the run</Text>
                <Pressable onPress={() => setHelp(false)} accessibilityRole="button" accessibilityLabel="Close help" hitSlop={8}>
                  <Feather name="x" size={16} color={colors.textTertiary} />
                </Pressable>
              </View>
              <Text style={[styles.helpText, { color: colors.textSecondary }]}>
                Prompts: <Text style={styles.mono}>{'{{inputs.name}}'}</Text>, <Text style={styles.mono}>{'{{steps.id.output}}'}</Text>, <Text style={styles.mono}>{'{{loop.item}}'}</Text>.{'\n'}
                Python and JavaScript get a <Text style={styles.mono}>workflow</Text> object: <Text style={styles.mono}>workflow.inputs</Text>, <Text style={styles.mono}>{'workflow.steps["id"].output'}</Text>.{'\n'}
                PowerShell uses <Text style={styles.mono}>$workflow</Text>; POSIX shells get <Text style={styles.mono}>$WORKFLOW_JSON</Text>.{'\n'}
                The <Text style={styles.mono}>{'{ }'} value</Text> button on a field inserts these for you.
              </Text>
            </View>
          )}

          {!wide && (
            <View style={[styles.strip, { backgroundColor: colors.surface, borderTopColor: colors.border }]}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stripList}>
                {palette}
              </ScrollView>
            </View>
          )}
        </View>
      </View>

      <PaletteGhost showRef={ghost} root={rootWin} />

      <ContextMenu anchor={menu?.anchor ?? null} items={menu?.items ?? []} onClose={() => setMenu(null)} />
    </View>
  );
}

// ── Palette ─────────────────────────────────────────────────────────────────

type Ghost = { kind: StepKind; x: number; y: number };

/** The block under the finger while it's dragged out of the palette. It keeps its own place, so
 *  following the finger doesn't redraw the whole studio. */
function PaletteGhost({ showRef, root }: { showRef: MutableRefObject<((g: Ghost | null) => void) | null>; root: { x: number; y: number } }) {
  const { colors } = useTheme();
  const [ghost, setGhost] = useState<Ghost | null>(null);
  useEffect(() => {
    showRef.current = setGhost;
    return () => {
      showRef.current = null;
    };
  }, [showRef]);
  if (!ghost) return null;
  const color = KIND_META[ghost.kind].color(colors);
  return (
    <View pointerEvents="none" style={[styles.ghost, { left: ghost.x - root.x - 70, top: ghost.y - root.y - 20, backgroundColor: colors.surface, borderColor: colors.accent }]}>
      <View style={[styles.palIcon, { backgroundColor: tint(color, 0.16) }]}>
        <Feather name={KIND_META[ghost.kind].icon} size={14} color={color} />
      </View>
      <Text style={[styles.palTitle, { color: colors.text }]}>{KIND_LABELS[ghost.kind]}</Text>
    </View>
  );
}

type PaletteDrag = {
  start(kind: StepKind, x: number, y: number): void;
  move(kind: StepKind, x: number, y: number): void;
  end(kind: StepKind, x: number, y: number): void;
  tap(kind: StepKind): void;
};

function PaletteBlock({ kind, compact, drag }: { kind: StepKind; compact: boolean; drag: PaletteDrag }) {
  const { colors } = useTheme();
  const meta = KIND_META[kind];
  const color = meta.color(colors);
  // In the bottom strip a sideways swipe scrolls the strip; pulling up drags the block out.
  const dragged = useRef(0);
  const pan = usePanGesture({
    runOnJS: true,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    // (No object spread here: the worklets Babel plugin rejects it in gesture configs.)
    activeOffsetY: compact ? [-10, 10] : undefined,
    failOffsetX: compact ? [-14, 14] : undefined,
    minDistance: compact ? undefined : 4,
    onActivate: (e) => drag.start(kind, e.absoluteX, e.absoluteY),
    onUpdate: (e) => drag.move(kind, e.absoluteX, e.absoluteY),
    onDeactivate: (e) => {
      dragged.current = Date.now();
      drag.end(kind, e.absoluteX, e.absoluteY);
    },
  });
  return (
    <GestureDetector gesture={pan}>
      <View collapsable={false}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Add ${KIND_LABELS[kind]} block`}
          accessibilityHint="Drag onto the canvas, or tap to add it in the middle"
          onPress={() => Date.now() - dragged.current > 300 && drag.tap(kind)}
          style={({ hovered, pressed }: Hover) => [
            compact ? styles.palChip : styles.palItem,
            { borderColor: hovered ? tint(color, 0.7) : colors.border, backgroundColor: pressed ? colors.surfaceHover : colors.background },
            Platform.OS === 'web' && ({ cursor: 'grab', userSelect: 'none' } as object),
          ]}
        >
          <View style={[styles.palIcon, { backgroundColor: tint(color, 0.16) }]}>
            <Feather name={meta.icon} size={14} color={color} />
          </View>
          <View style={styles.palText}>
            <Text numberOfLines={1} style={[styles.palTitle, { color: colors.text }]}>
              {kind === 'javascript' && compact ? 'JS' : KIND_LABELS[kind]}
            </Text>
            {!compact && (
              <Text numberOfLines={1} style={[styles.palSub, { color: colors.textTertiary }]}>
                {BLOCK_BLURBS[kind]}
              </Text>
            )}
          </View>
        </Pressable>
      </View>
    </GestureDetector>
  );
}

// ── Click-to-edit text ──────────────────────────────────────────────────────

function InlineEdit({
  value,
  placeholder,
  label,
  prefix,
  mono,
  startEditing,
  textStyle,
  onChange,
}: {
  value: string;
  placeholder: string;
  label: string;
  prefix?: string;
  mono?: boolean;
  startEditing?: boolean;
  textStyle: object | object[];
  onChange(v: string): void;
}) {
  const { colors } = useTheme();
  const [editing, setEditing] = useState(!!startEditing);
  const style = [textStyle, mono && { fontFamily: fonts.mono }];
  if (editing) {
    return (
      <View style={styles.inlineRow}>
        {!!prefix && <Text style={[style, { color: colors.textTertiary }]}>{prefix}</Text>}
        <TextInput
          autoFocus
          value={value}
          onChangeText={onChange}
          onBlur={() => setEditing(false)}
          onSubmitEditing={() => setEditing(false)}
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          accessibilityLabel={label}
          autoCapitalize={mono ? 'none' : 'sentences'}
          autoCorrect={!mono}
          style={[style, styles.inlineInput, { color: colors.text, borderBottomColor: colors.accent }, Platform.OS === 'web' && ({ outlineStyle: 'none' } as object)]}
        />
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value || 'not set'}. Click to edit`}
      onPress={() => setEditing(true)}
      style={({ hovered }: Hover) => [styles.inlineRow, styles.inlineIdle, hovered && { backgroundColor: colors.surfaceHover }]}
    >
      {({ hovered }: Hover) => (
        <>
          <Text numberOfLines={1} style={[{ color: colors.text }, style, !value && { color: colors.textTertiary }]}>
            {prefix}
            {value || placeholder}
          </Text>
          <Feather name="edit-2" size={12} color={colors.textTertiary} style={{ opacity: hovered ? 1 : 0 }} />
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  topbar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, zIndex: 5 },
  iconBtn: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  titles: { flex: 1, minWidth: 0 },
  name: { fontSize: 17, fontWeight: '700', letterSpacing: -0.2 },
  slugRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  slug: { fontSize: 12.5 },
  slugHint: { fontSize: 11.5, flexShrink: 1 },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0, alignSelf: 'flex-start', maxWidth: '100%' },
  inlineIdle: { borderRadius: 6, paddingHorizontal: 4, marginLeft: -4 },
  inlineInput: { borderBottomWidth: 1.5, paddingVertical: 0, minWidth: 160, flexShrink: 1 },
  project: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, height: 34, maxWidth: 200 },
  projectText: { fontSize: 13, fontWeight: '500', flexShrink: 1 },

  confirm: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  confirmText: { flex: 1, minWidth: 180, fontSize: 13.5 },

  main: { flex: 1, flexDirection: 'row', minHeight: 0 },
  sidebar: { width: 196, borderRightWidth: StyleSheet.hairlineWidth, paddingTop: 14 },
  sideTitle: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', paddingHorizontal: 14, marginBottom: 8 },
  sideList: { paddingHorizontal: 10, gap: 6, paddingBottom: 10 },
  sideHint: { fontSize: 11.5, lineHeight: 16, padding: 14, paddingTop: 6 },

  palItem: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, paddingHorizontal: 8, height: 50 },
  palChip: { flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 999, paddingLeft: 5, paddingRight: 12, height: 40 },
  palIcon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  palText: { flexShrink: 1, minWidth: 0 },
  palTitle: { fontSize: 13.5, fontWeight: '600' },
  palSub: { fontSize: 11, marginTop: 1 },

  canvasWrap: { flex: 1, minWidth: 0 },
  crumbs: { position: 'absolute', top: 12, left: 12, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 10, paddingHorizontal: 4, height: 34, maxWidth: '80%' },
  crumbPart: { flexDirection: 'row', alignItems: 'center', minWidth: 0, flexShrink: 1 },
  crumb: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 6, height: 30, minWidth: 0, flexShrink: 1 },
  crumbText: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
  caution: { position: 'absolute', left: 14, maxWidth: 420, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7 },
  cautionText: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  help: { position: 'absolute', top: 12, right: 12, width: 320, maxWidth: '90%', borderWidth: 1, borderRadius: 14, padding: 14, gap: 8, zIndex: 30 },
  helpHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  helpTitle: { fontSize: 14, fontWeight: '600' },
  helpText: { fontSize: 12.5, lineHeight: 19 },
  mono: { fontFamily: fonts.mono, fontSize: 12 },
  strip: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 10 },
  stripList: { paddingHorizontal: 12, gap: 8 },

  ghost: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderRadius: 12, paddingHorizontal: 8, height: 44, width: 150, opacity: 0.92, zIndex: 100 },
});
