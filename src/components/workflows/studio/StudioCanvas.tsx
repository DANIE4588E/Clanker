import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type HostInstance, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, MouseButton, PointerType, usePanGesture, usePinchGesture } from 'react-native-gesture-handler';
import Svg, { Circle, Defs, Path, Pattern, Rect } from 'react-native-svg';
import { ContextMenu, type MenuAnchor, type MenuItem } from '@/components/ContextMenu';
import * as Haptics from '@/lib/haptics';
import { useTheme } from '@/lib/theme';
import type { FlowGraph, FlowInput, FlowStep, StepKind, Values } from '@/lib/workflows/types';
import { KIND_META } from '../bits';
import { tint } from '../ui';
import { KIND_LABELS, MAX_ZOOM, connectSteps, newStep, refList, stepId, wouldCycle, zoomAround } from '../model';
import { BlockPicker, PICKER_W, type Pick } from './BlockPicker';
import { StartBlock, StepBlock } from './Blocks';
import { ViewBlock, ViewStart, type BlockState } from './ViewBlocks';
import {
  NODE_W,
  PORT_Y,
  START,
  START_W,
  cloneStep,
  estHeight,
  hitBlock,
  inPort,
  nextTitle,
  outPort,
  rootIds,
  startHeight,
  startSpot,
  studioLayout,
  routeWire,
  wire,
  type Box,
  type Point,
} from './layout';

/**
 * The studio's canvas: an endless dotted sheet you pan (drag the background, scroll, or swipe) and
 * zoom (pinch, Ctrl+scroll, or the controls), holding the Start block and every step block. Wires
 * drag out of a block's right-hand port: drop one on a block to connect them, or on empty space
 * to pick the block to add there. The canvas edits only the graph it is given (one loop's body,
 * when the studio has stepped into a loop) and reports each change through `onGraph`.
 */

export type StudioHandle = {
  /** A palette block dropped at a window point: added there when the point is over the canvas. */
  dropBlock(kind: StepKind, absX: number, absY: number): boolean;
  /** A palette block tapped: added in the middle of the view. */
  addBlock(kind: StepKind): void;
  /** Re-reads where the canvas sits in the window, before a palette drag. */
  measure(): void;
  fit(): void;
  autoLayout(): void;
};

type View3 = { tx: number; ty: number; scale: number };
/** A wire being dragged: from a port (`a`) to the pointer (`b`). `grabbed` marks one pulled off the
 *  block it led into: let go on empty canvas and it's gone, on a block and it's moved there. */
type Wiring = { from: string; when?: 'true' | 'false'; a: Point; b: Point; b0: Point; target: string | null; grabbed?: boolean };
type Picker = { from: string; when?: 'true' | 'false'; at: Point };

const MIN_SCALE = 0.25;
const NONE: ReadonlySet<string> = new Set();
const GRID = 24;

type Props = {
  graph: FlowGraph;
  inputs: FlowInput[];
  inLoop: boolean;
  onGraph(g: FlowGraph): void;
  onInputs(inputs: FlowInput[]): void;
  onOpenLoop(id: string): void;
  handleRef: MutableRefObject<StudioHandle | null>;
  /** Room kept clear at the bottom (the palette strip on narrow screens). */
  bottomInset?: number;
  /** For looking only: blocks can't be moved or edited, and show how a run is going. */
  viewing?: { values?: Values; states?: ReadonlyMap<string, BlockState>; /** The block to open on, when they don't all fit. */ focus?: string; onOpen?: (id: string) => void };
};

/** Below this, a block's text is too small to read: a big graph opens on one block instead. */
const READABLE = 0.85;

