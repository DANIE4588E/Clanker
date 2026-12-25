import Feather from '@expo/vector-icons/Feather';
import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type HostInstance, type LayoutChangeEvent, type TextInputProps } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import type { MenuAnchor, MenuItem } from '@/components/ContextMenu';
import { fonts, useTheme, type Colors } from '@/lib/theme';
import { useSettings } from '@/store/settings';
import type { FlowInput, FlowStep, StepKind } from '@/lib/workflows/types';
import { KIND_META } from '../bits';
import { COND_OPS, KIND_LABELS, insertToken, stepDetail, tokenFor, type RefTarget } from '../model';
import { tint } from '../ui';
import { useCallable, useCalledName } from './calls';
import { BRANCH_ROW, HEADER_H, NODE_W, PORT_Y, START, START_W, type Point } from './layout';

/**
 * The blocks on the studio canvas. Each block carries its own fields (a prompt, a script, a
 * check), so a workflow reads and edits in place. Blocks drag by their header; wires drag out of
 * the port on their right edge. Positions are graph coordinates: the canvas does the zooming.
 */

type IconName = keyof typeof Feather.glyphMap;
type Hover = { pressed: boolean; hovered?: boolean };

export type OpenMenu = (anchor: MenuAnchor, items: MenuItem[]) => void;
export type RefGroup = {
  group: string;
  items: { label: string; ref: RefTarget }[];
};

/** Measures a pressed control so a menu can open just under it. */
function anchorBelow(ref: { current: HostInstance | null }, done: (a: MenuAnchor) => void) {
  ref.current?.measureInWindow((x, y, _w, h) => done({ x, y: y + h + 2 }));
}

// ── Ports ───────────────────────────────────────────────────────────────────

type PortDrag = {
  onStart(from: string, when?: 'true' | 'false'): void;
  onMove(dx: number, dy: number): void;
  onEnd(): void;
  onTap(from: string, when?: 'true' | 'false'): void;
  /** Picks up the wire that ends at this block's input, to move it elsewhere or drop it. */
  onGrab(to: string): void;
};

/** The round handle a wire is dragged out of; a tap opens the block picker beside it. */
export const OutPort = memo(function OutPort({
  id,
  when,
  top,
  color,
  active,
  drag,
}: {
  id: string;
  when?: 'true' | 'false';
  top: number;
  color: string;
  active: boolean;
  drag: PortDrag;
}) {
  const { colors } = useTheme();
  // The click that ends a drag lands on the port too; it mustn't open the picker as well.
  const dragged = useRef(0);
  const pan = usePanGesture({
    runOnJS: true,
    minDistance: 3,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    onActivate: () => drag.onStart(id, when),
    onUpdate: (e) => drag.onMove(e.translationX, e.translationY),
    onDeactivate: () => {
      dragged.current = Date.now();
      drag.onEnd();
    },
  });
  return (
    <GestureDetector gesture={pan}>
      <View style={[styles.outPortHit, { top: top - 13 }]} collapsable={false}>
        <Pressable
          onPress={() => Date.now() - dragged.current > 300 && drag.onTap(id, when)}
          accessibilityRole="button"
          accessibilityLabel={when ? `Add a step on the ${when} branch` : 'Add the next step'}
          style={({ hovered }: Hover) => [
            styles.port,
            {
              borderColor: color,
              backgroundColor: active || hovered ? color : colors.surface,
            },
            hovered && styles.portHover,
          ]}
        />
      </View>
    </GestureDetector>
  );
});

/** The input on a block's left edge. Dragging it pulls the wire that ends here off the block:
 *  let go on another block to move the wire there, or on empty canvas to remove it. */
function InPort({ id, highlight, wired, drag }: { id: string; highlight: boolean; wired: boolean; drag: PortDrag }) {
  const { colors } = useTheme();
  const pan = usePanGesture({
    runOnJS: true,
    minDistance: 3,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    // Always on: grabbing takes the wire off this block, which turns `wired` off mid-drag, and
    // disabling the gesture then would cancel the drag. With nothing wired in, a grab does nothing.
    onActivate: () => drag.onGrab(id),
    onUpdate: (e) => drag.onMove(e.translationX, e.translationY),
    onDeactivate: () => drag.onEnd(),
  });
  return (
    <GestureDetector gesture={pan}>
      <View
        collapsable={false}
        accessibilityLabel={wired ? 'Input wire: drag it away to remove or move it' : 'Input'}
        style={[styles.inPortHit, wired && Platform.OS === 'web' && ({ cursor: 'grab' } as object)]}
      >
        <View
          pointerEvents="none"
          style={[styles.port, { borderColor: highlight ? colors.accent : colors.textTertiary, backgroundColor: highlight ? colors.accent : colors.surface }, highlight && styles.portHover]}
        />
      </View>
    </GestureDetector>
  );
}

