import type { FlowEdge, FlowGraph, FlowInput, FlowStep, StepKind, StepLog } from '@/lib/workflows/types';

/**
 * Pure helpers for the workflow editor: ids, geometry, graph edits and validation.
 * Nothing here imports React Native, so the rules can be reasoned about (and tested) on their own.
 */

// ── Identity ────────────────────────────────────────────────────────────────

/** Step ids land inside `{{steps.id.output}}` tokens, so they stay short and token-safe. */
export function stepId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ── Geometry ────────────────────────────────────────────────────────────────

/** Every card is drawn at the same fixed size on the canvas so edges can anchor to its sides. */
export const CARD_W = 208;
export const CARD_H = 76;
/** Gap between a card's right edge and the next layer's left edge, and between rows. */
export const H_GAP = 84;
export const V_GAP = 26;
/** Breathing room the fit-to-view leaves around the drawn graph. */
export const FIT_PAD = 28;

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 2.2;

export type Point = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

// ── Steps ───────────────────────────────────────────────────────────────────

export const STEP_KINDS: StepKind[] = ['agent', 'shell', 'python', 'javascript', 'condition', 'join', 'loop', 'workflow'];

/** Kinds that run code or tools which can touch files on disk. */
const WRITE_KINDS: StepKind[] = ['agent', 'shell', 'python', 'javascript', 'workflow'];

export function newStep(kind: StepKind, index: number): FlowStep {
  const base: FlowStep = { id: stepId(), title: `${KIND_LABELS[kind]} ${index}`, kind };
  if (kind === 'condition') base.condition = { left: '', op: 'set' };
  if (kind === 'loop') base.loop = { limit: 3, graph: { steps: [], edges: [] } };
  if (kind === 'workflow') base.call = { workflow: '' };
  return base;
}

export const KIND_LABELS: Record<StepKind, string> = {
  agent: 'Agent',
  shell: 'Shell',
  python: 'Python',
  javascript: 'JavaScript',
  condition: 'Condition',
  join: 'Join',
  loop: 'Loop',
  workflow: 'Workflow',
};

/** Where a step's edges leave and enter, in canvas coordinates. */
export function outPoint(p: Point): Point {
  return { x: p.x + CARD_W, y: p.y + CARD_H / 2 };
}
export function inPoint(p: Point): Point {
  return { x: p.x, y: p.y + CARD_H / 2 };
}

// ── Layout ──────────────────────────────────────────────────────────────────

/**
 * A left-to-right layered layout: each step goes one layer past its deepest input, the steps in a
 * layer spread downward in graph order, and shorter layers are centred against the tallest one.
 * Back edges (loops) don't stall it — layers are relaxed with a cap, then leftovers appended.
 */
export function autoLayout(steps: FlowStep[], edges: FlowEdge[]): Map<string, Point> {
  const order = steps.map((s) => s.id);
  const known = new Set(order);
  const preds = new Map<string, string[]>();
  for (const id of order) preds.set(id, []);
  for (const e of edges) {
    if (!known.has(e.from) || !known.has(e.to) || e.from === e.to) continue;
    preds.get(e.to)!.push(e.from);
  }

  const layer = new Map<string, number>();
  const cap = order.length;
  const visit = (id: string, depth: number): number => {
    const seen = layer.get(id);
    if (seen !== undefined) return seen;
    if (depth > cap) {
      layer.set(id, cap); // part of a cycle; park it at the end
      return cap;
    }
    let l = 0;
    for (const p of preds.get(id)!) l = Math.max(l, visit(p, depth + 1) + 1);
    l = Math.min(l, cap);
    layer.set(id, l);
    return l;
  };
  for (const id of order) visit(id, 0);

  const byLayer = new Map<number, string[]>();
  for (const id of order) {
    const l = layer.get(id) ?? 0;
    const list = byLayer.get(l);
    if (list) list.push(id);
    else byLayer.set(l, [id]);
  }

  const rows = Math.max(1, ...[...byLayer.values()].map((l) => l.length));
  const pos = new Map<string, Point>();
  const layers = [...byLayer.keys()].sort((a, b) => a - b);
  for (const l of layers) {
    const ids = byLayer.get(l)!;
    const drift = ((rows - ids.length) * (CARD_H + V_GAP)) / 2;
    ids.forEach((id, i) => pos.set(id, { x: l * (CARD_W + H_GAP), y: drift + i * (CARD_H + V_GAP) }));
  }
  return pos;
}

