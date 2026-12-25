import type { FlowGraph, FlowStep, StepKind, Workflow } from '@/lib/workflows/types';
import { KIND_LABELS, STEP_KINDS } from '../model';

/**
 * Pure geometry and graph helpers for the workflow studio: the node-editor canvas where blocks
 * hold their own fields, wires leave from ports on their sides, and a Start block feeds every
 * step nothing else leads into. No React Native here, so it can be tested in plain Node.
 */

export type Point = { x: number; y: number };

/** Width of a step block, and of the Start block. */
export const NODE_W = 280;
export const START_W = 300;
/** The header strip every block has; the in-port and the main out-port sit on its middle. */
export const HEADER_H = 46;
export const PORT_Y = HEADER_H / 2;
/** A condition's true/false outputs are the two rows right under its header. */
export const BRANCH_ROW = 30;
export const BRANCH_Y = { true: HEADER_H + 6 + BRANCH_ROW / 2, false: HEADER_H + 6 + BRANCH_ROW * 1.5 } as const;

/** Horizontal room between layers, and vertical room between blocks in one layer. */
const COL_GAP = 130;
const ROW_GAP = 56;
/** The slot a wire passing through a column keeps clear, and the room around it. */
const LANE_H = 24;
const LANE_GAP = 18;

/** The id the Start block goes by in wires and drags. It is never stored in the workflow. */
export const START = '__start';

/** A block's height before it has been measured: what layout and hit-testing fall back on. */
export function estHeight(step: FlowStep): number {
  switch (step.kind) {
    case 'agent':
      return 250;
    case 'shell':
    case 'python':
    case 'javascript':
      return 196;
    case 'condition':
      // Its "compare against" field only shows for comparisons other than "is set".
      return step.condition?.op === 'set' ? 240 : 280;
    case 'join':
      return 96;
    case 'loop':
      return 226;
    case 'workflow':
      return 170 + Object.keys(step.call?.inputs ?? {}).length * 64;
  }
}

export function startHeight(inputs: number): number {
  return HEADER_H + 54 + inputs * 44;
}

// ── Ports ───────────────────────────────────────────────────────────────────

/** Where wires leave a block: the header's right edge, or a condition's true/false row. */
export function outPort(at: Point, kind: StepKind | 'start', when?: 'true' | 'false'): Point {
  const w = kind === 'start' ? START_W : NODE_W;
  const y = kind === 'condition' ? BRANCH_Y[when ?? 'true'] : PORT_Y;
  return { x: at.x + w, y: at.y + y };
}

export function inPort(at: Point): Point {
  return { x: at.x, y: at.y + PORT_Y };
}

/** A soft horizontal S-curve between two ports, with its midpoint for the wire's handle. */
export function wire(a: Point, b: Point): { d: string; mid: Point } {
  const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5);
  const c1 = { x: a.x + dx, y: a.y };
  const c2 = { x: b.x - dx, y: b.y };
  const mid = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 };
  return { d: `M ${a.x} ${a.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${b.x} ${b.y}`, mid };
}

export type Box = { x: number; y: number; w: number; h: number };

/** A point along the plain S-curve `wire(a, b)` draws, at t in [0, 1]. */
function onWire(a: Point, b: Point, t: number): Point {
  const dx = Math.max(60, Math.abs(b.x - a.x) * 0.5);
  const c1 = { x: a.x + dx, y: a.y };
  const c2 = { x: b.x - dx, y: b.y };
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
    y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y,
  };
}

/**
 * A wire that would run under blocks takes a lane instead: out of its port, along a clear height
 * past everything in the way, then into its target. Wires with nothing in the way stay plain curves.
 * `blocks` should leave out the wire's own two ends.
 */