// ── Fields ──────────────────────────────────────────────────────────────────

/** A text field inside a block: a quiet well that lights its border while it has focus. */
function BlockField({ mono, tall, style, ...rest }: TextInputProps & { mono?: boolean; tall?: number }) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      placeholderTextColor={colors.textTertiary}
      autoCapitalize={mono ? 'none' : rest.autoCapitalize}
      autoCorrect={mono ? false : rest.autoCorrect}
      {...rest}
      onFocus={(e) => {
        setFocused(true);
        rest.onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocused(false);
        rest.onBlur?.(e);
      }}
      multiline={!!tall}
      textAlignVertical={tall ? 'top' : 'center'}
      style={[
        styles.field,
        {
          color: colors.text,
          backgroundColor: colors.background,
          borderColor: focused ? colors.accent : colors.border,
        },
        tall ? { height: tall } : null,
        mono && { fontFamily: fonts.mono, fontSize: 12.5 },
        Platform.OS === 'web' && ({ outlineStyle: 'none' } as object),
        style,
      ]}
    />
  );
}

function FieldLabel({ children, right }: { children: string; right?: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.labelRow}>
      <Text style={[styles.label, { color: colors.textTertiary }]}>{children}</Text>
      {right}
    </View>
  );
}

/** A dropdown-looking button that opens a menu of choices under itself. */
function Select({
  value,
  placeholder,
  icon,
  label,
  items,
  openMenu,
  mono,
}: {
  value?: string;
  placeholder: string;
  icon?: IconName;
  label: string;
  items: () => MenuItem[];
  openMenu: OpenMenu;
  mono?: boolean;
}) {
  const { colors } = useTheme();
  const ref = useRef<HostInstance>(null);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => anchorBelow(ref, (a) => openMenu(a, items()))}
      style={({ hovered }: Hover) => [
        styles.select,
        {
          backgroundColor: colors.background,
          borderColor: hovered ? colors.textTertiary : colors.border,
        },
      ]}
    >
      {!!icon && <Feather name={icon} size={13} color={colors.textTertiary} />}
      <Text numberOfLines={1} style={[styles.selectText, { color: value ? colors.text : colors.textTertiary }, mono && !!value && { fontFamily: fonts.mono, fontSize: 12 }]}>
        {value || placeholder}
      </Text>
      <Feather name="chevron-down" size={14} color={colors.textTertiary} />
    </Pressable>
  );
}

/** The small `{ }` button that inserts a value from the run where the caret is. */
function InsertRef({ refs, kind, onInsert, openMenu }: { refs: RefGroup[]; kind: StepKind; onInsert(token: string): void; openMenu: OpenMenu }) {
  const { colors } = useTheme();
  const ref = useRef<HostInstance>(null);
  if (!refs.length) return null;
  const icon = (g: string): IconName => (g === 'Inputs' ? 'log-in' : g === 'Loop' ? 'repeat' : 'box');
  const items = (): MenuItem[] =>
    refs.flatMap((g, gi) =>
      g.items.map((it, i) => ({
        label: g.group === 'Inputs' ? `Input: ${it.label}` : g.group === 'Loop' ? `Loop ${it.label}` : it.label,
        icon: { feather: icon(g.group) },
        separated: gi > 0 && i === 0,
        onPress: () => onInsert(tokenFor(kind, it.ref)),
      }))
    );
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel="Insert a value from the run"
      onPress={() => anchorBelow(ref, (a) => openMenu(a, items()))}
      style={({ hovered }: Hover) => [styles.refBtn, { borderColor: colors.border }, hovered && { backgroundColor: colors.surfaceHover }]}
    >
      <Text style={[styles.refBtnText, { color: colors.textSecondary }]}>{'{ }'} value</Text>
    </Pressable>
  );
}

/** The models set up on this device, by the names a step's model setting accepts. */
function useModelKeys(): string[] {
  const endpoints = useSettings((s) => s.endpoints);
  return useMemo(() => {
    const all = endpoints.flatMap((e) => e.models.map((m) => ({ model: m, provider: e.name })));
    const count = new Map<string, number>();
    for (const c of all) count.set(c.model, (count.get(c.model) ?? 0) + 1);
    return all.map((c) => ((count.get(c.model) ?? 0) > 1 ? `${c.provider}/${c.model}` : c.model));
  }, [endpoints]);
}

