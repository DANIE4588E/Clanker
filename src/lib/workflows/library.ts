import { engineSync } from '@/platform/link';
import { useFlowHistory, useWorkflows } from '@/store/workflows';
import { useProjects } from '@/store/projects';
import { selfDeviceId } from '@/store/devices';
import { sha256Hex } from '../remote/signing';
import { projectHost } from '../devices/owner';
import { MAX_EXECUTIONS, executions, validateGraph } from './graph';
import { checkNames } from './inputs';
import type { FlowGraph, FlowStep, Workflow } from './types';

export function target(projectId?: string) {
  if (!projectId) return 'Chat workspace';
  const project = useProjects.getState().projects[projectId];
  if (!project) throw Error('The target project no longer exists.');
  const host = projectHost(project);
  const folder = project.folders?.[selfDeviceId()];
  if ((host && host !== selfDeviceId()) || (!folder && Object.values(project.folders ?? {}).some(Boolean)))
    throw Error('Open this workflow on the computer that owns this project folder.');
  return folder || project.name;
}

export function revision(w: Workflow, projectId?: string) {
  const { updatedAt: _, ...definition } = w;
  // Agent edits and sync can reorder object fields. Array order (including positional inputs) matters.
  return sha256Hex(
    JSON.stringify([selfDeviceId(), projectId, target(projectId), definition], (k, v) => {
      if (k === 'x' || k === 'y') return undefined;
      return v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((key) => [key, v[key]]),
          )
        : v;
    }),
  );
}

/** How deep workflows may start one another. */
const MAX_CALL_DEPTH = 5;

/** The workflows a step of `from` may start: global ones and its own project's. */
const callable = (w: Workflow | undefined, from: Pick<Workflow, 'projectId'>) => !!w && (!w.projectId || w.projectId === from.projectId);

function* callSteps(graph: FlowGraph): Generator<FlowStep> {
  for (const step of graph.steps) {
    if (step.kind === 'workflow') yield step;
    if (step.kind === 'loop' && step.loop) yield* callSteps(step.loop.graph);
  }
}

/**
 * Every workflow this one's steps start, and theirs in turn. Throws when one is missing or isn't given
 * what it needs, or when they go in a circle, too deep, or add up to too many steps.
 */
export function nestedFlows(w: Workflow): Workflow[] {
  const { workflows } = useWorkflows.getState();
  const heights = new Map<string, number>();
  const visit = (owner: Workflow, path: Workflow[]): number => {
    let height = 0;
    for (const step of callSteps(owner)) {
      const id = step.call?.workflow ?? '';
      const at = path.findIndex((p) => p.id === id);
      if (at !== -1) throw Error(`Workflows can't start each other in a circle: ${[...path.slice(at), path[at]].map((p) => p.name).join(' → ')}.`);
      const next = workflows[id];
      if (!callable(next, owner))
        throw Error(`"${step.title}" in ${owner.name} runs a workflow that isn't available here. Choose a global one or one from the same project.`);
      const given = step.call?.inputs ?? {};
      for (const name of Object.keys(given))
        if (name !== 'prompt' && !next.inputs.some((i) => i.name === name)) throw Error(`"${step.title}" in ${owner.name} fills in "${name}", which /${next.slug} doesn't ask for.`);
      for (const i of next.inputs)
        if (i.required && !i.default?.trim() && !given[i.name]?.trim()) throw Error(`"${step.title}" in ${owner.name} needs a value for ${i.label || i.name}, which /${next.slug} requires.`);
      const below = heights.get(id) ?? visit(next, [...path, next]);
      heights.set(id, below);
      height = Math.max(height, below + 1);
    }
    return height;
  };
  if (visit(w, [w]) > MAX_CALL_DEPTH) throw Error(`Workflows can start one another ${MAX_CALL_DEPTH} levels deep at most.`);
  if (heights.size && executions(w, 1, (id) => workflows[id]) > MAX_EXECUTIONS)
    throw Error(`With the workflows it starts, this could run more than ${MAX_EXECUTIONS} steps. Narrow a loop's limit.`);
  return [...heights.keys()].map((id) => workflows[id]);
}

/** Those of them this device hasn't approved, for a run in `projectId`. */
export const unapproved = (w: Workflow, projectId?: string) =>
  nestedFlows(w).filter((n) => !useFlowHistory.getState().trusted[revision(n, projectId)]);

/** Calls written with a workflow's slash command, as agents may, hold its id from here on. */
function withCallIds<G extends FlowGraph>(graph: G, from: Workflow): G {
  const all = useWorkflows.getState().workflows;
  return {
    ...graph,
    steps: graph.steps.map((step) => {
      if (step.loop) return { ...step, loop: { ...step.loop, graph: withCallIds(step.loop.graph, from) } };
      if (!step.call || all[step.call.workflow] || step.call.workflow === from.id) return step;
      const slug = step.call.workflow.replace(/^\//, '');
      const id = slug === from.slug ? from.id : Object.values(all).find((w) => w.slug === slug && callable(w, from))?.id;
      return id ? { ...step, call: { ...step.call, workflow: id } } : step;
    }),
  };
}

export const saveWorkflow = engineSync('flow.save', (given: Workflow) => {
  checkNames(given);
  target(given.projectId);
  validateGraph(given);
  const w = withCallIds(given, given);
  nestedFlows(w);
  const store = useWorkflows.getState();
  if (store.workflows[w.id] && store.workflows[w.id].updatedAt !== w.updatedAt)
    throw Error('This workflow changed. Reopen it before saving.');
  if (
    Object.values(store.workflows).some(
      (other) => other.id !== w.id && other.slug === w.slug && (!w.projectId || !other.projectId || other.projectId === w.projectId),
    )
  )
    throw Error(`/${w.slug} already exists. Choose another command.`);
  const saved = { ...w, updatedAt: Date.now() };
  store.put(saved);
  return saved;
});