export function routeWire(a: Point, b: Point, blocks: Box[]): { d: string } {
  const pad = 12;
  const hits = (p: Point) => blocks.some((o) => p.x > o.x - pad && p.x < o.x + o.w + pad && p.y > o.y - pad && p.y < o.y + o.h + pad);
  let blocked = false;
  for (let i = 1; i < 24 && !blocked; i++) blocked = hits(onWire(a, b, i / 24));
  if (!blocked || b.x - a.x < 160) return { d: wire(a, b).d };
  const between = blocks.filter((o) => o.x < b.x - 40 && o.x + o.w > a.x + 40);
  const clear = (y: number) => between.every((o) => y < o.y - 2 * pad || y > o.y + o.h + 2 * pad);
  const candidates = [a.y, b.y, ...between.flatMap((o) => [o.y - 3 * pad, o.y + o.h + 3 * pad])].filter(clear);
  if (!candidates.length) return { d: wire(a, b).d };
  const lane = candidates.sort((p, q) => Math.abs(p - a.y) + Math.abs(p - b.y) - (Math.abs(q - a.y) + Math.abs(q - b.y)))[0];
  // Long, soft S-bends rather than tight corners: each bend spreads over more ground the further
  // it climbs, but stays in the open space before the first block in its way (and after the last).
  const span = (dy: number) => Math.min(260, Math.max(70, Math.abs(dy) * 0.75));
  const inRange = (o: Box, y1: number, y2: number) => o.y - pad < Math.max(y1, y2) && o.y + o.h + pad > Math.min(y1, y2);
  const firstBlock = Math.min(b.x, ...between.filter((o) => inRange(o, a.y, lane)).map((o) => o.x));
  const lastBlock = Math.max(a.x, ...between.filter((o) => inRange(o, lane, b.y)).map((o) => o.x + o.w));
  const half = (b.x - a.x) / 2;
  const l1 = Math.max(40, Math.min(span(lane - a.y), firstBlock - a.x - pad, half));
  const l2 = Math.max(40, Math.min(span(b.y - lane), b.x - lastBlock - pad, half));
  const sBend = (x: number, y: number, len: number, toY: number) => `C ${x + len / 2} ${y} ${x + len / 2} ${toY} ${x + len} ${toY}`;
  // Out of the port and over to the lane, along it, then back into the target.
  return {
    d: `M ${a.x} ${a.y} ${sBend(a.x, a.y, l1, lane)} H ${b.x - l2} ${sBend(b.x - l2, lane, l2, b.y)}`,
  };
}

/** The box a wire's path fits in, from its points and curve handles (a curve never leaves those). */
export function pathBounds(d: string): { x0: number; y0: number; x1: number; y1: number } {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [, cmd, args] of d.matchAll(/([MCH])([^MCH]*)/g)) {
    const n = args.trim().split(/\s+/).map(Number);
    n.forEach((v, i) => {
      if (cmd === 'H' || i % 2 === 0) {
        b.x0 = Math.min(b.x0, v);
        b.x1 = Math.max(b.x1, v);
      } else {
        b.y0 = Math.min(b.y0, v);
        b.y1 = Math.max(b.y1, v);
      }
    });
  }
  return b;
}

// ── Layout ──────────────────────────────────────────────────────────────────

/** Steps nothing leads into: they run as soon as the workflow starts. */
export function rootIds(graph: FlowGraph): Set<string> {
  const led = new Set(graph.edges.map((e) => e.to));
  return new Set(graph.steps.filter((s) => !led.has(s.id)).map((s) => s.id));
}

/**
 * A left-to-right layered layout in the Sugiyama style, tuned so parallel branches read as lanes:
 *
 * 1. Layers: each step sits one column past its deepest input.
 * 2. Order: wires that skip columns get placeholder points in the columns between, then each column
 *    is sorted by where its neighbours sit (barycentres, swept back and forth), keeping the order
 *    with the fewest crossings. A condition's true branch sorts above its false one.
 * 3. Heights: each block lines its input up with the port that feeds it, so a chain runs straight
 *    across; blocks that would collide are pushed apart and the column re-centred on its inputs.
 *    Placeholders take a slot too, so a long wire gets a free lane instead of running under blocks.
 */