// ── Block frame ─────────────────────────────────────────────────────────────

type DragHandlers = {
  onDragStart(id: string): void;
  onDragMove(id: string, dx: number, dy: number): void;
  onDragEnd(id: string): void;
};

function blockShadow(colors: Colors, selected: boolean): object {
  return Platform.OS === 'web'
    ? {
        boxShadow: selected ? `0 0 0 3px ${tint(colors.accent, 0.22)}, 0 8px 24px rgba(0,0,0,0.12)` : '0 1px 2px rgba(0,0,0,0.06), 0 6px 18px rgba(0,0,0,0.07)',
      }
    : { elevation: selected ? 6 : 2 };
}

/** The header strip: icon, title (tap again to rename) and the block's menu. Dragging it moves the block. */
function Header({
  id,
  icon,
  color,
  title,
  caption,
  captionColor,
  selected,
  editable,
  onSelect,
  onRename,
  menu,
  openMenu,
  collapsed,
  onToggle,
  drag,
}: {
  id: string;
  icon: IconName;
  color: string;
  title: string;
  caption: string;
  captionColor?: string;
  selected: boolean;
  editable: boolean;
  onSelect(): void;
  onRename?(title: string): void;
  menu?: () => MenuItem[];
  openMenu?: OpenMenu;
  collapsed: boolean;
  onToggle(): void;
  drag: DragHandlers;
}) {
  const { colors } = useTheme();
  const [editing, setEditing] = useState(false);
  const moved = useRef(0);
  const menuRef = useRef<HostInstance>(null);
  const pan = usePanGesture({
    runOnJS: true,
    minDistance: 4,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    onActivate: () => drag.onDragStart(id),
    onUpdate: (e) => drag.onDragMove(id, e.translationX, e.translationY),
    onDeactivate: () => {
      moved.current = Date.now();
      drag.onDragEnd(id);
    },
  });
  const press = () => {
    if (Date.now() - moved.current < 250) return; // the release of a drag, not a tap
    if (selected && editable && onRename) setEditing(true);
    else onSelect();
  };
  return (
    <GestureDetector gesture={pan}>
      <View style={[styles.header, { borderBottomColor: colors.border }, Platform.OS === 'web' && ({ cursor: 'grab', userSelect: 'none' } as object)]} collapsable={false}>
        <View style={[styles.iconTile, { backgroundColor: tint(color, 0.16) }]}>
          <Feather name={icon} size={15} color={color} />
        </View>
        {editing ? (
          <TextInput
            autoFocus
            value={title}
            onChangeText={(t) => onRename?.(t)}
            onBlur={() => setEditing(false)}
            onSubmitEditing={() => setEditing(false)}
            selectTextOnFocus
            accessibilityLabel="Step title"
            style={[styles.titleInput, { color: colors.text, borderColor: colors.accent }, Platform.OS === 'web' && ({ outlineStyle: 'none' } as object)]}
          />
        ) : (
          <Pressable
            onPress={press}
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${caption}`}
            accessibilityHint={editable ? 'Tap again to rename' : undefined}
            style={styles.titleWrap}
          >
            <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
              {title}
            </Text>
            <Text numberOfLines={1} style={[styles.caption, { color: captionColor ?? colors.textTertiary }]}>
              {caption}
            </Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={collapsed ? `Show ${title}'s details` : `Hide ${title}'s details`}
          accessibilityState={{ expanded: !collapsed }}
          hitSlop={6}
          onPress={onToggle}
          style={({ hovered, pressed }: Hover) => [styles.dots, (hovered || pressed) && { backgroundColor: colors.surfaceHover }]}
        >
          <Feather name={collapsed ? 'chevron-right' : 'chevron-down'} size={16} color={colors.textTertiary} />
        </Pressable>
        {!!menu && !!openMenu && <MenuDots menuRef={menuRef} items={menu} openMenu={openMenu} label={`Options for ${title}`} />}
      </View>
    </GestureDetector>
  );
}

function MenuDots({ menuRef, items, openMenu, label }: { menuRef: { current: HostInstance | null }; items: () => MenuItem[]; openMenu: OpenMenu; label: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      ref={menuRef}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={() => anchorBelow(menuRef, (a) => openMenu(a, items()))}
      style={({ hovered, pressed }: Hover) => [styles.dots, (hovered || pressed) && { backgroundColor: colors.surfaceHover }]}
    >
      <Feather name="more-horizontal" size={16} color={colors.textTertiary} />
    </Pressable>
  );
}

// ── Step block ──────────────────────────────────────────────────────────────

export type StepBlockProps = {
  step: FlowStep;
  /** The canvas layer's top-left in graph coordinates; blocks draw relative to it. */
  origin: Point;
  selected: boolean;
  dropTarget: boolean;
  /** Nothing leads into it, not even Start: it won't run until it's wired up. */
  idle: boolean;
  wiringFrom: string | null;
  refs: RefGroup[];
  onSelect(id: string): void;
  onPatch(id: string, p: Partial<FlowStep>): void;
  onMenu(id: string): MenuItem[];
  onOpenLoop(id: string): void;
  onMeasure(id: string, h: number): void;
  drag: DragHandlers;
  port: PortDrag;
  openMenu: OpenMenu;
};

/** Whether two versions of a step differ in nothing but where they sit. */
function sameButPlace(a: FlowStep, b: FlowStep): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof FlowStep)[]);
  for (const k of keys) if (k !== 'x' && k !== 'y' && a[k] !== b[k]) return false;
  return true;
}

/** Moving a block only redraws this frame; its fields are left alone (see StepBody). */
export const StepBlock = memo(function StepBlock(props: StepBlockProps) {
  const { step, origin, selected, dropTarget, onMeasure } = props;
  const { colors } = useTheme();
  const onLayout = useCallback((e: LayoutChangeEvent) => onMeasure(step.id, e.nativeEvent.layout.height), [onMeasure, step.id]);
  return (
    <View
      onLayout={onLayout}
      style={[
        styles.block,
        {
          left: (step.x ?? 0) - origin.x,
          top: (step.y ?? 0) - origin.y,
          width: NODE_W,
          backgroundColor: colors.surface,
          borderColor: dropTarget || selected ? colors.accent : colors.border,
        },
        blockShadow(colors, selected || dropTarget),
        { zIndex: selected ? 3 : 1 },
      ]}
    >
      <StepBody {...props} />
    </View>
  );
});

/** Everything inside a block. It takes the block's place in its props but must not draw from it. */
const StepBody = memo(function StepBody({
  step,
  selected,
  dropTarget,
  idle,
  wiringFrom,
  refs,
  onSelect,
  onPatch,
  onMenu,
  onOpenLoop,
  drag,
  port,
  openMenu,
}: StepBlockProps) {
  const { colors } = useTheme();
  const meta = KIND_META[step.kind];
  const color = meta.color(colors);
  const models = useModelKeys();
  // Where the caret last sat in the block's main field, so inserted values land there.
  const caret = useRef<{ start: number; end: number } | null>(null);
  const patch = useCallback((p: Partial<FlowStep>) => onPatch(step.id, p), [onPatch, step.id]);
  const select = useCallback(() => onSelect(step.id), [onSelect, step.id]);
  // Folded blocks show just their header and a one-line summary; wires and ports stay put.
  const [collapsed, setCollapsed] = useState(false);

  const insert = (field: 'text' | 'left' | 'items', token: string) => {
    const cur = field === 'text' ? (step.text ?? '') : field === 'left' ? (step.condition?.left ?? '') : (step.loop?.items ?? '');
    const sel = caret.current ?? { start: cur.length, end: cur.length };
    const next = insertToken(cur, sel, token);
    caret.current = {
      start: sel.start + token.length,
      end: sel.start + token.length,
    };
    if (field === 'text') patch({ text: next });
    else if (field === 'left' && step.condition) patch({ condition: { ...step.condition, left: next } });
    else if (field === 'items' && step.loop) patch({ loop: { ...step.loop, items: next } });
  };
  const track: TextInputProps['onSelectionChange'] = (e) => {
    caret.current = e.nativeEvent.selection;
  };

  const script = step.kind === 'shell' || step.kind === 'python' || step.kind === 'javascript';
  const called = useCalledName(step.call?.workflow);
  const detail = called || stepDetail(step);
  const summary = (
    <Text numberOfLines={1} style={[styles.summary, { color: detail ? colors.textSecondary : colors.textTertiary }, script && { fontFamily: fonts.mono, fontSize: 12 }]}>
      {detail || 'Not set up yet'}
      {step.kind === 'agent' && step.model ? `  ·  ${step.model}` : ''}
    </Text>
  );

  return (
    <>
      <Header
        id={step.id}
        icon={meta.icon}
        color={color}
        title={step.title || KIND_LABELS[step.kind]}
        caption={idle ? `${KIND_LABELS[step.kind]} · not connected` : KIND_LABELS[step.kind]}
        captionColor={idle ? colors.findCurrent : undefined}
        selected={selected}
        editable
        onSelect={select}
        onRename={(title) => patch({ title })}
        menu={() => onMenu(step.id)}
        openMenu={openMenu}
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        drag={drag}
      />
      <InPort id={step.id} highlight={dropTarget} wired={!idle} drag={port} />

      {step.kind === 'condition' && step.condition ? (
        <>
          <View style={styles.branches}>
            {(['true', 'false'] as const).map((b) => (
              <View key={b} style={styles.branchRow}>
                <Text style={[styles.branchText, { color: b === 'true' ? colors.success : colors.danger }]}>{b === 'true' ? 'If true' : 'If false'}</Text>
              </View>
            ))}
          </View>
          {collapsed ? (
            summary
          ) : (
            <View style={styles.body}>
              <FieldLabel right={<InsertRef refs={refs} kind={step.kind} openMenu={openMenu} onInsert={(t) => insert('left', t)} />}>Value</FieldLabel>
              <BlockField
                value={step.condition.left}
                onChangeText={(left) => patch({ condition: { ...step.condition!, left } })}
                onSelectionChange={track}
                placeholder="{{inputs.branch}}"
                mono
                accessibilityLabel="Value to test"
              />
              <Select
                label="Comparison"
                value={COND_OPS.find((o) => o.value === step.condition!.op)?.label}
                placeholder="is set"
                openMenu={openMenu}
                items={() =>
                  COND_OPS.map((o) => ({
                    label: o.label,
                    icon: { feather: 'chevrons-right' },
                    selected: o.value === step.condition!.op,
                    onPress: () => patch({ condition: { ...step.condition!, op: o.value } }),
                  }))
                }
              />
              {step.condition.op !== 'set' && (
                <BlockField
                  value={step.condition.right ?? ''}
                  onChangeText={(right) => patch({ condition: { ...step.condition!, right } })}
                  placeholder="Compare against"
                  accessibilityLabel="Compare against"
                />
              )}
            </View>
          )}
          <OutPort id={step.id} when="true" top={HEADER_H + 6 + BRANCH_ROW / 2} color={colors.success} active={wiringFrom === `${step.id}:true`} drag={port} />
          <OutPort id={step.id} when="false" top={HEADER_H + 6 + BRANCH_ROW * 1.5} color={colors.danger} active={wiringFrom === `${step.id}:false`} drag={port} />
        </>
      ) : (
        <>
          {collapsed ? (
            summary
          ) : (
            <View style={styles.body}>
              {step.kind === 'agent' && (
                <>
                  <FieldLabel right={<InsertRef refs={refs} kind={step.kind} openMenu={openMenu} onInsert={(t) => insert('text', t)} />}>Prompt</FieldLabel>
                  <BlockField
                    value={step.text ?? ''}
                    onChangeText={(text) => patch({ text })}
                    onSelectionChange={track}
                    tall={92}
                    placeholder="What should the agent do?"
                    accessibilityLabel="Prompt"
                  />
                  <FieldLabel>Model</FieldLabel>
                  <Select
                    label="Model"
                    icon="cpu"
                    value={step.model}
                    placeholder="Same as the run"
                    mono
                    openMenu={openMenu}
                    items={() => [
                      {
                        label: 'Same as the run',
                        icon: { feather: 'corner-down-right' },
                        selected: !step.model,
                        onPress: () => patch({ model: undefined }),
                      },
                      ...models.map((m, i) => ({
                        label: m,
                        icon: { feather: 'cpu' as const },
                        separated: i === 0,
                        selected: step.model === m,
                        onPress: () => patch({ model: m }),
                      })),
                    ]}
                  />
                </>
              )}
              {script && (
                <>
                  <FieldLabel right={<InsertRef refs={refs} kind={step.kind} openMenu={openMenu} onInsert={(t) => insert('text', t)} />}>Script</FieldLabel>
                  <BlockField
                    value={step.text ?? ''}
                    onChangeText={(text) => patch({ text })}
                    onSelectionChange={track}
                    tall={104}
                    mono
                    placeholder={step.kind === 'shell' ? 'Write-Host $workflow.inputs.name' : step.kind === 'python' ? 'print(workflow["inputs"])' : 'console.log(workflow.inputs)'}
                    accessibilityLabel="Script"
                  />
                </>
              )}
              {step.kind === 'workflow' && step.call && <CallFields call={step.call} refs={refs} onChange={(call) => patch({ call })} openMenu={openMenu} />}
              {step.kind === 'join' && <Text style={[styles.note, { color: colors.textSecondary }]}>Waits for every step wired into it, then carries on.</Text>}
              {step.kind === 'loop' && step.loop && (
                <>
                  <View style={styles.loopRow}>
                    <View style={styles.loopLimit}>
                      <FieldLabel>Up to</FieldLabel>
                      <LoopLimit key={step.loop.limit} limit={step.loop.limit} onCommit={(limit) => patch({ loop: { ...step.loop!, limit } })} />
                    </View>
                    <View style={styles.flex}>
                      <FieldLabel right={<InsertRef refs={refs} kind={step.kind} openMenu={openMenu} onInsert={(t) => insert('items', t)} />}>Over</FieldLabel>
                      <BlockField
                        value={step.loop.items ?? ''}
                        onChangeText={(items) => patch({ loop: { ...step.loop!, items } })}
                        onSelectionChange={track}
                        placeholder="JSON list (optional)"
                        mono
                        accessibilityLabel="Loop items"
                      />
                    </View>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Open the steps inside ${step.title || 'the loop'}`}
                    onPress={() => onOpenLoop(step.id)}
                    style={({ hovered, pressed }: Hover) => [
                      styles.openLoop,
                      {
                        borderColor: colors.border,
                        backgroundColor: hovered || pressed ? colors.surfaceHover : colors.background,
                      },
                    ]}
                  >
                    <Feather name="layers" size={14} color={color} />
                    <Text style={[styles.openLoopText, { color: colors.text }]}>
                      {step.loop.graph.steps.length ? `${step.loop.graph.steps.length} step${step.loop.graph.steps.length === 1 ? '' : 's'} inside` : 'Add steps inside'}
                    </Text>
                    <Feather name="arrow-right" size={14} color={colors.textTertiary} />
                  </Pressable>
                </>
              )}
            </View>
          )}
          <OutPort id={step.id} top={PORT_Y} color={color} active={wiringFrom === step.id} drag={port} />
        </>
      )}
    </>
  );
}, sameBody);

