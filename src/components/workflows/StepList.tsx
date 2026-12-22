import Feather from '@expo/vector-icons/Feather';
import { StyleSheet, Text, View } from 'react-native';
import { fonts, useTheme } from '@/lib/theme';
import type { FlowGraph, FlowStep } from '@/lib/workflows/types';
import { KIND_META } from './bits';
import { KIND_LABELS, callText, conditionText, stepDetail, topoOrder } from './model';
import { useCalledName } from './studio/calls';
import { IconTile, Pill } from './ui';

/**
 * A read-only outline of a workflow's steps, top to bottom in the order they can run, joined by a
 * rail. `full` shows each command and prompt in full (for reviewing before trusting a workflow);
 * otherwise each step gets a one-line summary. Loops list their own steps indented under them.
 */
export function StepList({ graph, full, depth = 0 }: { graph: FlowGraph; full?: boolean; depth?: number }) {
  const { colors: c } = useTheme();
  const steps = topoOrder(graph);
  const byId = new Map(graph.steps.map((s) => [s.id, s]));
  if (!steps.length) {
    return <Text style={[styles.empty, { color: c.textTertiary }]}>{depth ? 'This loop has no steps.' : 'No steps yet.'}</Text>;
  }
  return (
    <View>
      {steps.map((step, i) => {
        const meta = KIND_META[step.kind];
        const color = meta.color(c);
        const last = i === steps.length - 1;
        const summary = step.call ? '' : stepDetail(step);
        const code = step.kind === 'shell' || step.kind === 'python' || step.kind === 'javascript';
        const body = step.kind === 'condition' && step.condition ? conditionText(step.condition) : step.text?.trim();
        const next = graph.edges.filter((e) => e.from === step.id);
        return (
          <View key={step.id} style={styles.item}>
            <View style={styles.rail}>
              <IconTile icon={meta.icon} color={color} size={depth ? 28 : 32} />
              {!last && <View style={[styles.line, { backgroundColor: c.border }]} />}
            </View>
            <View style={[styles.content, !last && { paddingBottom: 18 }]}>
              <View style={styles.head}>
                <Text numberOfLines={2} style={[styles.title, { color: c.text }]}>
                  {step.title || KIND_LABELS[step.kind]}
                </Text>
                <Pill text={KIND_LABELS[step.kind]} />
                {!!step.model && <Pill text={step.model} icon="cpu" />}
              </View>
              {full && !!body ? (
                <View style={[styles.code, { backgroundColor: c.codeBg, borderColor: c.border }]}>
                  <Text selectable style={[styles.codeText, { color: c.text }, (code || step.kind === 'condition') && { fontFamily: fonts.mono }]}>
                    {body}
                  </Text>
                </View>
              ) : (
                !!summary && (
                  <Text numberOfLines={2} style={[styles.summary, { color: c.textSecondary }, code && { fontFamily: fonts.mono, fontSize: 12.5 }]}>
                    {summary}
                  </Text>
                )
              )}
              {!!step.call && <Called call={step.call} />}
              {step.kind === 'loop' && !!step.loop && (
                <View style={[styles.loop, { borderColor: c.border }]}>
                  <Text style={[styles.loopHead, { color: c.textTertiary }]}>
                    {step.loop.items?.trim() ? `For each item in ${step.loop.items.trim()} · ` : ''}up to {step.loop.limit}×
                  </Text>
                  <StepList graph={step.loop.graph} full={full} depth={depth + 1} />
                </View>
              )}
              {next.length > 1 || next.some((e) => e.when) ? (
                <View style={styles.edges}>
                  {next.map((e, j) => (
                    <View key={j} style={styles.edge}>
                      <Feather name="corner-down-right" size={12} color={c.textTertiary} />
                      <Text numberOfLines={1} style={[styles.edgeText, { color: c.textTertiary }]}>
                        {e.when ? (
                          <Text style={{ color: e.when === 'true' ? c.success : c.danger, fontWeight: '600' }}>
                            {e.when === 'true' ? 'If true' : 'If false'}{' '}
                          </Text>
                        ) : null}
                        {byId.get(e.to)?.title || e.to}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** The workflow a step starts, and what it is given. */
function Called({ call }: { call: NonNullable<FlowStep['call']> }) {
  const { colors: c } = useTheme();
  const name = useCalledName(call.workflow);
  const given = callText(call);
  return (
    <Text selectable style={[styles.summary, { color: c.textSecondary }]}>
      {`Runs ${name || 'nothing yet'}${given ? `\n${given}` : ''}`}
    </Text>
  );
}

const styles = StyleSheet.create({
  empty: { fontSize: 13.5, paddingVertical: 4 },
  item: { flexDirection: 'row', gap: 12 },
  rail: { alignItems: 'center' },
  line: { width: 2, flex: 1, marginTop: 4, borderRadius: 1 },
  content: { flex: 1, minWidth: 0, gap: 6, paddingTop: 5 },
  head: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  title: { fontSize: 15, fontWeight: '600', flexShrink: 1, marginRight: 2 },
  summary: { fontSize: 13.5, lineHeight: 19 },
  code: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, padding: 10 },
  codeText: { fontSize: 12.5, lineHeight: 18 },
  loop: { borderLeftWidth: 2, paddingLeft: 12, marginTop: 4, gap: 10 },
  loopHead: { fontSize: 12, fontWeight: '600' },
  edges: { gap: 3 },
  edge: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  edgeText: { fontSize: 12.5, flexShrink: 1 },
});