export function studioLayout(graph: FlowGraph, heights?: Map<string, number>): Map<string, Point> {
  const byId = new Map(graph.steps.map((s) => [s.id, s]));
  const ids = graph.steps.map((s) => s.id);
  const edges = graph.edges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
  const preds = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) preds.get(e.to)!.push(e.from);

  // 1. Layers (cycles, which validation refuses anyway, are cut off rather than looping).
  const layer = new Map<string, number>();
  const cap = ids.length;
  const visit = (id: string, depth: number): number => {
    const seen = layer.get(id);
    if (seen !== undefined) return seen;
    if (depth > cap) return 0;
    let l = 0;
    for (const q of preds.get(id)!) l = Math.max(l, visit(q, depth + 1) + 1);
    layer.set(id, l);
    return l;
  };
  for (const id of ids) visit(id, 0);

  // Nodes: the steps, plus a placeholder in every column a wire passes through.
  type Node = { id: string; layer: number; h: number; inY: number; dummy: boolean };
  type Link = { from: string; to: string; outY: number; bias: number };
  const nodes = new Map<string, Node>();
  for (const id of ids) nodes.set(id, { id, layer: layer.get(id)!, h: heights?.get(id) ?? estHeight(byId.get(id)!), inY: PORT_Y, dummy: false });
  const links: Link[] = [];
  const outY = (id: string, when?: 'true' | 'false') => (byId.get(id)?.kind === 'condition' ? BRANCH_Y[when ?? 'true'] : PORT_Y);
  edges.forEach((e, i) => {
    const bias = e.when === 'true' ? -0.3 : e.when === 'false' ? 0.3 : 0;
    let from = e.from;
    let y = outY(e.from, e.when);
    for (let l = layer.get(e.from)! + 1; l < layer.get(e.to)!; l++) {
      const d = `~${i}~${l}`;
      nodes.set(d, { id: d, layer: l, h: LANE_H, inY: LANE_H / 2, dummy: true });
      links.push({ from, to: d, outY: y, bias });
      from = d;
      y = LANE_H / 2;
    }
    links.push({ from, to: e.to, outY: y, bias: from === e.from ? bias : 0 });
  });

  const depth = Math.max(0, ...[...nodes.values()].map((n) => n.layer));
  let cols: string[][] = Array.from({ length: depth + 1 }, () => []);
  for (const n of nodes.values()) cols[n.layer].push(n.id);
  const incoming = new Map<string, Link[]>([...nodes.keys()].map((id) => [id, []]));
  const outgoing = new Map<string, Link[]>([...nodes.keys()].map((id) => [id, []]));
  for (const k of links) {
    incoming.get(k.to)!.push(k);
    outgoing.get(k.from)!.push(k);
  }

  // 2. Order within columns.
  const indexOf = (order: string[][]) => {
    const m = new Map<string, number>();
    for (const col of order) col.forEach((id, i) => m.set(id, i));
    return m;
  };
  const crossings = (order: string[][]) => {
    const at = indexOf(order);
    let n = 0;
    for (let l = 0; l < depth; l++) {
      const ls = links.filter((k) => nodes.get(k.from)!.layer === l);
      for (let i = 0; i < ls.length; i++) {
        for (let j = i + 1; j < ls.length; j++) {
          const a1 = at.get(ls[i].from)! + ls[i].bias * 0.1;
          const a2 = at.get(ls[j].from)! + ls[j].bias * 0.1;
          const b1 = at.get(ls[i].to)!;
          const b2 = at.get(ls[j].to)!;
          if ((a1 - a2) * (b1 - b2) < 0) n++;
        }
      }
    }
    return n;
  };
  const sweep = (order: string[][], down: boolean) => {
    const next = order.map((c) => [...c]);
    const range = down ? [...Array(depth).keys()].map((l) => l + 1) : [...Array(depth).keys()].reverse();
    for (const l of range) {
      const at = indexOf(next);
      const key = new Map<string, number>();
      next[l].forEach((id, i) => {
        const ks = down ? incoming.get(id)! : outgoing.get(id)!;
        key.set(id, ks.length ? ks.reduce((sum, k) => sum + at.get(down ? k.from : k.to)! + (down ? k.bias : -k.bias), 0) / ks.length : i);
      });
      next[l].sort((x, y) => key.get(x)! - key.get(y)!);
    }
    return next;
  };
  let best = cols;
  let bestCount = crossings(cols);
  for (let i = 0; i < 6 && bestCount > 0; i++) {
    cols = sweep(sweep(cols, true), false);
    const c = crossings(cols);
    if (c < bestCount) {
      best = cols;
      bestCount = c;
    }
  }
  cols = best;

  // 3. Heights, column by column. Each block wants its input level with the ports feeding it;
  // where a column can't give everyone that, the block with the longest run of steps after it (the
  // main line) gets its way and side branches make room (a weighted isotonic fit, pool-adjacent-
  // violators, over the order fixed above).
  const tail = new Map<string, number>();
  const tailOf = (id: string, guard = 0): number => {
    const seen = tail.get(id);
    if (seen !== undefined) return seen;
    if (guard > cap) return 0;
    const n = 1 + Math.max(0, ...edges.filter((e) => e.from === id).map((e) => tailOf(e.to, guard + 1)));
    tail.set(id, n);
    return n;
  };
  const weight = (n: Node) => (n.dummy ? 0.01 : Math.pow(10, Math.min(tailOf(n.id), 6)));
  const y = new Map<string, number>();
  const gapAfter = (a: Node, b: Node) => (a.dummy || b.dummy ? LANE_GAP : ROW_GAP);
  for (const col of cols) {
    const ns = col.map((id) => nodes.get(id)!);
    // Offsets turn "each block below the one before" into "z never decreases".
    const offset: number[] = [];
    ns.forEach((n, i) => offset.push(i ? offset[i - 1] + ns[i - 1].h + gapAfter(ns[i - 1], n) : 0));
    const target: number[] = [];
    const w: number[] = [];
    ns.forEach((n, i) => {
      const ks = incoming.get(n.id)!;
      if (ks.length) {
        target.push(ks.reduce((sum, k) => sum + y.get(k.from)! + k.outY, 0) / ks.length - n.inY - offset[i]);
        w.push(weight(n));
      } else {
        target.push(i ? target[i - 1] : 0);
        w.push(1e-6);
      }
    });
    const blocks: { v: number; w: number; n: number }[] = [];
    target.forEach((t, i) => {
      blocks.push({ v: t, w: w[i], n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].v > blocks[blocks.length - 1].v) {
        const b2 = blocks.pop()!;
        const b1 = blocks.pop()!;
        blocks.push({ v: (b1.v * b1.w + b2.v * b2.w) / (b1.w + b2.w), w: b1.w + b2.w, n: b1.n + b2.n });
      }
    });
    let i = 0;
    for (const blk of blocks) for (let k = 0; k < blk.n; k++, i++) y.set(ns[i].id, blk.v + offset[i]);
  }

  const top = Math.min(0, ...ids.map((id) => y.get(id)!));
  const out = new Map<string, Point>();
  // Start sits in its own column at x = 0, so steps begin one column over.
  for (const id of ids) out.set(id, { x: START_W + COL_GAP + layer.get(id)! * (NODE_W + COL_GAP), y: Math.round(y.get(id)! - top) });
  return out;
}