function sameBody(a: StepBlockProps, b: StepBlockProps): boolean {
  return (
    sameButPlace(a.step, b.step) &&
    a.selected === b.selected &&
    a.dropTarget === b.dropTarget &&
    a.idle === b.idle &&
    a.wiringFrom === b.wiringFrom &&
    a.refs === b.refs &&
    a.onSelect === b.onSelect &&
    a.onPatch === b.onPatch &&
    a.onMenu === b.onMenu &&
    a.onOpenLoop === b.onOpenLoop &&
    a.drag === b.drag &&
    a.port === b.port &&
    a.openMenu === b.openMenu
  );
}

/** Which workflow the step starts, and a field for each input it takes. */
function CallFields({ call, refs, onChange, openMenu }: { call: NonNullable<FlowStep['call']>; refs: RefGroup[]; onChange(call: NonNullable<FlowStep['call']>): void; openMenu: OpenMenu }) {
  const { colors } = useTheme();
  const flows = useCallable();
  const name = useCalledName(call.workflow);
  const flow = flows.find((w) => w.id === call.workflow);
  const given = call.inputs ?? {};
  const asked: FlowInput[] = flow ? [...flow.inputs, ...(flow.inputs.some((i) => i.name === 'prompt') ? [] : [{ name: 'prompt', label: 'Prompt' }])] : [];
  // One it no longer asks for stays on show, so it can be cleared.
  const rows = [...asked, ...Object.keys(given).filter((k) => !asked.some((i) => i.name === k)).map((k): FlowInput => ({ name: k, label: `${k} (no longer asked for)` }))];
  const set = (key: string, value: string) => {
    const { [key]: _, ...rest } = given;
    onChange({ ...call, inputs: value ? { ...rest, [key]: value } : rest });
  };
  return (
    <>
      <FieldLabel>Runs</FieldLabel>
      <Select
        label="Workflow to run"
        icon="activity"
        value={name}
        placeholder={flows.length ? 'Choose a workflow' : 'No other workflows here'}
        openMenu={openMenu}
        items={() => flows.map((w) => ({ label: w.name, icon: { feather: 'activity' as const }, selected: w.id === call.workflow, onPress: () => w.id !== call.workflow && onChange({ workflow: w.id }) }))}
      />
      {rows.map((i) => (
        <View key={i.name}>
          <FieldLabel right={<InsertRef refs={refs} kind="workflow" openMenu={openMenu} onInsert={(t) => set(i.name, (given[i.name] ?? '') + t)} />}>{`${i.label || i.name}${i.required ? ' *' : ''}`}</FieldLabel>
          <BlockField value={given[i.name] ?? ''} onChangeText={(v) => set(i.name, v)} placeholder={i.default || (i.required ? 'Required' : 'Optional')} accessibilityLabel={i.label || i.name} />
        </View>
      ))}
      <Text style={[styles.legend, { color: colors.textTertiary }]}>This step waits for it to finish.</Text>
    </>
  );
}

