import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ComputerOrb } from '@/components/ComputerOrb';
import * as host from '@/lib/computer/host';
import type { ComputerState, MonitorInfo, ResolvedMark } from '@/lib/computer/types';

/**
 * The computer-use overlay, shown by the desktop app in two borderless always-on-top windows:
 * `?part=canvas` covers the monitor being worked on (transparent and click-through) and draws the
 * model's marks (computer_annotate); it is only on screen while there are some. `?part=orb` is the
 * session's draggable orb with its menu (components/ComputerOrb).
 */

/** Fast while marks are up, slow otherwise (the window is hidden then, but its page still runs). */
const POLL_MS = 200;
const IDLE_POLL_MS = 1000;
const MARK = '#fbbf24';

function useComputerState() {
  const [state, setState] = useState<ComputerState | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      let marks = false;
      try {
        const next = await host.hostComputerState(0, false);
        if (stopped) return;
        marks = next.armed && next.annotations.length > 0;
        setState(next);
      } catch {
        // The host may be starting; try again on the next tick.
      }
      if (!stopped) timer = setTimeout(tick, marks ? POLL_MS : IDLE_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return state;
}

type ViewRef = React.ComponentRef<typeof View>;

const CLEAR_ATTR = 'data-clanker-clear';

/**
 * Clears the backgrounds of the page wrappers (the Tauri window is transparent; the app's aren't).
 * An `!important` stylesheet rather than inline styles: the root layout's effect runs after this one
 * and paints `body` with the theme (expo-system-ui), which would turn the whole window black.
 */
function transparentizePage(node: HTMLElement | null): () => void {
  const touched: HTMLElement[] = [];
  let el: HTMLElement | null = node;
  while (el) {
    el.setAttribute(CLEAR_ATTR, '');
    touched.push(el);
    el = el.parentElement;
  }
  const sheet = document.createElement('style');
  sheet.textContent = `html, body, [${CLEAR_ATTR}] { background: transparent !important; } body { overflow: hidden !important; }`;
  document.head.appendChild(sheet);
  return () => {
    touched.forEach((n) => n.removeAttribute(CLEAR_ATTR));
    sheet.remove();
  };
}

function useTransparentPage(rootRef: React.RefObject<ViewRef | null>) {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    return transparentizePage(rootRef.current as unknown as HTMLElement | null);
  }, [rootRef]);
}

export default function OverlayScreen() {
  const params = useLocalSearchParams<{ part?: string }>();
  return params.part === 'orb' ? <OrbOverlay /> : <CanvasOverlay />;
}

// ---- Canvas (marks) ---------------------------------------------------------------------------

const CSS = `
.clanker-arrow { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; }
`;

function CanvasOverlay() {
  const rootRef = useRef<ViewRef | null>(null);
  useTransparentPage(rootRef);
  const state = useComputerState();
  const monitor = state?.monitor ?? null;
  if (!state?.armed || !monitor) return <View ref={rootRef} style={styles.fill} />;
  const arrows = state.annotations.filter((a) => a.shape === 'arrow');
  return (
    <View ref={rootRef} style={styles.fill} pointerEvents="none">
      {React.createElement('style', null, CSS)}
      {arrows.length > 0 && (
        <svg className="clanker-arrow">
          {arrows.map((a) => (
            <Arrow key={a.id} mark={a} monitor={monitor} />
          ))}
        </svg>
      )}
      {state.annotations
        .filter((a) => a.shape !== 'arrow')
        .map((a) => (
          <Mark key={a.id} mark={a} monitor={monitor} />
        ))}
    </View>
  );
}

function Mark({ mark, monitor }: { mark: ResolvedMark; monitor: MonitorInfo }) {
  const s = monitor.scale || 1;
  const left = (mark.x - monitor.x) / s;
  const top = (mark.y - monitor.y) / s;
  const width = mark.w / s;
  const height = mark.h / s;
  if (mark.shape === 'label') {
    return (
      <View style={[styles.label, { left, top: top - 14 }]}>
        <Text style={styles.labelText}>{mark.text ?? 'Here'}</Text>
      </View>
    );
  }
  if (mark.shape === 'arrow') return null;
  return (
    <View
      style={[
        styles.mark,
        { left, top, width, height, borderRadius: mark.shape === 'circle' ? Math.min(width, height) / 2 : 10 },
        !!mark.text && styles.markWithText,
      ]}
    >
      {!!mark.text && (
        <View style={styles.markTag}>
          <Text style={styles.labelText}>{mark.text}</Text>
        </View>
      )}
    </View>
  );
}

function Arrow({ mark, monitor }: { mark: ResolvedMark; monitor: MonitorInfo }) {
  const s = monitor.scale || 1;
  const x1 = (mark.x - monitor.x) / s;
  const y1 = (mark.y - monitor.y) / s;
  const x2 = (mark.x + mark.w - monitor.x) / s;
  const y2 = (mark.y + mark.h - monitor.y) / s;
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const size = 16;
  const a1x = x2 - size * Math.cos(angle - Math.PI / 7);
  const a1y = y2 - size * Math.sin(angle - Math.PI / 7);
  const a2x = x2 - size * Math.cos(angle + Math.PI / 7);
  const a2y = y2 - size * Math.sin(angle + Math.PI / 7);
  return (
    <g>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={MARK} strokeWidth={5} strokeLinecap="round" />
      <polygon points={`${x2},${y2} ${a1x},${a1y} ${a2x},${a2y}`} fill={MARK} />
    </g>
  );
}

// ---- Orb ------------------------------------------------------------------------------------------

function OrbOverlay() {
  const rootRef = useRef<ViewRef | null>(null);
  useTransparentPage(rootRef);
  return (
    <View ref={rootRef} style={styles.fill}>
      <ComputerOrb />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: 'transparent' },
  mark: {
    position: 'absolute',
    borderWidth: 3,
    borderColor: MARK,
    backgroundColor: 'rgba(251, 191, 36, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  markWithText: { justifyContent: 'flex-end' },
  markTag: { backgroundColor: 'rgba(20, 20, 20, 0.88)', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, marginBottom: -30 },
  label: { position: 'absolute', backgroundColor: 'rgba(20, 20, 20, 0.9)', borderColor: MARK, borderWidth: 2, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 },
  labelText: { color: '#fafafa', fontSize: 14, fontWeight: '700' },
});