/** Positions to draw at: explicit x/y where set, the auto layout elsewhere. */
export function displayPositions(graph: FlowGraph): Map<string, Point> {
  const auto = autoLayout(graph.steps, graph.edges);
  const out = new Map<string, Point>();
  for (const s of graph.steps) {
    const hasXY = Number.isFinite(s.x) && Number.isFinite(s.y);
    out.set(s.id, hasXY ? { x: s.x!, y: s.y! } : auto.get(s.id) ?? { x: 0, y: 0 });
  }
  return out;
}

/** Where a step added now should land: below the drawn graph. */
export function freeSpot(positions: Map<string, Point>): Point {
  if (!positions.size) return { x: FIT_PAD, y: FIT_PAD };
  let maxX = -Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  positions.forEach((p) => {
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
    minX = Math.min(minX, p.x);
  });
  return { x: maxX === minX ? maxX + (CARD_W + H_GAP) : minX, y: maxY + CARD_H + V_GAP * 2 };
}

export function contentBounds(positions: Map<string, Point>): Box {
  if (!positions.size) return { x: 0, y: 0, w: CARD_W, h: CARD_H };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  positions.forEach((p) => {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + CARD_W);
    y1 = Math.max(y1, p.y + CARD_H);
  });
  return { x: x0 - FIT_PAD, y: y0 - FIT_PAD, w: x1 - x0 + FIT_PAD * 2, h: y1 - y0 + FIT_PAD * 2 };
}

/** The pan/zoom that centres the whole graph in a viewport. The layer draws at left/top
 *  `bounds.x/y` while children offset themselves back by the same amount, so the transform must
 *  re-add the origin: a content point `c` lands at `tx + scale * c`. */
export function fitView(bounds: Box, viewW: number, viewH: number): { tx: number; ty: number; scale: number } {
  if (viewW <= 0 || viewH <= 0) return { tx: FIT_PAD, ty: FIT_PAD, scale: 1 };
  const scale = clamp(Math.min(viewW / bounds.w, viewH / bounds.h), MIN_ZOOM, 1);
  return { scale, tx: (viewW - bounds.w * scale) / 2 - bounds.x * scale, ty: (viewH - bounds.h * scale) / 2 - bounds.y * scale };
}

/** Zoom by a factor, keeping the point (cx, cy) of the viewport under the cursor. */
export function zoomAround(view: { tx: number; ty: number; scale: number }, factor: number, cx: number, cy: number) {
  const scale = clamp(view.scale * factor, MIN_ZOOM, MAX_ZOOM);
  const k = scale / view.scale;
  return { scale, tx: cx - (cx - view.tx) * k, ty: cy - (cy - view.ty) * k };
}

// ── Edges ───────────────────────────────────────────────────────────────────

/** True when a path already runs from `to` back to `from`, so from→to would close a cycle. */
export function wouldCycle(edges: FlowEdge[], from: string, to: string): boolean {
  const out = new Map<string, string[]>();
  for (const e of edges) {
    const list = out.get(e.from);
    if (list) list.push(e.to);
    else out.set(e.from, [e.to]);
  }
  const seen = new Set<string>();
  const queue = [to];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === from) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const n of out.get(id) ?? []) queue.push(n);
  }
  return false;
}

/** The branch a new edge from a condition takes: the first of true/false that is still free. */
export function freeBranch(edges: FlowEdge[], from: string): 'true' | 'false' | null {
  if (!edges.some((e) => e.from === from && e.when === 'true')) return 'true';
  if (!edges.some((e) => e.from === from && e.when === 'false')) return 'false';
  return null;
}