/** Remounted whenever the committed limit changes, so the raw text re-syncs without an effect. */
function LoopLimit({ limit, onCommit }: { limit: number; onCommit: (n: number) => void }) {
  const [raw, setRaw] = useState(String(limit));
  return (
    <BlockField
      value={raw}
      onChangeText={(t) => setRaw(t.replace(/[^0-9]/g, ''))}
      onBlur={() => {
        const n = Math.min(50, Math.max(1, parseInt(raw, 10) || limit || 1));
        setRaw(String(n));
        if (n !== limit) onCommit(n);
      }}
      keyboardType="number-pad"
      accessibilityLabel="Repeat limit, 1 to 50"
    />
  );
}

// ── Start block ─────────────────────────────────────────────────────────────

export const StartBlock = memo(function StartBlock({
  at,
  inputs,
  inLoop,
  selected,
  wiring,
  onInputs,
  onSelect,
  onMeasure,
  drag,
  port,
}: {
  at: Point;
  inputs: FlowInput[];
  inLoop: boolean;
  selected: boolean;
  wiring: boolean;
  onInputs(inputs: FlowInput[]): void;
  onSelect(): void;
  onMeasure(h: number): void;
  drag: DragHandlers;
  port: PortDrag;
}) {
  const { colors } = useTheme();
  const set = (i: number, p: Partial<FlowInput>) => onInputs(inputs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const dupes = new Set(inputs.filter((x, i) => x.name && inputs.findIndex((y) => y.name === x.name) !== i).map((x) => x.name));
  const [collapsed, setCollapsed] = useState(false);
  const named = inputs.filter((x) => x.name);

  return (
    <View
      onLayout={(e) => onMeasure(e.nativeEvent.layout.height)}
      style={[
        styles.block,
        {
          left: at.x,
          top: at.y,
          width: START_W,
          backgroundColor: colors.surface,
          borderColor: selected ? colors.accent : colors.border,
        },
        blockShadow(colors, selected),
      ]}
    >
      <Header
        id={START}
        icon={inLoop ? 'repeat' : 'play'}
        color={colors.success}
        title={inLoop ? 'Each pass' : 'Start'}
        caption={inLoop ? 'Runs once per item' : 'When the workflow runs'}
        selected={selected}
        editable={false}
        onSelect={onSelect}
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        drag={drag}
      />
      {collapsed ? (
        <Text
          numberOfLines={1}
          style={[
            styles.summary,
            {
              color: named.length ? colors.textSecondary : colors.textTertiary,
            },
          ]}
        >
          {inLoop ? 'loop.item, loop.index' : named.length ? named.map((x) => `${x.name}${x.required ? '*' : ''}`).join(', ') : 'No inputs'}
        </Text>
      ) : (
        <View style={styles.body}>
          {inLoop ? (
            <Text style={[styles.note, { color: colors.textSecondary }]}>
              Steps read the current item as <Text style={{ fontFamily: fonts.mono }}>loop.item</Text> and its place as <Text style={{ fontFamily: fonts.mono }}>loop.index</Text>.
            </Text>
          ) : (
            <>
              <FieldLabel>{inputs.length ? 'Inputs' : 'No inputs'}</FieldLabel>
              {inputs.map((inp, i) => (
                <InputRow key={i} input={inp} bad={!inp.name || dupes.has(inp.name)} onChange={(p) => set(i, p)} onRemove={() => onInputs(inputs.filter((_, j) => j !== i))} />
              ))}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Add input"
                onPress={() => onInputs([...inputs, { name: '' }])}
                style={({ hovered, pressed }: Hover) => [
                  styles.addInput,
                  { borderColor: colors.border },
                  (hovered || pressed) && {
                    backgroundColor: colors.surfaceHover,
                  },
                ]}
              >
                <Feather name="plus" size={14} color={colors.textSecondary} />
                <Text style={[styles.addInputText, { color: colors.textSecondary }]}>Add input</Text>
              </Pressable>
              {inputs.some((x) => x.required) && <Text style={[styles.legend, { color: colors.textTertiary }]}>* required: a run can’t start without it</Text>}
            </>
          )}
        </View>
      )}
      <OutPort id={START} top={PORT_Y} color={colors.success} active={wiring} drag={port} />
    </View>
  );
});

function InputRow({ input, bad, onChange, onRemove }: { input: FlowInput; bad: boolean; onChange(p: Partial<FlowInput>): void; onRemove(): void }) {
  const { colors } = useTheme();
  const name = input.name || 'input';
  return (
    <View style={styles.inputRow}>
      <BlockField
        value={input.name}
        onChangeText={(t) =>
          onChange({
            name: t.replace(/[^a-zA-Z0-9_]/g, '').replace(/^[^a-zA-Z]+/, ''),
          })
        }
        placeholder="name"
        mono
        accessibilityLabel="Input name"
        style={[styles.flex, bad ? { borderColor: colors.danger } : null]}
      />
      <BlockField
        value={input.default ?? ''}
        onChangeText={(t) => onChange({ default: t || undefined })}
        placeholder="default"
        accessibilityLabel={`Default for ${name}`}
        style={styles.flex}
      />
      <Pressable
        hitSlop={3}
        accessibilityRole="switch"
        accessibilityState={{ checked: !!input.required }}
        accessibilityLabel={`${name} is ${input.required ? 'required' : 'optional'}`}
        accessibilityHint="Toggles whether a run needs this input"
        onPress={() => onChange({ required: !input.required })}
        style={({ hovered }: Hover) => [
          styles.reqBtn,
          {
            borderColor: input.required ? colors.danger : colors.border,
            backgroundColor: input.required ? tint(colors.danger, 0.14) : hovered ? colors.surfaceHover : 'transparent',
          },
        ]}
      >
        <Text style={[styles.reqText, { color: input.required ? colors.danger : colors.textTertiary }]}>*</Text>
      </Pressable>
      <Pressable
        hitSlop={3}
        accessibilityRole="button"
        accessibilityLabel={`Remove ${name}`}
        onPress={onRemove}
        style={({ hovered }: Hover) => [styles.dots, hovered && { backgroundColor: tint(colors.danger, 0.12) }]}
      >
        {({ hovered }: Hover) => <Feather name="trash-2" size={14} color={hovered ? colors.danger : colors.textTertiary} />}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  block: { position: 'absolute', borderRadius: 14, borderWidth: 1.5 },
  header: {
    height: HEADER_H,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingLeft: 10,
    paddingRight: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconTile: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleWrap: { flex: 1, minWidth: 0, justifyContent: 'center' },
  title: { fontSize: 13.5, fontWeight: '600' },
  caption: {
    fontSize: 10.5,
    fontWeight: '600',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    marginTop: 1,
  },
  titleInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    fontWeight: '600',
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  dots: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },

  body: { padding: 12, paddingTop: 10, gap: 6 },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 22,
    marginTop: 2,
  },
  label: { fontSize: 11, fontWeight: '600', letterSpacing: 0.3 },
  field: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 7,
    fontSize: 13,
    lineHeight: 18,
  },
  note: { fontSize: 12.5, lineHeight: 18 },

  select: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 9,
    height: 34,
  },
  selectText: { flex: 1, fontSize: 13 },
  refBtn: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  refBtnText: { fontSize: 10.5, fontWeight: '600', fontFamily: fonts.mono },

  branches: { paddingTop: 6 },
  branchRow: {
    height: BRANCH_ROW,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingRight: 16,
  },
  branchText: { fontSize: 11.5, fontWeight: '700' },

  loopRow: { flexDirection: 'row', gap: 8 },
  loopLimit: { width: 64 },
  openLoop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    height: 36,
    marginTop: 4,
  },
  openLoopText: { flex: 1, fontSize: 13, fontWeight: '500' },

  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  reqBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reqText: { fontSize: 17, fontWeight: '700', lineHeight: 20, marginTop: 4 },
  legend: { fontSize: 11, marginTop: 2 },
  summary: { fontSize: 12.5, paddingHorizontal: 12, paddingVertical: 10 },
  addInput: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 9,
    height: 34,
    marginTop: 2,
  },
  addInputText: { fontSize: 12.5, fontWeight: '500' },

  outPortHit: {
    position: 'absolute',
    right: -13,
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 4,
  },
  port: { width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
  portHover: { transform: [{ scale: 1.25 }] },
  inPortHit: { position: 'absolute', left: -14, top: PORT_Y - 14, width: 28, height: 28, alignItems: 'center', justifyContent: 'center', zIndex: 4 },
});
