import Feather from '@expo/vector-icons/Feather';
import { useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import { stepPath, type RunAsk } from '@/lib/workflows/asks';
import type { FlowRun, StepAgent, StepLog, Workflow } from '@/lib/workflows/types';
import { callsOf, currentStep } from '../Subagents';
import { formatDuration, latestLog, type RunTone } from './model';
import { graphAt, withLayout } from './studio/layout';
import { StudioCanvas, type StudioHandle } from './studio/StudioCanvas';
import type { BlockState } from './studio/ViewBlocks';

/**
 * A workflow as the studio draws it, for looking at: every block with its prompt, script or check,
 * and loops that open onto their own steps. Given a run it draws the snapshot that run started with,
 * coloured by how each step is going; tapping a block opens what it did.
 */

const nothing = () => {};

/** What an agent is doing, or how much it did. */
export function agentActivity(agent: StepAgent | undefined): string {
  if (!agent) return '';
  if (agent.run.status === 'queued') return 'Waiting for a free slot…';
  if (agent.run.status === 'running') return currentStep(agent.run);
  const calls = callsOf(agent.run);
  return calls ? `${calls} tool call${calls === 1 ? '' : 's'}` : '';
}

export function RunGraph({
  workflow,
  run,
  agents,
  asks,
  onOpen,
}: {
  workflow: Workflow;
  run?: FlowRun;
  agents?: Record<string, StepAgent>;
  /** Questions the run waits on (see useRunAsks). */
  asks?: RunAsk[];
  /** Opens a step by its log's key. */
  onOpen?: (key: string) => void;
}) {
  const { colors } = useTheme();
  const [path, setPath] = useState<string[]>([]);
  const handle = useRef<StudioHandle | null>(null);
  const graph = useMemo(() => withLayout(graphAt(workflow, path) ?? workflow), [workflow, path]);

  // The newest attempt at each step on show; inside a loop, that is its latest turn.
  const newest = useMemo(() => {
    const map = new Map<string, { log: StepLog; times: number }>();
    if (!run) return map;
    const place = [...path, ''].join('/');
    for (const step of graph.steps) {
      const mine = run.logs.filter((l) => l.stepId === step.id && stepPath(l.key).join('/') === place + step.id);
      const log = latestLog(mine, step.id);
      if (log) map.set(step.id, { log, times: mine.length });
    }
    return map;
  }, [run, graph, path]);

  const states = useMemo(() => {
    const asking = (asks ?? []).map((a) => a.at);
    return new Map(
      [...newest].map(([id, { log, times }]): [string, BlockState] => [
        id,
        {
          tone: log.status as RunTone,
          note: times > 1 ? `×${times}` : log.endedAt && log.status === 'done' ? formatDuration(log.endedAt - log.startedAt) : undefined,
          activity: agentActivity(agents?.[log.key]),
          // A loop is waiting when a step in it is.
          asking: asking.some((k) => k === log.key || k.startsWith(`${log.key}/`)),
          output: log.output,
        },
      ]),
    );
  }, [newest, agents, asks]);

  const focus = [...states].find(([, st]) => st.asking || st.tone === 'running' || st.tone === 'error')?.[0];
  const crumbs = path.map((_, i) => graphAt(workflow, path.slice(0, i))?.steps.find((s) => s.id === path[i])?.title || 'Loop');

  return (
    <View style={[styles.frame, { borderColor: colors.border }]}>
      <StudioCanvas
        key={path.join('/')}
        graph={graph}
        inputs={workflow.inputs}
        inLoop={path.length > 0}
        onGraph={nothing}
        onInputs={nothing}
        onOpenLoop={(id) => setPath([...path, id])}
        handleRef={handle}
        viewing={{
          values: run?.inputs,
          states,
          focus,
          onOpen: run && onOpen ? (id) => newest.has(id) && onOpen(newest.get(id)!.log.key) : undefined,
        }}
      />
      {path.length > 0 && (
        <View style={[styles.crumbs, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          {[workflow.name || 'Workflow', ...crumbs].map((title, i) => (
            <Pressable key={i} accessibilityRole="button" accessibilityLabel={`Show ${title}`} onPress={() => setPath(path.slice(0, i))} style={styles.crumb}>
              <Feather name={i ? 'chevron-right' : 'arrow-left'} size={13} color={colors.textTertiary} />
              <Text numberOfLines={1} style={[styles.crumbText, { color: i === path.length ? colors.text : colors.textSecondary }]}>
                {title}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { height: 480, borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  crumbs: { position: 'absolute', top: 10, left: 10, maxWidth: '90%', flexDirection: 'row', borderWidth: 1, borderRadius: 10, paddingHorizontal: 4 },
  crumb: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 34, paddingHorizontal: 5, flexShrink: 1 },
  crumbText: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
});