/** Where the Start block draws: a column left of the steps it feeds, level with the first of them. */
export function startSpot(graph: FlowGraph, positions: Map<string, Point>): Point {
  if (!graph.steps.length) return { x: 0, y: 0 };
  let minX = Infinity;
  for (const p of positions.values()) minX = Math.min(minX, p.x);
  const roots = rootIds(graph);
  let y = Infinity;
  for (const id of roots) y = Math.min(y, positions.get(id)?.y ?? Infinity);
  if (!Number.isFinite(y)) y = Math.min(...[...positions.values()].map((p) => p.y));
  return { x: minX - START_W - COL_GAP, y };
}

/** True when a block has no stored spot, or two blocks would be drawn on top of (or jammed
 *  against) each other, as the old editor's small cards are once drawn at block size. */
export function needsLayout(graph: FlowGraph): boolean {
  if (graph.steps.some((s) => !Number.isFinite(s.x) || !Number.isFinite(s.y))) return true;
  const room = 30;
  const boxes = graph.steps.map((s) => ({ x: s.x!, y: s.y!, w: NODE_W + room, h: estHeight(s) }));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return true;
    }
  }
  return false;
}

/** The stored positions, filled in from the layout when any are missing or overlap. */
export function withLayout<G extends FlowGraph>(graph: G): G {
  if (!graph.steps.length || !needsLayout(graph)) return graph;
  const laid = studioLayout(graph);
  return { ...graph, steps: graph.steps.map((s) => ({ ...s, ...laid.get(s.id) })) };
}