export function StudioCanvas({ graph, inputs, inLoop, onGraph, onInputs, onOpenLoop, handleRef, bottomInset = 0, viewing }: Props) {
  const { colors } = useTheme();
  const readOnly = !!viewing;
  const [view, setView] = useState<View3>({ tx: 40, ty: 40, scale: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  // Blocks picked by a click or a selection box; a drag on any of them moves them all.
  const [selected, setSel] = useState<ReadonlySet<string>>(NONE);
  const setSelected = useCallback((id: string | null) => setSel(id ? new Set([id]) : NONE), []);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const bgMode = useRef<'pan' | 'box'>('pan');
  // The click that ends a background drag also reaches the sheet; it mustn't clear the selection.
  const bgDragged = useRef(0);
  const [wiring, setWiring] = useState<Wiring | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: MenuItem[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Start stays where it was put: it is placed left of the first steps once, then moves only when
  // dragged or when the layout is tidied.
  const [startPos, setStartPos] = useState<Point>(() => startSpot(graph, new Map(graph.steps.map((s) => [s.id, { x: s.x ?? 0, y: s.y ?? 0 }]))));
  const heights = useRef(new Map<string, number>());
  // The same heights as state, for drawing: wires route around blocks by their real size.
  const [measured, setMeasured] = useState<ReadonlyMap<string, number>>(new Map());
  const measure1 = useCallback((id: string, h: number) => {
    heights.current.set(id, h);
    setMeasured((m) => (m.get(id) === h ? m : new Map(m).set(id, h)));
  }, []);
  const vpRef = useRef<HostInstance>(null);
  const vpWin = useRef({ x: 0, y: 0 });
  /** Set once you pan or zoom: from then on the view is yours and isn't refitted. */
  const touched = useRef(false);
  const dragBase = useRef(new Map<string, Point>());
  const panBase = useRef<View3>(view);
  const pinchBase = useRef<View3>(view);

  // Gesture callbacks read the newest props and view through this, so they can stay stable.
  const live = useRef({ graph, onGraph, view, size, wiring, startPos, selected });
  useEffect(() => {
    live.current = { graph, onGraph, view, size, wiring, startPos, selected };
  });

  const start = startPos;
  const roots = useMemo(() => rootIds(graph), [graph]);

  // Notices fade on their own.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 2600);
    return () => clearTimeout(t);
  }, [notice]);

  // ── View ──────────────────────────────────────────────────────────────────

  const contentBox = useCallback(() => {
    const g = live.current.graph;
    const st = live.current.startPos;
    let x0 = st.x;
    let y0 = st.y;
    let x1 = st.x + START_W;
    let y1 = st.y + (heights.current.get(START) ?? startHeight(inputs.length));
    for (const s of g.steps) {
      x0 = Math.min(x0, s.x ?? 0);
      y0 = Math.min(y0, s.y ?? 0);
      x1 = Math.max(x1, (s.x ?? 0) + NODE_W);
      y1 = Math.max(y1, (s.y ?? 0) + (heights.current.get(s.id) ?? estHeight(s)));
    }
    return { x0, y0, x1, y1 };
  }, [inputs.length]);

  const fit = useCallback(() => {
    const { w, h } = live.current.size;
    if (!w || !h) return;
    const b = contentBox();
    const pad = 48;
    const avail = { w: w - pad * 2, h: h - pad * 2 - bottomInset };
    const scale = Math.max(MIN_SCALE, Math.min(1, avail.w / (b.x1 - b.x0), avail.h / (b.y1 - b.y0)));
    setView({ scale, tx: pad + (avail.w - (b.x1 - b.x0) * scale) / 2 - b.x0 * scale, ty: pad + (avail.h - (b.y1 - b.y0) * scale) / 2 - b.y0 * scale });
  }, [contentBox, bottomInset]);

  /** The view a graph opens at. */
  const focus = useRef(viewing?.focus);
  const frame = useCallback(() => {
    fit();
    if (!readOnly) return;
    const b = contentBox();
    const { w } = live.current.size;
    const at = live.current.graph.steps.find((s) => s.id === focus.current);
    const x = at?.x ?? b.x0;
    const y = at?.y ?? b.y0;
    // Its middle for a block being pointed out; the left edge for the start.
    const left = at ? Math.max(16, (w - NODE_W * READABLE) / 2) : 24;
    setView((v) => (v.scale >= READABLE ? v : { scale: READABLE, tx: left - x * READABLE, ty: 56 - y * READABLE }));
  }, [fit, readOnly, contentBox]);

  const zoomBy = useCallback((factor: number, cx?: number, cy?: number) => {
    touched.current = true;
    const { w, h } = live.current.size;
    setView((v) => {
      const next = zoomAround(v, factor, cx ?? w / 2, cy ?? h / 2);
      return next.scale < MIN_SCALE ? v : next;
    });
  }, []);

  const measure = useCallback(() => {
    vpRef.current?.measureInWindow((x, y) => {
      vpWin.current = { x, y };
    });
  }, []);

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
      measure();
    },
    [measure]
  );

  // Fit as soon as the canvas knows its size, and again when that settles (the palette and window
  // finishing their layout), until you pan or zoom yourself.
  useEffect(() => {
    if (touched.current || !size.w) return;
    const raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [frame, size.w, size.h]);

  const toGraph = (lx: number, ly: number, v = live.current.view): Point => ({ x: (lx - v.tx) / v.scale, y: (ly - v.ty) / v.scale });

  // ── Edits ─────────────────────────────────────────────────────────────────

  /**
   * Every edit goes through here. A step that just lost its last incoming wire is left unwired
   * (`detached`) rather than falling back to Start, and a step that gains one drops the flag.
   */
  const commit = useCallback((g: FlowGraph) => {
    const before = new Set(live.current.graph.edges.map((e) => e.to));
    const after = new Set(g.edges.map((e) => e.to));
    let changed = false;
    const steps = g.steps.map((s) => {
      if (after.has(s.id) && s.detached !== undefined) {
        changed = true;
        const { detached: _drop, ...rest } = s;
        return rest;
      }
      if (!after.has(s.id) && before.has(s.id) && !s.detached) {
        changed = true;
        return { ...s, detached: true };
      }
      return s;
    });
    live.current.onGraph(changed ? { ...g, steps } : g);
  }, []);

  const patchStep = useCallback(
    (id: string, p: Partial<FlowStep>) => {
      const g = live.current.graph;
      commit({ ...g, steps: g.steps.map((s) => (s.id === id ? { ...s, ...p } : s)) });
    },
    [commit]
  );

  const removeSteps = useCallback(
    (ids: string[]) => {
      const gone = new Set(ids);
      const g = live.current.graph;
      commit({ ...g, steps: g.steps.filter((s) => !gone.has(s.id)), edges: g.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) });
      setSel((cur) => (ids.some((id) => cur.has(id)) ? new Set([...cur].filter((id) => !gone.has(id))) : cur));
    },
    [commit]
  );
  const removeStep = useCallback((id: string) => removeSteps([id]), [removeSteps]);

  /** Adds a block with its header's left end at `at`, wired from `from` when given. */
  const placeBlock = useCallback(
    (kind: StepKind, at: Point, from?: string, when?: 'true' | 'false') => {
      const g = live.current.graph;
      const step = newStep(kind, g.steps.length + 1);
      step.title = nextTitle(g, kind);
      step.x = Math.round(at.x);
      step.y = Math.round(at.y);
      // Dropped from the palette, a block stays unwired until you connect it (even to Start).
      if (!from) step.detached = true;
      let next: FlowGraph = { ...g, steps: [...g.steps, step] };
      if (from && from !== START) {
        const res = connectSteps(next, from, step.id, when);
        if (res.ok) next = { ...next, edges: res.edges };
      }
      commit(next);
      setSelected(step.id);
      Haptics.selectionAsync();
    },
    [commit, setSelected]
  );

  const connect = useCallback(
    (from: string, to: string, when?: 'true' | 'false') => {
      const g = live.current.graph;
      if (from === START) {
        const target = g.steps.find((s) => s.id === to);
        if (g.edges.some((e) => e.to === to)) setNotice('That step waits for another one. Remove its incoming wire to run it at the start.');
        else if (!target?.detached) setNotice('That step already runs at the start.');
        else {
          commit({ ...g, steps: g.steps.map((s) => (s.id === to ? { ...s, detached: false } : s)) });
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        }
        return;
      }
      const res = connectSteps(g, from, to, when);
      if (!res.ok) {
        setNotice(res.reason);
        return;
      }
      commit({ ...g, edges: res.edges });
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    },
    [commit]
  );

  const stepMenu = useCallback(
    (id: string): MenuItem[] => {
      const g = live.current.graph;
      const step = g.steps.find((s) => s.id === id);
      if (!step) return [];
      const wired = g.edges.some((e) => e.from === id || e.to === id);
      return [
        {
          label: 'Duplicate',
          icon: { feather: 'copy' },
          onPress: () => {
            const copy = cloneStep(step, stepId);
            copy.title = `${step.title || KIND_LABELS[step.kind]} copy`;
            copy.x = (step.x ?? 0) + 36;
            copy.y = (step.y ?? 0) + 36;
            copy.detached = true;
            commit({ ...g, steps: [...g.steps, copy] });
            setSelected(copy.id);
          },
        },
        ...(wired
          ? [{ label: 'Disconnect', icon: { feather: 'scissors' as const }, onPress: () => commit({ ...g, edges: g.edges.filter((e) => e.from !== id && e.to !== id) }) }]
          : []),
        { label: 'Delete block', icon: { feather: 'trash-2' }, destructive: true, separated: true, onPress: () => removeStep(id) },
      ];
    },
    [commit, removeStep, setSelected]
  );

  const openMenu = useCallback((anchor: MenuAnchor, items: MenuItem[]) => setMenu({ anchor, items }), []);

  // ── Block drags ───────────────────────────────────────────────────────────

  const drag = useMemo(
    () => ({
      onDragStart(id: string) {
        const { graph: g, selected: cur, startPos: sp } = live.current;
        // Dragging one of several selected blocks moves the whole selection.
        const group = cur.has(id) && cur.size > 1 ? [...cur] : [id];
        if (group.length === 1) setSelected(id);
        dragBase.current = new Map(
          group.map((gid) => {
            const s = g.steps.find((x) => x.id === gid);
            return [gid, gid === START ? sp : { x: s?.x ?? 0, y: s?.y ?? 0 }] as const;
          })
        );
        setPicker(null);
      },
      onDragMove(_id: string, dx: number, dy: number) {
        const k = live.current.view.scale;
        const bases = dragBase.current;
        const at = (b: Point) => ({ x: Math.round(b.x + dx / k), y: Math.round(b.y + dy / k) });
        const sb = bases.get(START);
        if (sb) setStartPos(at(sb));
        const g = live.current.graph;
        if ([...bases.keys()].some((k2) => k2 !== START)) {
          commit({ ...g, steps: g.steps.map((s) => (bases.has(s.id) ? { ...s, ...at(bases.get(s.id)!) } : s)) });
        }
      },
      onDragEnd() {},
    }),
    [commit, setSelected]
  );

  // ── Wires ─────────────────────────────────────────────────────────────────

  const portPoint = useCallback((from: string, when?: 'true' | 'false'): Point => {
    const g = live.current.graph;
    if (from === START) return outPort(live.current.startPos, 'start');
    const s = g.steps.find((x) => x.id === from);
    return outPort({ x: s?.x ?? 0, y: s?.y ?? 0 }, s?.kind ?? 'agent', when);
  }, []);

  const port = useMemo(
    () => ({
      onStart(from: string, when?: 'true' | 'false') {
        const a = portPoint(from, when);
        setPicker(null);
        setSelected(from === START ? null : from);
        setWiring({ from, when, a, b: a, b0: a, target: null });
      },
      /** Takes hold of the wire that ends at `to`'s input (the newest, when several do) by its end. */
      onGrab(to: string) {
        const g = live.current.graph;
        const step = g.steps.find((x) => x.id === to);
        if (!step) return;
        const edge = [...g.edges].reverse().find((e) => e.to === to);
        const fromStart = !edge && !step.detached;
        if (!edge && !fromStart) return;
        const from = edge ? edge.from : START;
        const end = inPort({ x: step.x ?? 0, y: step.y ?? 0 });
        setPicker(null);
        // The wire leaves the graph now; dropping it on a block puts it back there.
        if (edge) commit({ ...g, edges: g.edges.filter((e) => e !== edge) });
        else commit({ ...g, steps: g.steps.map((x) => (x.id === to ? { ...x, detached: true } : x)) });
        setWiring({ from, when: edge?.when, a: portPoint(from, edge?.when), b: end, b0: end, target: to, grabbed: true });
      },
      onMove(dx: number, dy: number) {
        setWiring((w) => {
          if (!w) return w;
          const k = live.current.view.scale;
          const b = { x: w.b0.x + dx / k, y: w.b0.y + dy / k };
          const hit = hitBlock(live.current.graph, b, heights.current, w.from);
          return { ...w, b, target: hit?.id ?? null };
        });
      },
      onEnd() {
        const w = live.current.wiring;
        setWiring(null);
        if (!w) return;
        if (w.target) connect(w.from, w.target, w.when);
        else if (w.grabbed) setNotice('Wire removed.');
        else if (Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) > 12) setPicker({ from: w.from, when: w.when, at: w.b });
      },
      onTap(from: string, when?: 'true' | 'false') {
        const a = portPoint(from, when);
        setSelected(from === START ? null : from);
        setPicker({ from, when, at: { x: a.x + 40, y: a.y } });
      },
    }),
    [commit, connect, portPoint, setSelected]
  );

  const pick = (p: Pick) => {
    const pk = picker;
    setPicker(null);
    if (!pk) return;
    if ('kind' in p) placeBlock(p.kind, { x: pk.at.x + 24, y: pk.at.y - PORT_Y }, pk.from, pk.when);
    else connect(pk.from, p.stepId, pk.when);
  };

  // ── Background gestures ───────────────────────────────────────────────────

  /** The blocks a box drawn on screen (viewport points) touches. */
  const inBox = useCallback((b: { x0: number; y0: number; x1: number; y1: number }) => {
    const { view: v, graph: g, startPos: sp } = live.current;
    const lo = { x: (Math.min(b.x0, b.x1) - v.tx) / v.scale, y: (Math.min(b.y0, b.y1) - v.ty) / v.scale };
    const hi = { x: (Math.max(b.x0, b.x1) - v.tx) / v.scale, y: (Math.max(b.y0, b.y1) - v.ty) / v.scale };
    const hits = (x: number, y: number, w: number, h: number) => x < hi.x && x + w > lo.x && y < hi.y && y + h > lo.y;
    const ids = g.steps.filter((s) => hits(s.x ?? 0, s.y ?? 0, NODE_W, heights.current.get(s.id) ?? estHeight(s))).map((s) => s.id);
    if (hits(sp.x, sp.y, START_W, heights.current.get(START) ?? 120)) ids.push(START);
    return new Set(ids);
  }, []);

  // A mouse's left button draws a selection box; a finger pans. The right (or middle) button pans.
  const bgSelect = usePanGesture({
    runOnJS: true,
    minDistance: 3,
    mouseButton: MouseButton.LEFT,
    onActivate: (e) => {
      setPicker(null);
      bgMode.current = e.pointerType === PointerType.MOUSE && !readOnly ? 'box' : 'pan';
      if (bgMode.current === 'pan') touched.current = true;
      panBase.current = live.current.view;
      if (bgMode.current === 'box') setBox({ x0: e.x - e.translationX, y0: e.y - e.translationY, x1: e.x, y1: e.y });
    },
    onUpdate: (e) => {
      if (bgMode.current === 'pan') {
        setView({ ...panBase.current, tx: panBase.current.tx + e.translationX, ty: panBase.current.ty + e.translationY });
        return;
      }
      const b = { x0: e.x - e.translationX, y0: e.y - e.translationY, x1: e.x, y1: e.y };
      setBox(b);
      setSel(inBox(b));
    },
    onDeactivate: () => {
      bgDragged.current = Date.now();
      setBox(null);
    },
  });
  const bgPan = usePanGesture({
    runOnJS: true,
    minDistance: 3,
    mouseButton: MouseButton.RIGHT | MouseButton.MIDDLE,
    onActivate: () => {
      touched.current = true;
      panBase.current = live.current.view;
      setPicker(null);
    },
    onUpdate: (e) => setView({ ...panBase.current, tx: panBase.current.tx + e.translationX, ty: panBase.current.ty + e.translationY }),
    onDeactivate: () => {
      bgDragged.current = Date.now();
    },
  });
  const pinch = usePinchGesture({
    runOnJS: true,
    onActivate: () => {
      touched.current = true;
      pinchBase.current = live.current.view;
    },
    onUpdate: (e) => {
      const { w, h } = live.current.size;
      const next = zoomAround(pinchBase.current, e.scale, w / 2, h / 2);
      if (next.scale >= MIN_SCALE) setView(next);
    },
  });

  // Wheel: scroll pans, Ctrl/⌘ + scroll (and trackpad pinch) zooms around the pointer.
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const el = vpRef.current as unknown as HTMLElement | null;
    if (!el?.addEventListener) return;
    const onWheel = (e: WheelEvent) => {
      const t = e.target as HTMLElement | null;
      const area = t?.closest?.('textarea');
      if (area && area.scrollHeight > area.clientHeight && !e.ctrlKey && !e.shiftKey) return;
      if (t?.closest?.('#studio-picker')) return;
      // Inside a page, plain scrolling is the page's.
      if (readOnly && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      touched.current = true;
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.0022), e.clientX - r.left, e.clientY - r.top);
      else if (e.shiftKey) {
        // Shift + scroll pans sideways. Some browsers already turn it into deltaX, others don't.
        const dx = e.deltaX || e.deltaY;
        setView((v) => ({ ...v, tx: v.tx - dx }));
      } else setView((v) => ({ ...v, tx: v.tx - e.deltaX, ty: v.ty - e.deltaY }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomBy, readOnly]);

  // Delete removes the selected block; Escape lets go of it. Typing in a field is left alone.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const ids = [...selected].filter((id) => id !== START);
      if ((e.key === 'Delete' || e.key === 'Backspace') && ids.length) {
        e.preventDefault();
        removeSteps(ids);
      } else if (e.key === 'Escape') {
        setSelected(null);
        setPicker(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selected, removeSteps, setSelected, readOnly]);

  // ── Handle for the palette ────────────────────────────────────────────────

  useEffect(() => {
    handleRef.current = {
      measure,
      fit,
      dropBlock(kind, absX, absY) {
        const { w, h } = live.current.size;
        const lx = absX - vpWin.current.x;
        const ly = absY - vpWin.current.y;
        if (lx < 0 || ly < 0 || lx > w || ly > h) return false;
        const p = toGraph(lx, ly);
        placeBlock(kind, { x: p.x - NODE_W / 2, y: p.y - PORT_Y });
        return true;
      },
      addBlock(kind) {
        const { w, h } = live.current.size;
        const c = toGraph(w / 2, (h - bottomInset) / 2);
        let at = { x: c.x - NODE_W / 2, y: c.y - 90 };
        const taken = (p: Point) => live.current.graph.steps.some((s) => Math.abs((s.x ?? 0) - p.x) < 24 && Math.abs((s.y ?? 0) - p.y) < 24);
        for (let i = 0; i < 20 && taken(at); i++) at = { x: at.x + 32, y: at.y + 32 };
        placeBlock(kind, at);
      },
      autoLayout() {
        const g = live.current.graph;
        const laid = studioLayout(g, heights.current);
        const next = { ...g, steps: g.steps.map((s) => ({ ...s, ...laid.get(s.id) })) };
        commit(next);
        setStartPos(startSpot(next, laid));
        requestAnimationFrame(() => requestAnimationFrame(fit));
      },
    };
    return () => {
      handleRef.current = null;
    };
  });

  // ── Drawing ───────────────────────────────────────────────────────────────

  const wires = useMemo(() => {
    const list: { key: string; d: string; color: string; hot: boolean }[] = [];
    const byId = new Map(graph.steps.map((s) => [s.id, s]));
    const boxes: (Box & { id: string })[] = [
      { id: START, x: start.x, y: start.y, w: START_W, h: measured.get(START) ?? startHeight(inputs.length) },
      ...graph.steps.map((s) => ({ id: s.id, x: s.x ?? 0, y: s.y ?? 0, w: NODE_W, h: measured.get(s.id) ?? estHeight(s) })),
    ];
    const route = (from: string, to: string, a: Point, b: Point) => routeWire(a, b, boxes.filter((o) => o.id !== from && o.id !== to)).d;
    for (const id of roots) {
      const s = byId.get(id)!;
      if (s.detached) continue;
      const from = outPort(start, 'start');
      const to = inPort({ x: s.x ?? 0, y: s.y ?? 0 });
      list.push({ key: `start:${id}`, d: route(START, id, from, to), color: colors.success, hot: selected.has(id) });
    }
    for (const e of graph.edges) {
      const a = byId.get(e.from);
      const b = byId.get(e.to);
      if (!a || !b) continue;
      const from = outPort({ x: a.x ?? 0, y: a.y ?? 0 }, a.kind, e.when);
      const to = inPort({ x: b.x ?? 0, y: b.y ?? 0 });
      const color = e.when === 'true' ? colors.success : e.when === 'false' ? colors.danger : KIND_META[a.kind].color(colors);
      list.push({ key: `${e.from}:${e.when ?? ''}:${e.to}`, d: route(e.from, e.to, from, to), color, hot: selected.has(e.from) || selected.has(e.to) });
    }
    return list;
  }, [graph, roots, start, colors, selected, measured, inputs.length]);

  // The layer is sized to the drawing, snapped to a coarse grid so it rarely changes while dragging.
  const origin = useMemo(() => {
    let x0 = start.x;
    let y0 = start.y;
    let x1 = start.x + START_W;
    let y1 = start.y + 400;
    for (const s of graph.steps) {
      x0 = Math.min(x0, s.x ?? 0);
      y0 = Math.min(y0, s.y ?? 0);
      x1 = Math.max(x1, (s.x ?? 0) + NODE_W);
      y1 = Math.max(y1, (s.y ?? 0) + estHeight(s) + 200);
    }
    if (wiring) {
      x0 = Math.min(x0, wiring.b.x);
      y0 = Math.min(y0, wiring.b.y);
      x1 = Math.max(x1, wiring.b.x);
      y1 = Math.max(y1, wiring.b.y);
    }
    const snap = (v: number) => Math.floor(v / 1000) * 1000;
    const ox = snap(x0 - 400);
    const oy = snap(y0 - 400);
    return { x: ox, y: oy, w: Math.ceil((x1 + 400 - ox) / 1000) * 1000, h: Math.ceil((y1 + 400 - oy) / 1000) * 1000 };
  }, [graph.steps, start, wiring]);
  const originPoint = useMemo(() => ({ x: origin.x, y: origin.y }), [origin.x, origin.y]);

  const refs = useMemo(
    () =>
      new Map(
        graph.steps.map((s) => [
          s.id,
          refList(
            inputs,
            graph.steps.filter((o) => o.id !== s.id),
            inLoop
          ),
        ])
      ),
    [graph.steps, inputs, inLoop]
  );

  const targets = useMemo(() => {
    if (!picker) return [];
    if (picker.from === START) return graph.steps.filter((s) => s.detached && !graph.edges.some((e) => e.to === s.id));
    return graph.steps.filter((s) => s.id !== picker.from && !graph.edges.some((e) => e.from === picker.from && e.to === s.id) && !wouldCycle(graph.edges, picker.from, s.id));
  }, [picker, graph]);

  const gap = GRID * view.scale;
  const wiringKey = wiring ? (wiring.when ? `${wiring.from}:${wiring.when}` : wiring.from) : null;
  const scr = (p: Point) => ({ x: view.tx + p.x * view.scale, y: view.ty + p.y * view.scale });

  return (
    <View ref={vpRef} style={[styles.viewport, { backgroundColor: colors.background }]} onLayout={onLayout}>
      {/* Dotted sheet that pans and scales with the view. */}
      {gap >= 9 && (
        <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <Pattern id="studio-dots" patternUnits="userSpaceOnUse" x={view.tx % gap} y={view.ty % gap} width={gap} height={gap}>
              <Circle cx={gap / 2} cy={gap / 2} r={Math.max(0.8, 1.1 * view.scale)} fill={colors.border} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#studio-dots)" />
        </Svg>
      )}

      <GestureDetector gesture={pinch}>
        <GestureDetector gesture={bgPan} enableContextMenu={false}>
          <GestureDetector gesture={bgSelect}>
            <Pressable
              style={[StyleSheet.absoluteFill, Platform.OS === 'web' && ({ cursor: readOnly ? 'grab' : 'default' } as object)]}
              onPress={() => {
                if (Date.now() - bgDragged.current < 300) return;
                setSelected(null);
                setPicker(null);
              }}
              accessibilityLabel="Workflow canvas"
              accessibilityHint={readOnly ? 'Drag to move around' : 'Drag to select blocks, right-drag to move around, tap to deselect'}
            />
          </GestureDetector>
        </GestureDetector>
      </GestureDetector>

      <View
        pointerEvents="box-none"
        style={[
          styles.layer,
          {
            left: origin.x * view.scale,
            top: origin.y * view.scale,
            width: origin.w,
            height: origin.h,
            transformOrigin: 'left top',
            transform: [{ translateX: view.tx }, { translateY: view.ty }, { scale: view.scale }],
          },
        ]}
      >
        <Svg width={origin.w} height={origin.h} viewBox={`${origin.x} ${origin.y} ${origin.w} ${origin.h}`} style={StyleSheet.absoluteFill} pointerEvents="none">
          {wires.map((w) => (
            <Path key={w.key} d={w.d} stroke={w.color} strokeWidth={w.hot ? 2.6 : 2} strokeOpacity={w.hot ? 1 : 0.7} fill="none" strokeLinecap="round" />
          ))}
          {wiring && <Path d={wire(wiring.a, wiring.b).d} stroke={colors.accent} strokeWidth={2.2} strokeDasharray="6 5" fill="none" strokeLinecap="round" />}
          {wiring && <Circle cx={wiring.b.x} cy={wiring.b.y} r={5} fill={colors.accent} />}
        </Svg>

        {viewing && (
          <>
            <ViewStart at={{ x: start.x - origin.x, y: start.y - origin.y }} inputs={inputs} values={viewing.values} inLoop={inLoop} onMeasure={(h) => measure1(START, h)} />
            {graph.steps.map((s) => (
              <ViewBlock key={s.id} step={s} origin={originPoint} state={viewing.states?.get(s.id)} onOpen={viewing.onOpen} onOpenLoop={onOpenLoop} onMeasure={measure1} />
            ))}
          </>
        )}
        {!viewing && <StartBlock
          at={{ x: start.x - origin.x, y: start.y - origin.y }}
          inputs={inputs}
          inLoop={inLoop}
          selected={selected.has(START)}
          wiring={wiringKey === START}
          onInputs={onInputs}
          onSelect={() => setSelected(START)}
          onMeasure={(h) => measure1(START, h)}
          drag={drag}
          port={port}
        />}
        {!viewing && graph.steps.map((s) => (
          <StepBlock
            key={s.id}
            step={s}
            origin={originPoint}
            selected={selected.has(s.id)}
            dropTarget={wiring?.target === s.id}
            idle={!!s.detached && !graph.edges.some((e) => e.to === s.id)}
            wiringFrom={wiringKey}
            refs={refs.get(s.id) ?? []}
            onSelect={setSelected}
            onPatch={patchStep}
            onMenu={stepMenu}
            onOpenLoop={onOpenLoop}
            onMeasure={measure1}
            drag={drag}
            port={port}
            openMenu={openMenu}
          />
        ))}
      </View>

      {box && (
        <View
          pointerEvents="none"
          style={[
            styles.box,
            {
              left: Math.min(box.x0, box.x1),
              top: Math.min(box.y0, box.y1),
              width: Math.abs(box.x1 - box.x0),
              height: Math.abs(box.y1 - box.y0),
              borderColor: colors.accent,
              backgroundColor: tint(colors.accent, 0.1),
            },
          ]}
        />
      )}

      {!graph.steps.length && !viewing && (
        <View pointerEvents="none" style={[styles.emptyWrap, { bottom: bottomInset + 72 }]}>
          <View style={[styles.empty, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Feather name="mouse-pointer" size={14} color={colors.textTertiary} />
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              {inLoop ? 'Drag a block in, or pull a wire from “Each pass”.' : 'Drag a block onto the canvas, or pull a wire out of Start.'}
            </Text>
          </View>
        </View>
      )}

      {!!notice && (
        <View pointerEvents="none" style={styles.noticeWrap}>
          <View style={[styles.notice, { backgroundColor: colors.text }]}>
            <Text style={[styles.noticeText, { color: colors.background }]}>{notice}</Text>
          </View>
        </View>
      )}

      {picker && (
        <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
          <BlockPicker
            left={Math.max(8, Math.min(scr(picker.at).x + 10, size.w - PICKER_W - 8))}
            top={Math.max(8, Math.min(scr(picker.at).y - 26, size.h - bottomInset - 368))}
            targets={targets}
            title={picker.when ? `Add the ${picker.when} branch…` : picker.from === START ? 'Add a first step…' : 'Add the next step…'}
            onPick={pick}
            onClose={() => setPicker(null)}
          />
        </View>
      )}

      <View
        style={[
          styles.controls,
          { bottom: bottomInset + 14, backgroundColor: colors.surface, borderColor: colors.border },
          Platform.OS === 'web' && ({ boxShadow: '0 4px 14px rgba(0,0,0,0.08)' } as object),
        ]}
      >
        <CtrlBtn icon="minus" label="Zoom out" onPress={() => zoomBy(1 / 1.2)} disabled={view.scale <= MIN_SCALE + 0.01} />
        <Pressable
          onPress={() => setView((v) => zoomAround(v, 1 / v.scale, size.w / 2, size.h / 2))}
          accessibilityRole="button"
          accessibilityLabel="Reset zoom to 100%"
          style={styles.zoomLabelBtn}
        >
          <Text style={[styles.zoomLabel, { color: colors.textSecondary }]}>{Math.round(view.scale * 100)}%</Text>
        </Pressable>
        <CtrlBtn icon="plus" label="Zoom in" onPress={() => zoomBy(1.2)} disabled={view.scale >= MAX_ZOOM - 0.01} />
        <View style={[styles.ctrlSep, { backgroundColor: colors.border }]} />
        <CtrlBtn icon="maximize" label="Fit to screen" onPress={fit} />
      </View>

      <ContextMenu anchor={menu?.anchor ?? null} items={menu?.items ?? []} onClose={() => setMenu(null)} />
    </View>
  );
}

function CtrlBtn({ icon, label, onPress, disabled }: { icon: keyof typeof Feather.glyphMap; label: string; onPress(): void; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ hovered, pressed }: { pressed: boolean; hovered?: boolean }) => [
        styles.ctrl,
        (hovered || pressed) && { backgroundColor: colors.surfaceHover },
        disabled && { opacity: 0.35 },
      ]}
    >
      <Feather name={icon} size={15} color={colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  viewport: { flex: 1, overflow: 'hidden' },
  layer: { position: 'absolute' },
  box: { position: 'absolute', borderWidth: 1, borderRadius: 4, zIndex: 30 },
  emptyWrap: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  empty: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9, maxWidth: 420 },
  emptyText: { fontSize: 13, flexShrink: 1 },
  noticeWrap: { position: 'absolute', top: 14, left: 0, right: 0, alignItems: 'center', zIndex: 60 },
  notice: { borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8, maxWidth: 440 },
  noticeText: { fontSize: 13, fontWeight: '500' },
  controls: { position: 'absolute', right: 14, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, padding: 3, zIndex: 20 },
  ctrl: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  ctrlSep: { width: StyleSheet.hairlineWidth, height: 18, marginHorizontal: 3 },
  zoomLabelBtn: { minWidth: 46, height: 32, alignItems: 'center', justifyContent: 'center' },
  zoomLabel: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