export type ConnectResult = { ok: true; edges: FlowEdge[] } | { ok: false; reason: string };

/**
 * Connect one step to another. A condition keeps one edge per branch, so a second link onto a
 * taken branch moves it; plain steps fan out freely. Duplicate links and cycles are refused.
 */
export function connectSteps(graph: FlowGraph, from: string, to: string, when?: 'true' | 'false'): ConnectResult {
  if (from === to) return { ok: false, reason: 'A step cannot connect to itself.' };
  const src = graph.steps.find((s) => s.id === from);
  if (!src) return { ok: false, reason: 'Pick a step to start from.' };
  const edges = graph.edges;

  if (src.kind === 'condition') {
    const branch = when ?? freeBranch(edges, from) ?? undefined;
    if (!branch) return { ok: false, reason: 'Both branches already lead somewhere — edit them on the edge labels.' };
    const taken = edges.find((e) => e.from === from && e.when === branch);
    if (taken) {
      if (taken.to === to) return { ok: false, reason: 'Already connected.' };
      if (wouldCycle(edges, from, to)) return { ok: false, reason: 'That would make a loop.' };
      return { ok: true, edges: edges.map((e) => (e === taken ? { ...e, to } : e)) };
    }
    if (wouldCycle(edges, from, to)) return { ok: false, reason: 'That would make a loop.' };
    return { ok: true, edges: [...edges, { from, to, when: branch }] };
  }

  if (edges.some((e) => e.from === from && e.to === to)) return { ok: false, reason: 'Already connected.' };
  if (wouldCycle(edges, from, to)) return { ok: false, reason: 'That would make a loop.' };
  return { ok: true, edges: [...edges, { from, to }] };
}

/** Steps in dependency order, with cycle leftovers appended in graph order. */
export function topoOrder(graph: FlowGraph): FlowStep[] {
  const indeg = new Map<string, number>();
  for (const s of graph.steps) indeg.set(s.id, 0);
  for (const e of graph.edges) {
    if (indeg.has(e.to) && e.from !== e.to) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const out = new Map<string, string[]>();
  for (const e of graph.edges) {
    const l = out.get(e.from);
    if (l) l.push(e.to);
    else out.set(e.from, [e.to]);
  }
  const rest = [...graph.steps];
  const done: FlowStep[] = [];
  while (rest.length) {
    const ready = rest.filter((s) => (indeg.get(s.id) ?? 0) === 0);
    const batch = ready.length ? ready : [rest[0]]; // break a cycle with the first left-over step
    for (const s of batch) {
      done.push(s);
      for (const n of out.get(s.id) ?? []) indeg.set(n, (indeg.get(n) ?? 0) - 1);
      rest.splice(rest.indexOf(s), 1);
    }
  }
  return done;
}

/**
 * Write steps nothing orders ahead of or behind each other: they could run side by side, so the
 * editor warns that they may write the same files at the same time.
 */
export function parallelWritePairs(graph: FlowGraph, cap = 4): [FlowStep, FlowStep][] {
  const writers = graph.steps.filter((s) => WRITE_KINDS.includes(s.kind));
  if (writers.length < 2) return [];
  const reachable = (from: string): Set<string> => {
    const out = new Map<string, string[]>();
    for (const e of graph.edges) {
      const l = out.get(e.from);
      if (l) l.push(e.to);
      else out.set(e.from, [e.to]);
    }
    const seen = new Set<string>();
    const queue = [...(out.get(from) ?? [])];
    while (queue.length) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const n of out.get(id) ?? []) queue.push(n);
    }
    return seen;
  };
  const pairs: [FlowStep, FlowStep][] = [];
  const reach = new Map<string, Set<string>>();
  for (let i = 0; i < writers.length && pairs.length < cap; i++) {
    for (let j = i + 1; j < writers.length && pairs.length < cap; j++) {
      const a = writers[i];
      const b = writers[j];
      const ra = reach.get(a.id) ?? reachable(a.id);
      reach.set(a.id, ra);
      const rb = reach.get(b.id) ?? reachable(b.id);
      reach.set(b.id, rb);
      if (!ra.has(b.id) && !rb.has(a.id)) pairs.push([a, b]);
    }
  }
  return pairs;
}

