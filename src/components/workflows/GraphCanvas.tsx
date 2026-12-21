import Feather from '@expo/vector-icons/Feather';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type HostInstance, type LayoutChangeEvent } from 'react-native';
import { GestureDetector, usePanGesture, usePinchGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { useSharedValue } from 'react-native-reanimated';
import Svg, { Path, Polygon, Text as SvgText } from 'react-native-svg';
import { fonts, useTheme } from '@/lib/theme';
import type { FlowEdge, FlowGraph, FlowStep } from '@/lib/workflows/types';
import {
  CARD_H,  CARD_W,
  contentBounds,
  edgeGeometry,
  fitView,
  stepDetail,
  zoomAround,
  type Point,
  type RunTone,
} from './model';
import { KIND_META, RunToneIcon, runToneColor } from './bits';

/**
 * The pannable, pinchable graph surface: step cards you can drag, curved edges with tappable
 * labels, and output ports to start a connection from. It draws whatever positions it is given
 * and never edits the graph itself — the editor owns the data, this owns the pixels.
 *
 * The pan and pinch gestures sit on the background sheet under the cards, so a drag that starts
 * on a card moves the card and never fights the page's scroll or the canvas pan. The background
 * pan is horizontal-only, so a vertical swipe anywhere still scrolls the page the editor lives in.
 */

export type CanvasStatus = { tone: RunTone; note?: string };

export type CanvasHandle = {
  /** Pan and zoom so the whole graph fits the viewport. */
  fit(): void;
  zoomBy(factor: number): void;
};

type Props = {
  graph: FlowGraph;
  positions: Map<string, Point>;
  height: number;
  /** RunGraph colours cards by status and hides every editing affordance. */
  readOnly?: boolean;
  statuses?: Map<string, CanvasStatus>;
  selectedId?: string | null;
  /** The step a tap-to-connect link started from, while one is in flight. */
  connectingFrom?: string | null;
  emptyHint?: string;
  /** Tapping a card (or, while connecting, the far end of the link). */
  onSelect?(id: string): void;
  /** Tapping empty canvas: clears the selection. */
  onBackground?(): void;
  onMove?(id: string, p: Point): void;
  onConnectFrom?(id: string, when?: 'true' | 'false'): void;
  /** A tap on an edge's label or dot, with its on-screen point for the menu anchor. */
  onEdgePress?(edge: FlowEdge, at: { x: number; y: number }): void;
  onScale?(scale: number): void;
  /** The canvas writes its imperative handle (fit / zoom) into this ref; parents keep it as `useRef(null)`. */
  handleRef?: MutableRefObject<CanvasHandle | null>;
};

export function GraphCanvas({
  graph,
  positions,
  height,
  readOnly,
  statuses,
  selectedId,
  connectingFrom,
  emptyHint,
  onSelect,
  onBackground,
  onMove,
  onConnectFrom,
  onEdgePress,
  onScale,
  handleRef,
}: Props) {
  const { colors } = useTheme();
  const [view, setView] = useState({ tx: 0, ty: 0, scale: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const viewRef = useRef(view);
  const sizeRef = useRef(size);
  const fitted = useRef(false);
  // Handlers and imperative fits read these; they are synced in effects, never written while rendering.
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    sizeRef.current = size;
  }, [size]);

  const bounds = useMemo(() => contentBounds(positions), [positions]);

  const fit = useCallback(() => {
    const s = sizeRef.current;
    if (s.w > 0) setView(fitView(contentBounds(positions), s.w, s.h));
  }, [positions]);

  const zoomBy = useCallback((factor: number) => {
    const s = sizeRef.current;
    setView((v) => zoomAround(v, factor, s.w / 2, s.h / 2));
  }, []);

  useEffect(() => {
    if (!handleRef) return;
    handleRef.current = { fit, zoomBy };
    return () => {
      if (handleRef.current?.fit === fit) handleRef.current = null;
    };
  }, [handleRef, fit, zoomBy]);

  useEffect(() => onScale?.(view.scale), [onScale, view.scale]);

  // Fit once, when the canvas first learns its size and has cards on it.
  useEffect(() => {
    if (fitted.current || !size.w || !graph.steps.length) return;
    fitted.current = true;
    fit();
  }, [fit, size.w, graph.steps.length]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
  }, []);

  // Pan under the cards: horizontal travel only, so vertical drags still scroll the page.
  const panBase = useRef(view);
  const bgStart = useCallback(() => {
    panBase.current = viewRef.current;
  }, []);
  const bgMove = useCallback((dx: number, dy: number) => {
    setView({ ...panBase.current, tx: panBase.current.tx + dx, ty: panBase.current.ty + dy });
  }, []);
  const bgPan = usePanGesture({
    activeOffsetX: [-14, 14],
    onActivate: () => {
      'worklet';
      scheduleOnRN(bgStart);
    },
    onUpdate: (e) => {
      'worklet';
      scheduleOnRN(bgMove, e.translationX, e.translationY);
    },
  });

  // Pinch-zoom keeps the viewport centre fixed, which reads as zoom in place on a touch screen.
  const pinchFrom = useRef({ scale: 1, view });
  const pinchBegin = useCallback(() => {
    pinchFrom.current = { scale: 1, view: viewRef.current };
  }, []);
  const pinchApply = useCallback((scale: number) => {
    const s = sizeRef.current;
    const base = pinchFrom.current;
    const next = zoomAround(base.view, scale / base.scale, s.w / 2, s.h / 2);
    setView(next);
  }, []);
  const pinchEnd = useCallback(() => {
    // Remember where this zoom level came from, so a second pinch continues from it.
    pinchFrom.current = { scale: viewRef.current.scale / (pinchFrom.current.view.scale || 1), view: pinchFrom.current.view };
  }, []);
  const pinch = usePinchGesture({
    onActivate: () => {
      'worklet';
      scheduleOnRN(pinchBegin);
    },
    onUpdate: (e) => {
      'worklet';
      scheduleOnRN(pinchApply, e.scale);
    },
    onFinalize: () => {
      'worklet';
      scheduleOnRN(pinchEnd);
    },
  });

  const edges = useMemo(
    () =>
      graph.edges
        .map((edge) => {
          const a = positions.get(edge.from);
          const b = positions.get(edge.to);
          if (!a || !b) return null;
          // Branch edges leave from the condition's T/F ports, so they don't ride over each other.
          const dy = edge.when === 'true' ? -13.5 : edge.when === 'false' ? 14.5 : 0;
          // A branch that skips a card needs a visible lane below it.
          if (b.x - a.x > 2 * CARD_W && Math.abs(b.y - a.y) < CARD_H) {
            const x = a.x + CARD_W, y = a.y + CARD_H / 2 + dy;
            const end = b.x - 9, z = b.y + CARD_H / 2;
            const lane = Math.max(a.y,b.y) + CARD_H + 15;
            return {edge, geom:{
              d:`M ${x} ${y} C ${x+42} ${y} ${x+18} ${lane} ${x+60} ${lane} H ${end-60} C ${end-18} ${lane} ${end-42} ${z} ${end} ${z}`,
              mid:{x:(x+end)/2,y:lane},tip:{x:b.x,y:z},
            }};
          }
          return { edge, geom: edgeGeometry({ x: a.x + CARD_W, y: a.y + CARD_H / 2 + dy }, { x: b.x, y: b.y + CARD_H / 2 }) };
        })
        .filter((e): e is { edge: FlowEdge; geom: ReturnType<typeof edgeGeometry> } => e !== null),
    [graph.edges, positions],
  );

  const bgTap = useCallback(() => onBackground?.(), [onBackground]);
  const dragStart = useCallback((id: string) => setDraggingId(id), []);
  const dragEnd = useCallback(() => setDraggingId(null), []);

  return (
    <View style={[styles.viewport, { height, backgroundColor: colors.background, borderColor: colors.border }]} onLayout={onLayout}>
      <GestureDetector gesture={pinch}>
        <GestureDetector gesture={bgPan}>
          <Pressable style={StyleSheet.absoluteFill} onPress={bgTap} accessibilityLabel="Workflow graph" accessibilityHint="Tap the background to deselect" />
        </GestureDetector>
      </GestureDetector>

      <View
        collapsable={false}
        pointerEvents="box-none"
        style={[
          styles.layer,
          {
            left: bounds.x * view.scale,
            top: bounds.y * view.scale,
            transformOrigin: 'left top',
            width: bounds.w,
            height: bounds.h,
            transform: [{ translateX: view.tx }, { translateY: view.ty }, { scale: view.scale }],
          },
        ]}
      >
        <Svg viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`} width={bounds.w} height={bounds.h} style={StyleSheet.absoluteFill} pointerEvents="none">
          {edges.map(({ edge, geom }) => {
            const tone = statuses?.get(edge.from)?.tone;
            const stroke = tone === 'done' ? colors.success : tone === 'running' ? colors.accentText : colors.textTertiary;
            return (
              <Path
                key={`${edge.from}:${edge.when ?? ''}:${edge.to}`}
                d={geom.d}
                stroke={stroke}
                strokeWidth={1.6}
                strokeDasharray={edge.when === 'false' ? '5 5' : undefined}
                fill="none"
                opacity={tone === 'skipped' ? 0.3 : 0.8}
              />
            );
          })}
          {edges.map(({ edge, geom }) => (
            <Polygon
              key={`head:${edge.from}:${edge.when ?? ''}:${edge.to}`}
              points={`${geom.tip.x} ${geom.tip.y} ${geom.tip.x - 8} ${geom.tip.y - 4.5} ${geom.tip.x - 8} ${geom.tip.y + 4.5}`}
              fill={
                statuses?.get(edge.from)?.tone === 'done'
                  ? colors.success
                  : statuses?.get(edge.from)?.tone === 'running'
                    ? colors.accentText
                    : colors.textTertiary
              }
              opacity={0.8}
            />
          ))}
          {readOnly &&
            edges.map(({ edge, geom }) =>
              edge.when ? (
                <SvgText
                  key={`label:${edge.from}:${edge.to}`}
                  x={geom.mid.x}
                  y={geom.mid.y + 3.5}
                  fontSize={10.5}
                  fontWeight="600"
                  fill={edge.when === 'true' ? colors.success : colors.textTertiary}
                  textAnchor="middle"
                >
                  {edge.when}
                </SvgText>
              ) : null
            )}
        </Svg>

        {/* Tappable edge handles sit above the strokes: labels on branches, a small cut-dot elsewhere. */}
        {!readOnly &&
          edges.map(({ edge, geom }) => <EdgeHandle key={`handle:${edge.from}:${edge.when ?? ''}:${edge.to}`} edge={edge} mid={geom.mid} origin={bounds} onPress={onEdgePress} />)}

        {graph.steps.map((step) => {
          const p = positions.get(step.id);
          if (!p) return null;
          return (
            <StepNode
              key={step.id}
              step={step}
              p={p}
              originX={bounds.x}
              originY={bounds.y}
              scale={view.scale}
              selected={selectedId === step.id}
              connecting={!!connectingFrom && connectingFrom !== step.id}
              isSource={connectingFrom === step.id}
              dragging={draggingId === step.id}
              status={statuses?.get(step.id)}
              readOnly={readOnly}
              onPress={onSelect}
              onConnectFrom={onConnectFrom}
              onDragStart={dragStart}
              onDragMove={onMove}
              onDragEnd={dragEnd}
            />
          );
        })}
      </View>

      {!graph.steps.length && !!emptyHint && (
        <View style={styles.empty} pointerEvents="none">
          <Text style={[styles.emptyText, { color: colors.textTertiary }]}>{emptyHint}</Text>
        </View>
      )}
    </View>
  );
}

// ── Edge handles ────────────────────────────────────────────────────────────

const EdgeHandle = memo(function EdgeHandle({
  edge,
  mid,
  origin,
  onPress,
}: {
  edge: FlowEdge;
  mid: Point;
  origin: { x: number; y: number };
  onPress?(edge: FlowEdge, at: { x: number; y: number }): void;
}) {
  const { colors } = useTheme();
  const ref = useRef<HostInstance>(null);
  const press = () => {
    ref.current?.measureInWindow((x, y, w, h) => onPress?.(edge, { x: x + w / 2, y: y + h }));
  };
  if (edge.when) {
    return (
      <Pressable
        ref={ref}
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={`${edge.when} branch`}
        accessibilityHint="Opens this branch's options"
        style={[
          styles.branchTag,
          { left: mid.x - origin.x, top: mid.y - origin.y, borderColor: edge.when === 'true' ? colors.success : colors.border, backgroundColor: colors.background },
        ]}
      >
        <Text style={[styles.branchTagText, { color: edge.when === 'true' ? colors.success : colors.textTertiary }]}>{edge.when}</Text>
      </Pressable>
    );
  }
  return (
    <Pressable
      ref={ref}
      onPress={press}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Connection"
      accessibilityHint="Opens this connection's options"
      style={[styles.cutDot, { left: mid.x - origin.x, top: mid.y - origin.y }]}
    >
      <View style={[styles.cutDotInner, { backgroundColor: colors.textTertiary }]} />
    </Pressable>
  );
});

// ── Step card ───────────────────────────────────────────────────────────────

type NodeProps = {
  step: FlowStep;
  p: Point;
  originX: number;
  originY: number;
  scale: number;
  selected: boolean;
  connecting: boolean;
  isSource: boolean;
  dragging: boolean;
  readOnly?: boolean;
  status?: CanvasStatus;
  onPress?(id: string): void;
  onConnectFrom?(id: string, when?: 'true' | 'false'): void;
  onDragStart?(id: string): void;
  onDragMove?(id: string, p: Point): void;
  onDragEnd?(id: string): void;
};

const StepNode = memo(function StepNode({ step, p, originX, originY, scale, selected, connecting, isSource, dragging, readOnly, status, onPress, onConnectFrom, onDragStart, onDragMove, onDragEnd }: NodeProps) {
  const { colors } = useTheme();
  const kind = KIND_META[step.kind];

  // The drag throttles itself on the UI thread and reports positions back in graph coordinates,
  // where the layer's scale must be divided back out of the screen travel.
  const start = useRef<Point>(p);
  // Fresh anchor whenever the card rests at a new spot; untouched mid-drag.
  useEffect(() => {
    if (!dragging) start.current = p;
  }, [p, dragging]);
  const move = useCallback(
    (dx: number, dy: number) => {
      onDragMove?.(step.id, { x: Math.round(start.current.x + dx / scale), y: Math.round(start.current.y + dy / scale) });
    },
    [onDragMove, step.id, scale]
  );
  const began = useCallback(() => onDragStart?.(step.id), [onDragStart, step.id]);
  const ended = useCallback(() => onDragEnd?.(step.id), [onDragEnd, step.id]);
  const last = useSharedValue(0);

  const drag = usePanGesture({
    minDistance: 5,
    maxPointers: 1,
    shouldCancelWhenOutside: false,
    onActivate: (e) => {
      'worklet';
      last.set(0);
      scheduleOnRN(began);
      scheduleOnRN(move, e.translationX, e.translationY);
    },
    onUpdate: (e) => {
      'worklet';
      const { translationX: tx, translationY: ty } = e;
      if (Math.abs(tx - last.get()) < 0.75 && Math.abs(ty - last.get()) < 0.75) return;
      last.set(tx);
      scheduleOnRN(move, tx, ty);
    },
    onFinalize: () => {
      'worklet';
      last.set(0);
      scheduleOnRN(ended);
    },
  });

  const toneColor = status ? runToneColor(status.tone, colors) : undefined;
  const border = dragging || selected ? colors.text : toneColor ?? (isSource ? colors.accentText : colors.border);

  const card = (
    <View
      style={[
        styles.card,
        {
          left: p.x - originX,
          top: p.y - originY,
          borderColor: border,
          backgroundColor: colors.surface,
          borderStyle: connecting && !readOnly ? 'dashed' : 'solid',
          opacity: status?.tone === 'skipped' ? 0.55 : 1,
          zIndex: dragging ? 4 : selected ? 3 : 1,
        },
      ]}
      pointerEvents="box-none"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${step.title || kind.blurb}, ${kind.blurb}`}
        accessibilityState={{ selected }}
        onPress={() => onPress?.(step.id)}
        style={styles.cardFace}
      >
        <View style={styles.cardTop}>
          <Feather name={kind.icon} size={13} color={kind.color(colors)} />
          <Text numberOfLines={1} style={[styles.cardKind, { color: colors.textTertiary }]}>
            {step.kind}
          </Text>
          <View style={styles.cardTopRight}>
            {status?.tone === 'running' ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : status ? (
              <RunToneIcon tone={status.tone} />
            ) : null}
            {!!status?.note && (
              <Text numberOfLines={1} style={[styles.cardNote, { color: colors.textTertiary }]}>
                {status.note}
              </Text>
            )}
          </View>
        </View>
        <Text numberOfLines={1} style={[styles.cardTitle, { color: colors.text }]}>
          {step.title || kind.blurb}
        </Text>
        <View style={styles.cardBottom}>
          <Text numberOfLines={1} style={[styles.cardDetail, { color: colors.textTertiary }]}>
            {stepDetail(step)}
          </Text>
          {!!step.model && (
            <Text numberOfLines={1} style={[styles.cardModel, { color: colors.textTertiary }]}>
              {step.model}
            </Text>
          )}
        </View>
      </Pressable>

      {/* Ports live on the card's edges, so they stay tappable at any zoom, unlike thin svg lines. */}
      {!readOnly && <View style={[styles.inDot, { backgroundColor: colors.border }]} pointerEvents="none" />}
      {!readOnly &&
        (step.kind === 'condition' ? (
          <>
            <Port label="T" top={CARD_H / 2 - 24} color={colors.success} onPress={() => onConnectFrom?.(step.id, 'true')} title="Start a true branch from this step" />
            <Port label="F" top={CARD_H / 2 + 4} color={colors.textTertiary} onPress={() => onConnectFrom?.(step.id, 'false')} title="Start a false branch from this step" />
          </>
        ) : (
          <Port label="+" top={CARD_H / 2 - 11} color={colors.accentText} onPress={() => onConnectFrom?.(step.id)} title={isSource ? 'Cancel the connection' : 'Connect this step to another'} />
        ))}
    </View>
  );

  if (readOnly) return card;
  return <GestureDetector gesture={drag}>{card}</GestureDetector>;
});

