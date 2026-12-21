export type Values = Record<string, string>;
export interface FlowInput {
  name: string;
  label?: string;
  required?: boolean;
  default?: string;
}
export type StepKind = 'agent' | 'shell' | 'python' | 'javascript' | 'condition' | 'join' | 'loop';
export interface FlowStep {
  id: string;
  title: string;
  kind: StepKind;
  x?: number;
  y?: number;
  /** Set by the editor on a step with nothing leading into it that isn't wired from Start either:
   *  it doesn't run (it settles skipped), and neither does anything only it leads to. */
  detached?: boolean;
  /** Agent prompt with {{inputs.name}}, {{steps.id.output}}, {{steps.id.json.field}}, {{loop.item}}, {{loop.index}} or literal script with workflow data object. */
  text?: string;
  model?: string;
  condition?: { left: string; op: 'set' | 'equals' | 'contains' | 'gt' | 'lt'; right?: string };
  /** Repeat this nested graph sequentially, optionally over a JSON array; limit 1..50. */
  loop?: { limit: number; items?: string; graph: FlowGraph };
}
export interface FlowEdge {
  from: string;
  to: string;
  when?: 'true' | 'false';
}
export interface FlowGraph {
  steps: FlowStep[];
  edges: FlowEdge[];
}
export interface Workflow extends FlowGraph {
  id: string;
  name: string;
  slug: string;
  projectId?: string;
  inputs: FlowInput[];
  updatedAt: number;
}
export type Result = { output: string; json?: unknown; exitCode?: number };
export interface StepContext {
  inputs: Values;
  steps: Record<string, Result>;
  loop?: { item: unknown; index: number };
}
export interface StepLog extends Partial<Result> {
  key: string;
  stepId: string;
  title: string;
  status: 'running' | 'done' | 'skipped' | 'error' | 'stopped';
  startedAt: number;
  endedAt?: number;
}
export interface FlowRun {
  revision: string;
  workspace: string;
  model: string;
  endpointId: string;
  messageId?: string;
  linked?: boolean;
  trustOnly?: boolean;
  id: string;
  workflow: Workflow;
  chatId: string;
  projectId?: string;
  inputs: Values;
  device: string;
  status: 'review' | 'running' | 'done' | 'error' | 'stopped' | 'interrupted';
  error?: string;
  startedAt: number;
  endedAt?: number;
  logs: StepLog[];
}
export interface LaunchOptions {
  workflowId: string;
  inputs?: Values;
  chatId?: string;
  projectId?: string;
  scheduleId?: string;
  model?: { endpointId: string; model: string };
  unattended?: boolean;
}