// ── Edge drawing ────────────────────────────────────────────────────────────

export type EdgeGeom = { d: string; mid: Point; tip: Point };

/** A horizontal cubic between two card sides with the arrowhead pulled up to the target's edge. */
export function edgeGeometry(from: Point, to: Point): EdgeGeom {
  const tipX = to.x;
  const endX = to.x - 9;
  const dx = Math.max(44, Math.abs(endX - from.x) * 0.45);
  const c1 = { x: from.x + dx, y: from.y };
  const c2 = { x: endX - dx, y: to.y };
  const mid = {
    x: (from.x + 3 * c1.x + 3 * c2.x + endX) / 8,
    y: (from.y + 3 * from.y + 3 * to.y + to.y) / 8,
  };
  return { d: `M ${from.x} ${from.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${endX} ${to.y}`, mid, tip: { x: tipX, y: to.y } };
}

// ── Values, tokens and hints ────────────────────────────────────────────────

export const COND_OPS: { value: NonNullable<FlowStep['condition']>['op']; label: string }[] = [
  { value: 'set', label: 'is set' },
  { value: 'equals', label: 'is' },
  { value: 'contains', label: 'contains' },
  { value: 'gt', label: '>' },
  { value: 'lt', label: '<' },
];

export function conditionText(c: NonNullable<FlowStep['condition']>): string {
  const op = COND_OPS.find((o) => o.value === c.op);
  const left = c.left.trim() || '…';
  if (c.op === 'set') return `${left} is set`;
  return `${left} ${op?.label ?? c.op} ${c.right?.trim() || '…'}`;
}

/** What a workflow step passes on, an input to a line. */
export const callText = (call: NonNullable<FlowStep['call']>) =>
  Object.entries(call.inputs ?? {})
    .filter(([, v]) => v.trim())
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');

/** A short summary line for a card or list row. */
export function stepDetail(step: FlowStep): string {
  switch (step.kind) {
    case 'agent':
      return (step.text ?? '').replace(/\s+/g, ' ').trim();
    case 'shell':
    case 'python':
    case 'javascript':
      return (step.text ?? '').split('\n').find((l) => l.trim())?.trim() ?? '';
    case 'condition':
      return step.condition ? conditionText(step.condition) : '';
    case 'join':
      return 'Waits for every branch leading in';
    case 'workflow':
      return step.call?.workflow ? 'Runs another workflow' : '';
    case 'loop': {
      const l = step.loop;
      if (!l) return '';
      return l.items?.trim() ? `Over ${l.items.trim()} · up to ${l.limit}×` : `Repeat up to ${l.limit}×`;
    }
  }
}

/** How a script reaches the run's data: `{{…}}` tokens are replaced before an agent prompt runs,
 *  while scripts get the live `workflow` object or its environment-variable twin. */
export const SCRIPT_HINTS: Partial<Record<StepKind, string>> = {
  python: 'Scripts get a workflow object: workflow["inputs"], workflow["steps"]["id"]["output"], workflow["loop"]["item"].',
  javascript: 'Scripts get a workflow object: workflow.inputs, workflow.steps["id"].output, workflow.loop.item.',
  shell: 'PowerShell: use $workflow. POSIX shells: the same data arrives as $WORKFLOW_JSON.',
};

export type RefTarget =
  | { scope: 'input'; name: string }
  | { scope: 'step'; id: string; field?: string; exitCode?: boolean }
  | { scope: 'loop'; prop: 'item' | 'index' };