/** The block under a graph point, if any; later blocks draw on top, so they win. */
export function hitBlock(graph: FlowGraph, p: Point, heights: Map<string, number>, skip?: string): FlowStep | null {
  for (let i = graph.steps.length - 1; i >= 0; i--) {
    const s = graph.steps[i];
    if (s.id === skip || !Number.isFinite(s.x)) continue;
    const h = heights.get(s.id) ?? estHeight(s);
    if (p.x >= s.x! && p.x <= s.x! + NODE_W && p.y >= s.y! && p.y <= s.y! + h) return s;
  }
  return null;
}

// ── Picker ──────────────────────────────────────────────────────────────────

export const BLOCK_BLURBS: Record<StepKind, string> = {
  agent: 'Runs a prompt with tools',
  shell: 'PowerShell or POSIX script',
  python: 'Python script',
  javascript: 'JavaScript script',
  condition: 'Branch on true or false',
  join: 'Wait for branches to meet',
  loop: 'Repeat inner steps',
  workflow: 'Run another workflow',
};

/** Block kinds whose name or blurb holds every word typed, best matches (name prefix) first. */
export function filterKinds(query: string): StepKind[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...STEP_KINDS];
  const hay = (k: StepKind) => `${KIND_LABELS[k]} ${k} ${BLOCK_BLURBS[k]}`.toLowerCase();
  const hits = STEP_KINDS.filter((k) => words.every((w) => hay(k).includes(w)));
  const prefix = (k: StepKind) => (KIND_LABELS[k].toLowerCase().startsWith(words[0]) ? 0 : 1);
  return hits.sort((a, b) => prefix(a) - prefix(b));
}

/** A copy of a step under a fresh id; a loop's inner steps get fresh ids too, wires remapped. */
export function cloneStep(step: FlowStep, newId: () => string): FlowStep {
  const copy: FlowStep = { ...step, id: newId() };
  if (step.condition) copy.condition = { ...step.condition };
  if (step.call) copy.call = { ...step.call, ...(step.call.inputs ? { inputs: { ...step.call.inputs } } : {}) };
  if (step.loop) {
    const ids = new Map(step.loop.graph.steps.map((s) => [s.id, newId()]));
    copy.loop = {
      ...step.loop,
      graph: {
        steps: step.loop.graph.steps.map((s) => ({ ...cloneStep(s, newId), id: ids.get(s.id)! })),
        edges: step.loop.graph.edges.map((e) => ({ ...e, from: ids.get(e.from) ?? e.from, to: ids.get(e.to) ?? e.to })),
      },
    };
  }
  return copy;
}

/** A default title for a new block: its kind, numbered past the blocks of that kind already there. */
export function nextTitle(graph: FlowGraph, kind: StepKind): string {
  const base = KIND_LABELS[kind];
  const taken = new Set(graph.steps.map((s) => s.title));
  let n = graph.steps.filter((s) => s.kind === kind).length + 1;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

// ── Loop bodies ─────────────────────────────────────────────────────────────

/** The graph a breadcrumb path of loop step ids leads to; null once a step on it has gone. */
export function graphAt(root: FlowGraph, path: string[]): FlowGraph | null {
  let g: FlowGraph = root;
  for (const id of path) {
    const s = g.steps.find((x) => x.id === id);
    if (!s?.loop) return null;
    g = s.loop.graph;
  }
  return g;
}

/** A copy of the workflow with the graph at `path` replaced. */
export function replaceAt(root: Workflow, path: string[], next: FlowGraph): Workflow {
  const swap = (g: FlowGraph, rest: string[]): FlowGraph => {
    if (!rest.length) return { ...g, steps: next.steps, edges: next.edges };
    const [id, ...tail] = rest;
    return { ...g, steps: g.steps.map((s) => (s.id === id && s.loop ? { ...s, loop: { ...s.loop, graph: swap(s.loop.graph, tail) } } : s)) };
  };
  return swap(root, path) as Workflow;
}
