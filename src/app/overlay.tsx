import React, { useEffect, useRef, useState } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Feather from '@expo/vector-icons/Feather';
import { useLocalSearchParams } from 'expo-router';
import * as host from '@/lib/computer/host';
import type { ComputerState, MonitorInfo, ResolvedMark } from '@/lib/computer/types';
import { useSettings } from '@/store/settings';

/**
 * The computer-use overlay, shown by the desktop app in two borderless always-on-top windows:
 * `?part=canvas` covers the monitor being worked on (transparent and click-through) and draws the
 * model's marks, the ring where it is about to click, and the optional live preview; `?part=pill`
 * is the small clickable strip with the caption and Stop / Resume.
 */

const POLL_MS = 180;
const ACCENT = '#60a5fa';
const MARK = '#fbbf24';

function useComputerState() {
  const [state, setState] = useState<ComputerState | null>(null);
  const frameSeq = useRef(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const next = await host.hostComputerState(frameSeq.current);
        if (stopped) return;
        if (next.frame) frameSeq.current = next.frame.seq;
        setState((prev) => ({ ...next, frame: next.frame ?? prev?.frame ?? null }));
      } catch {
        // The host may be starting; try again on the next tick.
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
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

/** Clears the backgrounds of the page wrappers (the Tauri window is transparent; the app's aren't). */
function transparentizePage(node: HTMLElement | null): () => void {
  const touched: HTMLElement[] = [];
  let el: HTMLElement | null = node;
  while (el) {
    el.style.setProperty('background', 'transparent');
    el.style.setProperty('background-color', 'transparent');
    touched.push(el);
    el = el.parentElement;
  }
  document.documentElement.style.setProperty('background', 'transparent');
  document.body.style.setProperty('overflow', 'hidden');
  return () => {
    touched.forEach((n) => {
      n.style.removeProperty('background');
      n.style.removeProperty('background-color');
    });
    document.documentElement.style.removeProperty('background');
    document.body.style.removeProperty('overflow');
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
  return params.part === 'pill' ? <PillOverlay /> : <CanvasOverlay />;
}

// ---- Canvas (marks, ring, preview) ---------------------------------------------------------------

const CSS = `
.clanker-ring {
  position: absolute;
  border-radius: 50%;
  border: 2.5px solid ${ACCENT};
  box-shadow: 0 0 0 2px rgba(96,165,250,0.25), 0 0 16px rgba(96,165,250,0.7);
  animation: clanker-ping 1s ease-out infinite;
  box-sizing: border-box;
}
@keyframes clanker-ping {
  0% { transform: scale(0.8); opacity: 1; }
  70% { transform: scale(1.7); opacity: 0.25; }
  100% { transform: scale(1.9); opacity: 0; }
}
.clanker-arrow { position: absolute; left: 0; top: 0; width: 100%; height: 100%; overflow: visible; }
`;

function CanvasOverlay() {
  const rootRef = useRef<ViewRef | null>(null);
  useTransparentPage(rootRef);
  const state = useComputerState();
  const preview = useSettings((s) => s.computer.preview);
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
      {state.cursorTarget && (
        <div
          className="clanker-ring"
          style={{
            left: (state.cursorTarget.x - monitor.x) / (monitor.scale || 1) - 17,
            top: (state.cursorTarget.y - monitor.y) / (monitor.scale || 1) - 17,
            width: 34,
            height: 34,
          }}
        />
      )}
      {preview && state.frame && <Preview frame={state.frame} />}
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

function Preview({ frame }: { frame: NonNullable<ComputerState['frame']> }) {
  const width = 360;
  const height = Math.max(40, Math.round((width * frame.height) / frame.width));
  return (
    <View style={[styles.preview, { width, height }]}>
      <Image source={{ uri: `data:image/jpeg;base64,${frame.jpeg}` }} style={{ width, height }} resizeMode="contain" />
    </View>
  );
}

// ---- Pill (caption, Stop, Resume) -----------------------------------------------------------------

function PillOverlay() {
  const rootRef = useRef<ViewRef | null>(null);
  useTransparentPage(rootRef);
  const state = useComputerState();
  const armed = !!state?.armed;
  const paused = !!state?.takeover;
  const waiting = /^Waiting for you/.test(state?.caption ?? '');
  const stop = () => {
    void host.hostComputerStop().catch(() => {});
  };
  const resume = () => {
    void host.hostComputerResume().catch(() => {});
  };
  if (!armed) return <View ref={rootRef} style={styles.fill} pointerEvents="none" />;
  const title = paused ? 'Paused — you have control' : waiting ? 'Waiting for your answer in Clanker' : 'Clanker is using the computer';
  return (
    <View ref={rootRef} style={styles.pillWrap}>
      <View style={styles.pill}>
        <View style={[styles.dot, { backgroundColor: paused || waiting ? MARK : ACCENT }]} />
        <View style={styles.pillText}>
          <Text style={styles.pillTitle} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.pillCaption} numberOfLines={1}>
            {state?.caption || 'Working…'}
          </Text>
        </View>
        {paused && (
          <Pressable onPress={resume} style={({ pressed }) => [styles.btn, pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel="Resume">
            <Feather name="play" size={13} color="#f5f5f5" />
            <Text style={styles.btnText}>Resume</Text>
          </Pressable>
        )}
        <Pressable onPress={stop} style={({ pressed }) => [styles.btn, styles.stopBtn, pressed && { opacity: 0.7 }]} accessibilityRole="button" accessibilityLabel="Stop computer use">
          <Feather name="square" size={11} color="#111" />
          <Text style={[styles.btnText, { color: '#111' }]}>Stop</Text>
        </Pressable>
      </View>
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
  preview: {
    position: 'absolute',
    right: 18,
    bottom: 18,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    backgroundColor: 'rgba(0,0,0,0.75)',
    boxShadow: '0 6px 24px rgba(0,0,0,0.45)',
  },
  pillWrap: { flex: 1, backgroundColor: 'transparent', justifyContent: 'center', paddingHorizontal: 6 },
  pill: {
    flex: 1,
    maxHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 16,
    paddingRight: 8,
    borderRadius: 29,
    backgroundColor: 'rgba(18, 18, 21, 0.95)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  pillText: { flex: 1, minWidth: 0 },
  pillTitle: { color: '#f5f5f5', fontSize: 13, fontWeight: '700' },
  pillCaption: { color: '#a3a3a3', fontSize: 12 },
  btn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  stopBtn: { backgroundColor: '#fbbf24' },
  btnText: { color: '#f5f5f5', fontSize: 13, fontWeight: '700' },
});
