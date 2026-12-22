import Feather from '@expo/vector-icons/Feather';
import { memo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { fonts, useTheme } from '@/lib/theme';
import type { FlowInput, FlowStep, Values } from '@/lib/workflows/types';
import { KIND_META, RunToneIcon, runToneColor } from '../bits';
import { KIND_LABELS, RUN_TONE_LABELS, callText, conditionText, type RunTone } from '../model';
import { tint } from '../ui';
import { useCalledName } from './calls';
import { BRANCH_ROW, BRANCH_Y, HEADER_H, NODE_W, PORT_Y, START_W, type Point } from './layout';

/**
 * The studio's blocks for looking rather than editing: the same size, ports and wires, holding what
 * each step is told to do and, in a run, how it is going and what came of it.
 */

export type BlockState = {
  tone: RunTone;
  /** Beside the status: how long it took, or how many times it ran. */
  note?: string;
  /** What its agent is doing now, or how much it did. */
  activity?: string;
  /** Its agent waits on the user. */
  asking?: boolean;
  output?: string;
};

function shadow(): object {
  return Platform.OS === 'web' ? { boxShadow: '0 1px 2px rgba(0,0,0,0.06), 0 6px 18px rgba(0,0,0,0.07)' } : { elevation: 2 };
}

function Port({ x, y, color }: { x: number; y: number; color: string }) {
  const { colors } = useTheme();
  return <View pointerEvents="none" style={[styles.port, { left: x - 6, top: y - 6, borderColor: color, backgroundColor: colors.surface }]} />;
}

function Well({ label, children, mono, lines }: { label: string; children: string; mono?: boolean; lines?: number }) {
  const { colors } = useTheme();
  return (
    <View style={styles.wellWrap}>
      <Text style={[styles.label, { color: colors.textTertiary }]}>{label}</Text>
      <View style={[styles.well, { backgroundColor: colors.background, borderColor: colors.border }]}>
        <Text numberOfLines={lines} style={[styles.wellText, { color: children ? colors.text : colors.textTertiary }, mono && styles.mono]}>
          {children || 'Nothing set'}
        </Text>
      </View>
    </View>
  );
}

export const ViewBlock = memo(function ViewBlock({
  step,
  origin,
  state,
  onOpen,
  onOpenLoop,
  onMeasure,
}: {
  step: FlowStep;
  origin: Point;
  state?: BlockState;
  /** Opens what the step did. Without it a tap shows the block's text in full. */
  onOpen?: (id: string) => void;
  onOpenLoop: (id: string) => void;
  onMeasure: (id: string, h: number) => void;
}) {
  const { colors } = useTheme();
  const [full, setFull] = useState(false);
  const called = useCalledName(step.call?.workflow);
  const meta = KIND_META[step.kind];
  const color = meta.color(colors);
  const title = step.title || KIND_LABELS[step.kind];
  const text = step.text?.trim() ?? '';
  const script = step.kind === 'shell' || step.kind === 'python' || step.kind === 'javascript';
  const tone = state?.asking ? colors.findCurrent : state ? runToneColor(state.tone, colors) : colors.border;
  const lit = state && state.tone !== 'skipped' && state.tone !== 'idle';
  const inside = step.loop?.graph.steps.length ?? 0;
  const status = state?.asking ? 'Needs you' : state ? RUN_TONE_LABELS[state.tone] : '';
  return (
    <View
      onLayout={(e: LayoutChangeEvent) => onMeasure(step.id, e.nativeEvent.layout.height)}
      style={[
        styles.block,
        { left: (step.x ?? 0) - origin.x, top: (step.y ?? 0) - origin.y, width: NODE_W, backgroundColor: colors.surface, borderColor: lit ? tone : colors.border },
        shadow(),
        state?.tone === 'skipped' && { opacity: 0.6 },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[title, KIND_LABELS[step.kind], status].filter(Boolean).join(', ')}
        accessibilityHint={onOpen ? 'Shows what this step did' : 'Shows its text in full'}
        onPress={() => (onOpen ? onOpen(step.id) : setFull(!full))}
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.press, hovered && { backgroundColor: tint(colors.surfaceHover, 0.5) }]}
      >
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <View style={[styles.iconTile, { backgroundColor: tint(color, 0.16) }]}>
            <Feather name={meta.icon} size={15} color={color} />
          </View>
          <View style={styles.titleWrap}>
            <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
              {title}
            </Text>
            <Text numberOfLines={1} style={[styles.caption, { color: colors.textTertiary }]}>
              {step.model ? `${KIND_LABELS[step.kind]} · ${step.model}` : KIND_LABELS[step.kind]}
            </Text>
          </View>
          {!!state && (
            <View style={[styles.status, { backgroundColor: tint(tone, 0.14) }]}>
              {state.asking ? (
                <Feather name="help-circle" size={12} color={tone} />
              ) : state.tone === 'running' ? (
                <ActivityIndicator size={10} color={tone} />
              ) : (
                <RunToneIcon tone={state.tone} size={12} />
              )}
              <Text style={[styles.statusText, { color: tone }]}>{state.asking ? status : (state.note ?? status)}</Text>
            </View>
          )}
        </View>
        {step.kind === 'condition' && (
          <View style={styles.branches}>
            {(['true', 'false'] as const).map((b) => {
              const taken = state?.tone === 'done' && state.output?.trim() === b;
              const c = b === 'true' ? colors.success : colors.danger;
              return (
                <View key={b} style={styles.branchRow}>
                  {taken && <Feather name="check" size={12} color={c} />}
                  <Text style={[styles.branchText, { color: c, opacity: state?.tone === 'done' && !taken ? 0.4 : 1 }]}>{b === 'true' ? 'If true' : 'If false'}</Text>
                </View>
              );
            })}
          </View>
        )}
        <View style={styles.body}>
          {step.kind === 'agent' && (
            <Well label="Prompt" lines={full ? undefined : 5}>
              {text}
            </Well>
          )}
          {script && (
            <Well label="Script" mono lines={full ? undefined : 6}>
              {text}
            </Well>
          )}
          {step.kind === 'condition' && !!step.condition && (
            <Well label="Check" mono>
              {conditionText(step.condition)}
            </Well>
          )}
          {step.kind === 'workflow' && !!step.call && (
            <>
              <Well label="Runs">{called}</Well>
              {!!callText(step.call) && (
                <Well label="With" lines={full ? undefined : 4}>
                  {callText(step.call)}
                </Well>
              )}
            </>
          )}
          {step.kind === 'join' && <Text style={[styles.note, { color: colors.textSecondary }]}>Waits for every step wired into it, then carries on.</Text>}
          {step.kind === 'loop' && !!step.loop && (
            <Well label={`Up to ${step.loop.limit}×`} mono={!!step.loop.items}>
              {step.loop.items?.trim() ? `For each of ${step.loop.items.trim()}` : 'Repeats its steps'}
            </Well>
          )}
          {!!state?.activity && (
            <Text numberOfLines={2} style={[styles.note, { color: state.asking ? tone : colors.textSecondary }]}>
              {state.activity}
            </Text>
          )}
          {!!state?.output && step.kind !== 'condition' && (
            <Well label={state.tone === 'error' ? 'What went wrong' : 'Output'} mono={script} lines={3}>
              {state.output.slice(0, 400)}
            </Well>
          )}
        </View>
      </Pressable>
      {step.kind === 'loop' && inside > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open the steps inside ${title}`}
          onPress={() => onOpenLoop(step.id)}
          style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => [
            styles.openLoop,
            { borderColor: colors.border, backgroundColor: hovered || pressed ? colors.surfaceHover : colors.background },
          ]}
        >
          <Feather name="layers" size={14} color={color} />
          <Text style={[styles.openLoopText, { color: colors.text }]}>{`${inside} step${inside === 1 ? '' : 's'} inside`}</Text>
          <Feather name="arrow-right" size={14} color={colors.textTertiary} />
        </Pressable>
      )}
      <Port x={0} y={PORT_Y} color={colors.textTertiary} />
      {step.kind === 'condition' ? (
        <>
          <Port x={NODE_W - 3} y={BRANCH_Y.true} color={colors.success} />
          <Port x={NODE_W - 3} y={BRANCH_Y.false} color={colors.danger} />
        </>
      ) : (
        <Port x={NODE_W - 3} y={PORT_Y} color={color} />
      )}
    </View>
  );
});

/** Where the run starts: its inputs, with the values this run was given. */
export function ViewStart({ at, inputs, values, inLoop, onMeasure }: { at: Point; inputs: FlowInput[]; values?: Values; inLoop: boolean; onMeasure: (h: number) => void }) {
  const { colors } = useTheme();
  const rows: ReactNode[] = inputs.map((i) => {
    const value = values ? values[i.name] : i.default;
    return (
      <View key={i.name} style={styles.input}>
        <Text numberOfLines={1} style={[styles.inputName, { color: colors.textSecondary }]}>
          {i.label || i.name}
          {i.required ? ' *' : ''}
        </Text>
        <Text numberOfLines={2} style={[styles.inputValue, { color: value ? colors.text : colors.textTertiary }]}>
          {value || (values ? 'empty' : 'asked when it runs')}
        </Text>
      </View>
    );
  });
  return (
    <View
      onLayout={(e: LayoutChangeEvent) => onMeasure(e.nativeEvent.layout.height)}
      style={[styles.block, { left: at.x, top: at.y, width: START_W, backgroundColor: colors.surface, borderColor: colors.border }, shadow()]}
    >
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={[styles.iconTile, { backgroundColor: tint(colors.success, 0.16) }]}>
          <Feather name={inLoop ? 'repeat' : 'play'} size={15} color={colors.success} />
        </View>
        <View style={styles.titleWrap}>
          <Text style={[styles.title, { color: colors.text }]}>{inLoop ? 'Each pass' : 'Start'}</Text>
        </View>
      </View>
      <View style={styles.body}>
        {inLoop ? (
          <Text style={[styles.note, { color: colors.textSecondary }]}>These steps run once for each pass of the loop.</Text>
        ) : rows.length ? (
          rows
        ) : (
          <Text style={[styles.note, { color: colors.textSecondary }]}>No inputs.</Text>
        )}
      </View>
      <Port x={START_W - 3} y={PORT_Y} color={colors.success} />
    </View>
  );
}

const styles = StyleSheet.create({
  block: { position: 'absolute', borderRadius: 14, borderWidth: 1.5 },
  press: { borderRadius: 12 },
  header: { height: HEADER_H, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  iconTile: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  titleWrap: { flex: 1, minWidth: 0, justifyContent: 'center' },
  title: { fontSize: 13.5, fontWeight: '600' },
  caption: { fontSize: 11, marginTop: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 7, height: 22 },
  statusText: { fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums'] },
  branches: { paddingTop: 6 },
  branchRow: { height: BRANCH_ROW, flexDirection: 'row', gap: 4, alignItems: 'center', justifyContent: 'flex-end', paddingRight: 16 },
  branchText: { fontSize: 11.5, fontWeight: '700' },
  body: { padding: 12, paddingTop: 10, gap: 8 },
  wellWrap: { gap: 4 },
  label: { fontSize: 11, fontWeight: '600' },
  well: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 7 },
  wellText: { fontSize: 12.5, lineHeight: 18 },
  mono: { fontFamily: fonts.mono, fontSize: 12 },
  note: { fontSize: 12.5, lineHeight: 18 },
  openLoop: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 9, paddingHorizontal: 10, height: 36, marginHorizontal: 12, marginBottom: 12 },
  openLoopText: { flex: 1, fontSize: 13, fontWeight: '500' },
  port: { position: 'absolute', width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  input: { gap: 1 },
  inputName: { fontSize: 11, fontWeight: '600' },
  inputValue: { fontSize: 12.5, lineHeight: 18 },
});
