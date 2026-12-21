import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { fonts, useTheme } from '@/lib/theme';
import type { FlowRun } from '@/lib/workflows/types';
import { GraphCanvas, type CanvasHandle, type CanvasStatus } from './GraphCanvas';
import { IconBtn, RunToneIcon, runToneColor } from './bits';
import { RUN_TONE_LABELS, displayPositions, formatDuration, latestLog, type RunTone } from './model';

/**
 * The read-only twin of the editor graph: the same cards and wires, coloured by how the run is
 * going. Tapping a card shows that step's latest attempt below the graph. It takes the run's
 * workflow snapshot, not the live one, so it keeps drawing the shape the run started with.
 */

const RUN_STATUS_META: Record<FlowRun['status'], { label: string; tone: RunTone }> = {
  review: { label: 'Waiting for input', tone: 'idle' },
  running: { label: 'Running', tone: 'running' },
  done: { label: 'Done', tone: 'done' },
  error: { label: 'Failed', tone: 'error' },
  stopped: { label: 'Stopped', tone: 'stopped' },
  interrupted: { label: 'Interrupted', tone: 'stopped' },
};

/** `hideStatus` leaves the run's status chip out, for a page that already shows it in its header. */
export function RunGraph({ run, hideStatus }: { run: FlowRun; hideStatus?: boolean }) {
  const { colors } = useTheme();
  const positions = useMemo(() => displayPositions(run.workflow), [run.workflow]);
  const canvasRef = useRef<CanvasHandle | null>(null);

  const statuses = useMemo(() => {
    const map = new Map<string, CanvasStatus>();
    for (const step of run.workflow.steps) {
      const mine = run.logs.filter((l) => l.key === step.id);
      if (!mine.length) continue;
      const last = latestLog(mine, step.id)!;
      const tone = (last.status === 'running' ? 'running' : last.status) as RunTone;
      const note = mine.length > 1 ? `×${mine.length}` : last.endedAt ? formatDuration(last.endedAt - last.startedAt) : undefined;
      map.set(step.id, { tone, note });
    }
    return map;
  }, [run.workflow, run.logs]);

  const [openId, setOpenId] = useState<string | null>(null);
  const openLog = openId
    ? latestLog(
        run.logs.filter((l) => l.key === openId),
        openId,
      )
    : null;
  const openStep = openId ? run.workflow.steps.find((s) => s.id === openId) : null;

  const meta = RUN_STATUS_META[run.status];
  const finished = run.logs.filter((l) => l.key === l.stepId && l.status !== 'running').length;
  const elapsed = run.endedAt != null ? formatDuration(run.endedAt - run.startedAt) : null;

  return (
    <View style={styles.root}>
      <View style={styles.head}>
        {!hideStatus && (
          <View style={[styles.statusChip, { borderColor: runToneColor(meta.tone, colors) }]}>
            <RunToneIcon tone={meta.tone} size={13} />
            <Text style={[styles.statusText, { color: runToneColor(meta.tone, colors) }]}>{meta.label}</Text>
          </View>
        )}
        <Text style={[styles.headText, { color: colors.textTertiary }]}>
          {finished}/{run.workflow.steps.length} steps{elapsed ? ` · ${elapsed}` : ''}
        </Text>
        <View style={styles.spacer} />
        <IconBtn icon={{ feather: 'minus' }} label="Zoom out" onPress={() => canvasRef.current?.zoomBy(1 / 1.25)} size={28} />
        <IconBtn icon={{ feather: 'maximize' }} label="Fit graph" onPress={() => canvasRef.current?.fit()} size={28} />
        <IconBtn icon={{ feather: 'plus' }} label="Zoom in" onPress={() => canvasRef.current?.zoomBy(1.25)} size={28} />
      </View>

      <GraphCanvas
        graph={run.workflow}
        positions={positions}
        height={360}
        readOnly
        statuses={statuses}
        selectedId={openId}
        emptyHint="This workflow had no steps."
        onSelect={(id) => setOpenId((cur) => (cur === id ? null : id))}
        onBackground={() => setOpenId(null)}
        handleRef={canvasRef}
      />

      {openStep && (
        <View style={[styles.detail, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={styles.detailHead}>
            <RunToneIcon tone={(openLog?.status ?? 'idle') as RunTone} />
            <Text numberOfLines={1} style={[styles.detailTitle, { color: colors.text }]}>
              {openStep.title || openStep.kind}
            </Text>
            {!!openLog && (
              <Text style={[styles.detailMeta, { color: colors.textTertiary }]}>
                {RUN_TONE_LABELS[(openLog.status ?? 'idle') as RunTone]}
                {openLog.endedAt ? ` · ${formatDuration(openLog.endedAt - openLog.startedAt)}` : ''}
                {openLog.exitCode !== undefined ? ` · exit ${openLog.exitCode}` : ''}
              </Text>
            )}
          </View>
          {!openLog && <Text style={[styles.detailBody, { color: colors.textTertiary }]}>Hasn’t run yet.</Text>}
          {!!openLog?.output && (
            <ScrollView style={styles.output} nestedScrollEnabled>
              <Text selectable style={[styles.outputText, { color: colors.textSecondary, fontFamily: fonts.mono }]}>
                {openLog.output}
              </Text>
            </ScrollView>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusText: { fontSize: 12.5, fontWeight: '600' },
  headText: { fontSize: 12.5, fontVariant: ['tabular-nums'] },
  spacer: { flex: 1 },
  error: { fontSize: 13, lineHeight: 18 },

  detail: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  detailHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  detailTitle: { fontSize: 14.5, fontWeight: '600', flex: 1 },
  detailMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  detailBody: { fontSize: 13, lineHeight: 18 },
  output: { maxHeight: 180 },
  outputText: { fontSize: 12.5, lineHeight: 18 },
});