const Port = memo(function Port({ label, top, color, onPress, title }: { label: string; top: number; color: string; onPress: () => void; title: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={title}
      style={[styles.port, { top, borderColor: color, backgroundColor: colors.background }]}
    >
      <Text style={[styles.portText, { color }]}>{label}</Text>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  viewport: { overflow: 'hidden', borderRadius: 16, borderWidth: 1 },
  layer: { position: 'absolute' },
  empty: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', padding: 24 },
  emptyText: { fontSize: 13.5, textAlign: 'center', lineHeight: 19 },

  card: { position: 'absolute', width: CARD_W, height: CARD_H, borderRadius: 12, borderWidth: 1.5, padding: 9 },
  cardFace: { flex: 1, gap: 1 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  cardTopRight: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: 96 },
  cardKind: { fontSize: 10.5, fontWeight: '600', letterSpacing: 0.4, textTransform: 'uppercase', flexShrink: 1 },
  cardNote: { fontSize: 10.5, maxWidth: 60 },
  cardTitle: { fontSize: 14.5, fontWeight: '600' },
  cardBottom: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  cardDetail: { fontSize: 11.5, flex: 1 },
  cardModel: { fontSize: 10.5, fontFamily: fonts.mono, maxWidth: 84 },

  inDot: { position: 'absolute', left: -4, top: CARD_H / 2 - 3, width: 6, height: 6, borderRadius: 3 },
  port: { position: 'absolute', right: -10, width: 21, height: 21, borderRadius: 11, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  portText: { fontSize: 11, fontWeight: '700', marginTop: -0.5 },

  branchTag: { position: 'absolute', marginLeft: -19, marginTop: -9.5, width: 38, height: 19, borderRadius: 9.5, borderWidth: 1, alignItems: 'center', justifyContent: 'center', zIndex: 5 },
  branchTagText: { fontSize: 9.5, fontWeight: '700' },
  cutDot: { position: 'absolute', width: 16, height: 16, marginLeft: -8, marginTop: -8, alignItems: 'center', justifyContent: 'center', zIndex: 5 },
  cutDotInner: { width: 5, height: 5, borderRadius: 3, opacity: 0.7 },
});