export function refList(inputs: FlowInput[], steps: FlowStep[], inLoop: boolean): { group: string; items: { label: string; ref: RefTarget }[] }[] {
  const groups: { group: string; items: { label: string; ref: RefTarget }[] }[] = [];
  if (inputs.length) groups.push({ group: 'Inputs', items: inputs.map((i) => ({ label: i.label?.trim() || i.name || '?', ref: { scope: 'input' as const, name: i.name } })) });
  if (steps.length) {
    const items: { label: string; ref: RefTarget }[] = [];
    for (const s of steps) {
      const name = s.title || KIND_LABELS[s.kind];
      items.push({ label: name, ref: { scope: 'step', id: s.id } });
      items.push({ label: `${name} exit`, ref: { scope: 'step', id: s.id, exitCode: true } });
    }
    groups.push({ group: 'Steps', items });
  }
  if (inLoop) groups.push({ group: 'Loop', items: [{ label: 'item', ref: { scope: 'loop', prop: 'item' } }, { label: 'index', ref: { scope: 'loop', prop: 'index' } }] });
  return groups;
}

/** The text a reference chip inserts: how a script reads the value, and `{{...}}` everywhere else. */
export function tokenFor(kind: StepKind, ref: RefTarget): string {
  switch (ref.scope) {
    case 'input':
      if (kind === 'shell') return `$workflow.inputs.${ref.name}`;
      if (kind === 'python') return `workflow["inputs"]["${ref.name}"]`;
      if (kind === 'javascript') return `workflow.inputs["${ref.name}"]`;
      return `{{inputs.${ref.name}}}`;
    case 'step':
      if (ref.exitCode) {
        if (kind === 'shell') return `$workflow.steps.${ref.id}.exitCode`;
        if (kind === 'python') return `workflow["steps"]["${ref.id}"]["exitCode"]`;
        if (kind === 'javascript') return `workflow.steps["${ref.id}"].exitCode`;
        return `{{steps.${ref.id}.exitCode}}`;
      }
      if (kind === 'shell') return `$workflow.steps.${ref.id}.output`;
      if (kind === 'python') return `workflow["steps"]["${ref.id}"]["output"]`;
      if (kind === 'javascript') return `workflow.steps["${ref.id}"].output`;
      return ref.field ? `{{steps.${ref.id}.json.${ref.field}}}` : `{{steps.${ref.id}.output}}`;
    case 'loop':
      if (kind === 'shell') return `$workflow.loop.${ref.prop}`;
      if (kind === 'python') return `workflow["loop"]["${ref.prop}"]`;
      if (kind === 'javascript') return `workflow.loop.${ref.prop}`;
      return `{{loop.${ref.prop}}}`;
  }
}

/** Replace [start, end) of a text input's value with a token, clamped to the text. */
export function insertToken(text: string, sel: { start: number; end: number }, token: string): string {
  const start = clamp(Math.max(sel.start, 0), 0, text.length);
  const end = clamp(Math.max(sel.end, start), 0, text.length);
  return `${text.slice(0, start)}${token}${text.slice(end)}`;
}

/** Which field a chip writes into for each kind; null for kinds without a text field. */
export function chipField(kind: StepKind): 'text' | 'condition' | 'items' | null {
  if (kind === 'agent' || kind === 'shell' || kind === 'python' || kind === 'javascript') return 'text';
  if (kind === 'condition') return 'condition';
  if (kind === 'loop') return 'items';
  return null;
}

// ── Runs ────────────────────────────────────────────────────────────────────

export type RunTone = 'running' | 'done' | 'skipped' | 'error' | 'stopped' | 'idle';

export const RUN_TONE_LABELS: Record<RunTone, string> = {
  running: 'Running',
  done: 'Done',
  skipped: 'Skipped',
  error: 'Error',
  stopped: 'Stopped',
  idle: 'Waiting',
};

/** The newest attempt at a step, with loops keeping several; null before it has run. */
export function latestLog(logs: StepLog[], stepId: string): StepLog | null {
  let best: StepLog | null = null;
  for (const l of logs) {
    if (l.stepId !== stepId) continue;
    // Logs are in order, so of two started in the same millisecond the later is newer.
    if (!best || l.startedAt >= best.startedAt) best = l;
  }
  return best;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return '<1s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}
