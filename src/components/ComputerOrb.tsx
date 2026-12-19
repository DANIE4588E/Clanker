import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as host from '@/lib/computer/host';
import type { OrbActivity, OrbState } from '@/lib/computer/types';
import { invoke } from '@/platform/tauri';

/**
 * The computer-use orb: a small Clanker head in its own always-on-top window (desktop/app/src/
 * overlay.rs), at the top left of the screen until dragged. Its face and ring show what the session
 * is doing, and the bar beside it always shows the current step and what the user last said. A click
 * opens it into a menu (microphone, open Clanker, stop), as does a question to allow. The window
 * never takes the keyboard focus and is left out of screenshots.
 *
 * It polls the host for the session (`/local/computer/orb`) and talks back through host commands,
 * which the page driving the session receives (lib/computer/orb). Web build only (the desktop app).
 */

const ORB = 76;
/** The orb with its bar (desktop/app/src/overlay.rs starts the window at this size). */
const BAR_W = 380;
const PANEL_W = 300;
const POLL_MS = 250;
const IDLE_POLL_MS = 1500;
/** How long the open menu stays after the mouse leaves it. */
const CLOSE_AFTER_LEAVE_MS = 1800;
/** After Stop, how long to wait for the session to wind down before the orb ends it itself. */
const STOP_GRACE_MS = 3000;

const BLUE = '#60a5fa';
const AMBER = '#fbbf24';
const GRAY = '#9ca3af';

const TONE: Record<OrbActivity, string> = {
  starting: BLUE,
  listening: BLUE,
  hearing: BLUE,
  thinking: BLUE,
  speaking: BLUE,
  acting: BLUE,
  working: BLUE,
  waiting: AMBER,
  paused: AMBER,
  muted: GRAY,
};

type Layout = { right: boolean; bottom: boolean };

function useOrbState() {
  const [state, setState] = useState<OrbState | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let downSince = 0;
    const tick = async () => {
      let armed = false;
      try {
        const next = await host.hostComputerOrb();
        if (stopped) return;
        armed = next.armed;
        setState(next);
        // No session for a while (the page that ran it went away): put the orb away.
        if (!next.armed) {
          downSince ||= Date.now();
          if (Date.now() - downSince > 2500) void invoke('orb_hide').catch(() => {});
        } else {
          downSince = 0;
        }
      } catch {
        // The host may be starting; try again on the next tick.
      }
      if (!stopped) timer = setTimeout(tick, armed ? POLL_MS : IDLE_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, []);
  return state;
}

export function ComputerOrb() {
  const state = useOrbState();
  useLayoutEffect(() => {
    document.getElementById('clanker-orb-startup')?.remove();
  }, []);
  const ui = state?.ui ?? null;
  const armed = !!state?.armed;
  const activity: OrbActivity = state?.takeover ? 'paused' : (ui?.activity ?? (armed ? 'working' : 'starting'));
  const title = state?.takeover ? 'Paused — you have control' : (ui?.title ?? 'Starting…');
  const caption = state?.caption ?? '';
  const ask = ui?.ask ?? null;
  // Started from the orb button: it listens, so the menu has the microphone and the transcript.
  const live = ui?.driver === 'live' || ui?.driver === 'voice';

  const [open, setOpen] = useState(false);
  const [layout, setLayout] = useState<Layout>({ right: false, bottom: false });
  const [stopping, setStopping] = useState(false);
  // Muting shows at once, until the published state changes to catch up.
  const [mutedLocal, setMutedLocal] = useState<boolean | null>(null);
  const uiMuted = !!ui?.muted;
  const [prevUiMuted, setPrevUiMuted] = useState(uiMuted);
  if (uiMuted !== prevUiMuted) {
    setPrevUiMuted(uiMuted);
    setMutedLocal(null);
  }
  const muted = mutedLocal ?? uiMuted;

  // A new session starts closed.
  const [prevArmed, setPrevArmed] = useState(false);
  if (armed !== prevArmed) {
    setPrevArmed(armed);
    if (armed) {
      setOpen(false);
      setStopping(false);
      setMutedLocal(null);
    }
  }

  // A question opens the menu by itself, and closes it again once answered.
  const askId = ask?.id ?? null;
  const [prevAskId, setPrevAskId] = useState<string | null>(null);
  const [openedForAsk, setOpenedForAsk] = useState(false);
  if (askId !== prevAskId) {
    setPrevAskId(askId);
    if (askId && !open) {
      setOpen(true);
      setOpenedForAsk(true);
    } else if (!askId && openedForAsk) {
      setOpen(false);
      setOpenedForAsk(false);
    }
  }

  // Size the window: the orb and its bar, or the open menu as measured (again when it changes).
  const panelRef = useRef<HTMLDivElement | null>(null);
  const sent = useRef<{ w: number; h: number } | null>(null);
  const settling = useRef(false);
  const send = useCallback((w: number, h: number) => {
    if (sent.current && sent.current.w === w && Math.abs(sent.current.h - h) < 2) return;
    sent.current = { w, h };
    invoke<Layout>('orb_layout', { width: w, height: h })
      .then((next) => {
        setLayout(next);
        settling.current = true;
      })
      .catch(() => {});
  }, []);
  useLayoutEffect(() => {
    if (!open) {
      send(BAR_W, ORB);
      return;
    }
    const measure = () => {
      const h = Math.ceil(panelRef.current?.offsetHeight ?? 0);
      if (h) send(PANEL_W, h);
    };
    measure();
    const node = panelRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, send]);
  // Dragged somewhere new (and let go), the bar may need to open to the other side of the orb.
  const lastPos = useRef('');
  const pendingPos = useRef('');
  useEffect(() => {
    const timer = setInterval(() => {
      const key = `${window.screenX},${window.screenY}`;
      if (settling.current || !lastPos.current) {
        settling.current = false;
        lastPos.current = key;
        pendingPos.current = '';
        return;
      }
      if (key === lastPos.current) {
        pendingPos.current = '';
        return;
      }
      // Wait until it has stayed put for a moment: it may still be moving.
      if (pendingPos.current !== key) {
        pendingPos.current = key;
        return;
      }
      lastPos.current = key;
      pendingPos.current = '';
      const size = sent.current;
      if (size) {
        sent.current = null;
        send(size.w, size.h);
      }
    }, 350);
    return () => clearInterval(timer);
  }, [send]);

  // Closes on its own a moment after the mouse leaves (the window never gets focus, so no blur).
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelLeave = () => {
    if (leaveTimer.current) clearTimeout(leaveTimer.current);
    leaveTimer.current = null;
  };
  const onLeave = () => {
    cancelLeave();
    if (!open || ask) return;
    leaveTimer.current = setTimeout(() => setOpen(false), CLOSE_AFTER_LEAVE_MS);
  };
  useEffect(() => cancelLeave, []);

  // Press and release opens the menu; press and move drags the orb (the OS moves the window).
  const press = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    press.current = { x: e.screenX, y: e.screenY };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p || open) return;
    if (Math.hypot(e.screenX - p.x, e.screenY - p.y) > 4) {
      press.current = null;
      void invoke('orb_drag').catch(() => {});
    }
  };
  const onPointerUp = () => {
    if (!press.current) return;
    press.current = null;
    cancelLeave();
    setOpen((o) => !o);
  };

  const stop = () => {
    setStopping(true);
    void host.hostComputerStop().catch(() => {});
    // If the page running the session doesn't wind it down (it is busy or gone), end it here and
    // bring Clanker back, so Stop always gets the user out.
    setTimeout(() => {
      void host
        .hostComputerOrb()
        .then((s) => {
          if (!s.armed) return;
          void host.hostComputerSession(false).catch(() => {});
          void invoke('computer_show_main').catch(() => {});
          void invoke('orb_hide').catch(() => {});
        })
        .catch(() => {});
    }, STOP_GRACE_MS);
  };
  const toggleMute = () => {
    const next = !muted;
    setMutedLocal(next);
    void host.hostComputerCommand({ cmd: 'mute', value: next }).catch(() => setMutedLocal(null));
  };
  const resume = () => {
    void host.hostComputerResume().catch(() => {});
  };
  const openClanker = () => {
    void invoke('computer_show_main').catch(() => {});
    setOpen(false);
  };
  const answer = (value: string) => {
    if (!ask) return;
    void host.hostComputerCommand({ cmd: 'answer', id: ask.id, value }).catch(() => {});
  };

  const tone = TONE[activity];
  const pressHandlers = { onPointerDown, onPointerMove, onPointerUp };
  const orb = (
    <div
      className="co-orb-hit"
      data-activity={activity}
      style={{ ['--tone' as string]: tone }}
      {...(open ? pressHandlers : {})}
      role="button"
      aria-label={open ? 'Close the Clanker menu' : `Clanker: ${title}. Open menu`}
    >
      <div className="co-ring" />
      <div className="co-ripple" />
      <div className="co-ripple co-ripple-2" />
      <div className="co-spin" />
      <div className="co-orb">
        <Face activity={activity} tone={tone} />
      </div>
      {(activity === 'muted' || activity === 'paused' || activity === 'waiting') && (
        <div className="co-badge">
          <Icon name={activity === 'muted' ? 'mic-off' : activity === 'paused' ? 'pause' : 'alert'} size={11} color="#111" />
        </div>
      )}
    </div>
  );

  return (
    <div className="co-root" onPointerEnter={cancelLeave} onPointerLeave={onLeave}>
      <style>{CSS}</style>
      {!open ? (
        // The orb and its bar: the step it's on and what you said, always in view. Click for the
        // menu, drag to move.
        <div
          className={`co-bar${layout.right ? ' co-right' : ''}`}
          style={{ [layout.right ? 'right' : 'left']: 0, [layout.bottom ? 'bottom' : 'top']: 0 }}
          title="Click for options, drag to move"
          {...pressHandlers}
        >
          {orb}
          <div className="co-bubble">
            <div className="co-bubble-title" style={{ color: tone === GRAY ? '#e5e5e5' : tone }}>
              {stopping ? 'Stopping…' : title}
            </div>
            {!!caption && <div className="co-bubble-line">{caption}</div>}
            {live && !!ui?.heard && (
              <div className="co-bubble-line co-bubble-you">
                <span className="co-who-inline">You</span> {ui.heard}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div
          ref={panelRef}
          className={`co-panel${layout.right ? ' co-right' : ''}${layout.bottom ? ' co-bottom' : ''}`}
          style={{ [layout.right ? 'right' : 'left']: 0, [layout.bottom ? 'bottom' : 'top']: 0 }}
        >
          <div className="co-head">
            {orb}
            <div className="co-head-text">
              <div className="co-title" style={{ color: tone === GRAY ? '#e5e5e5' : tone }}>
                {stopping ? 'Stopping…' : title}
              </div>
              {!!caption && <div className="co-caption">{caption}</div>}
            </div>
          </div>
          <div className="co-body">
            {live && (!!ui?.heard || !!ui?.said) && (
              <div className="co-transcript">
                {!!ui?.heard && (
                  <div className="co-line">
                    <span className="co-who">You</span>
                    <span className="co-said co-clamp-2">{ui.heard}</span>
                  </div>
                )}
                {!!ui?.said && (
                  <div className="co-line">
                    <span className="co-who">Clanker</span>
                    <span className="co-said co-clamp-3">{ui.said}</span>
                  </div>
                )}
              </div>
            )}
            {ask && (
              <div className="co-ask">
                <div className="co-ask-title">{ask.title}</div>
                <div className="co-ask-message">{ask.message}</div>
                <div className="co-ask-buttons">
                  {ask.choices.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      className={`co-btn ${c.value === 'yes' ? 'co-btn-primary' : c.value === 'no' ? 'co-btn-quiet' : ''}`}
                      onClick={() => answer(c.value)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="co-menu">
              {activity === 'paused' && <MenuItem icon="play" label="Resume" onPress={resume} />}
              {live && <MenuItem icon={muted ? 'mic' : 'mic-off'} label={muted ? 'Turn microphone on' : 'Mute microphone'} onPress={toggleMute} />}
              <MenuItem icon="maximize-2" label="Open Clanker" onPress={openClanker} />
              <MenuItem icon="square" label={stopping ? 'Stopping…' : 'Stop'} hint="Esc Esc" danger onPress={stop} disabled={stopping} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  hint,
  danger,
  disabled,
  onPress,
}: {
  icon: IconName;
  label: string;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <button type="button" className={`co-item${danger ? ' co-item-danger' : ''}`} onClick={onPress} disabled={disabled}>
      <Icon name={icon} size={15} color={danger ? AMBER : '#d4d4d4'} />
      <span className="co-item-label">{label}</span>
      {!!hint && <span className="co-item-hint">{hint}</span>}
    </button>
  );
}

type IconName = 'mic' | 'mic-off' | 'maximize-2' | 'square' | 'play' | 'pause' | 'alert';

/** Feather's shapes, drawn inline: the orb is a window of its own and shouldn't wait on the icon font. */
const ICON_PATHS: Record<IconName, string[]> = {
  mic: ['M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z', 'M19 10v2a7 7 0 0 1-14 0v-2', 'M12 19v4', 'M8 23h8'],
  'mic-off': ['M1 1l22 22', 'M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6', 'M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23', 'M12 19v4', 'M8 23h8'],
  'maximize-2': ['M15 3h6v6', 'M9 21H3v-6', 'M21 3l-7 7', 'M3 21l7-7'],
  square: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z'],
  play: ['M5 3l14 9-14 9V3z'],
  pause: ['M6 4h4v16H6z', 'M14 4h4v16h-4z'],
  alert: ['M12 7v6', 'M12 17h.01'],
};

function Icon({ name, size, color }: { name: IconName; size: number; color: string }) {
  const thick = name === 'alert' || name === 'pause';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={thick ? 3.2 : 2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ICON_PATHS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** The Clanker head (assets/icon.png), with a face for each activity. */
function Face({ activity, tone }: { activity: OrbActivity; tone: string }) {
  const ink = '#0e0e11';
  const head = '#f4f4f5';
  const closed = activity === 'paused' || activity === 'muted';
  const busy = activity === 'acting' || activity === 'working';
  const wide = activity === 'hearing';
  return (
    <svg viewBox="0 0 100 100" width={46} height={46} className={`co-face co-face-${activity}`} aria-hidden>
      <path d="M50 37 V26 Q50 19 57 19 Q63 19 65 26" stroke={head} strokeWidth={4.5} fill="none" strokeLinecap="round" />
      <circle className="co-tip" cx={65.5} cy={30} r={5} fill={tone} />
      <rect x={17} y={50} width={9} height={17} rx={4} fill={head} />
      <rect x={74} y={50} width={9} height={17} rx={4} fill={head} />
      <rect x={23} y={36} width={54} height={45} rx={15} fill={head} />
      {closed ? (
        <g stroke={ink} strokeWidth={4} strokeLinecap="round" fill="none">
          <path d="M33 57 Q39 62 45 57" />
          <path d="M55 57 Q61 62 67 57" />
        </g>
      ) : (
        <g className="co-eyes">
          <ellipse cx={39} cy={56} rx={wide ? 6.5 : 5.5} ry={wide ? 7.5 : 6.5} fill={ink} />
          <ellipse cx={61} cy={56} rx={wide ? 6.5 : 5.5} ry={wide ? 7.5 : 6.5} fill={ink} />
        </g>
      )}
      {activity === 'waiting' && <path d="M54 46 L67 43.5" stroke={ink} strokeWidth={3.5} strokeLinecap="round" />}
      {activity === 'speaking' ? (
        <ellipse className="co-mouth-talk" cx={50} cy={70} rx={6} ry={3.5} fill={ink} />
      ) : busy || closed || activity === 'waiting' ? (
        <path d="M44 70.5 H56" stroke={ink} strokeWidth={3.5} strokeLinecap="round" />
      ) : (
        <path d="M43 69 Q50 74 57 69" stroke={ink} strokeWidth={3.5} strokeLinecap="round" fill="none" />
      )}
    </svg>
  );
}

const CSS = `
.co-root { position: fixed; inset: 0; overflow: hidden; font-family: system-ui, "Segoe UI", sans-serif; user-select: none; -webkit-user-select: none; }
.co-bar { position: absolute; width: ${BAR_W}px; height: ${ORB}px; display: flex; align-items: center; cursor: pointer; touch-action: none; }
.co-bar.co-right { flex-direction: row-reverse; }
.co-bar .co-orb-hit { z-index: 1; }
.co-bubble {
  flex: 1; min-width: 0; height: 62px; box-sizing: border-box; margin-left: -16px; padding: 0 16px 0 22px;
  display: flex; flex-direction: column; justify-content: center; gap: 1px;
  background: rgba(19, 19, 23, 0.95); border: 1px solid rgba(255,255,255,0.13); border-radius: 18px;
}
.co-bar.co-right .co-bubble { margin-left: 0; margin-right: -16px; padding: 0 22px 0 16px; text-align: right; }
.co-bubble-title { font-size: 12.5px; font-weight: 650; line-height: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.co-bubble-line { font-size: 12px; line-height: 16px; color: #d4d4d8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.co-bubble-you { color: #a1a1aa; }
.co-who-inline { color: #71717a; font-weight: 600; margin-right: 2px; }
.co-orb-hit { position: relative; width: ${ORB}px; height: ${ORB}px; flex: none; display: flex; align-items: center; justify-content: center; cursor: pointer; touch-action: none; }
.co-orb {
  position: relative; width: 52px; height: 52px; border-radius: 50%;
  background: radial-gradient(circle at 34% 28%, #2b2b33 0%, #141418 62%, #0b0b0d 100%);
  box-shadow: inset 0 0 0 1px rgba(255,255,255,0.14), inset 0 1px 0 rgba(255,255,255,0.18);
  display: flex; align-items: center; justify-content: center;
  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.co-orb-hit:hover .co-orb { transform: scale(1.06); }
.co-orb-hit:active .co-orb { transform: scale(0.95); }
.co-ring, .co-ripple, .co-spin { position: absolute; width: 58px; height: 58px; border-radius: 50%; pointer-events: none; box-sizing: border-box; }
.co-ring { border: 2px solid var(--tone); opacity: 0.55; transition: opacity 200ms, border-width 200ms; }
.co-ripple, .co-spin { opacity: 0; }

[data-activity="listening"] .co-ring { animation: co-breathe 2.8s ease-in-out infinite; }
[data-activity="hearing"] .co-ring { border-width: 3px; opacity: 1; animation: co-pulse 0.7s ease-in-out infinite alternate; box-shadow: 0 0 14px var(--tone); }
[data-activity="speaking"] .co-ring { opacity: 0.9; }
[data-activity="speaking"] .co-ripple { border: 2px solid var(--tone); animation: co-ripple 1.6s ease-out infinite; }
[data-activity="speaking"] .co-ripple-2 { animation-delay: 0.8s; }
[data-activity="acting"] .co-ring, [data-activity="working"] .co-ring, [data-activity="starting"] .co-ring { opacity: 0.18; }
[data-activity="acting"] .co-spin, [data-activity="working"] .co-spin, [data-activity="starting"] .co-spin {
  opacity: 1;
  background: conic-gradient(from 0deg, transparent 0 55%, var(--tone) 100%);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 3px));
  animation: co-spin 0.9s linear infinite;
}
[data-activity="thinking"] .co-ring { opacity: 0.18; }
[data-activity="thinking"] .co-spin {
  opacity: 0.8;
  background: conic-gradient(from 0deg, transparent 0 70%, var(--tone) 100%);
  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
  mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 2px));
  animation: co-spin 1.4s linear infinite;
}
[data-activity="starting"] .co-spin { animation-duration: 1.6s; opacity: 0.6; }
[data-activity="waiting"] .co-ring { border-width: 3px; opacity: 1; animation: co-pulse 0.9s ease-in-out infinite alternate; box-shadow: 0 0 14px var(--tone); }
[data-activity="paused"] .co-ring { opacity: 0.9; border-style: dashed; }
[data-activity="muted"] .co-ring { opacity: 0.4; }

.co-badge { position: absolute; right: 12px; bottom: 12px; width: 18px; height: 18px; border-radius: 9px; background: var(--tone); display: flex; align-items: center; justify-content: center; box-shadow: 0 0 0 2px #111; }

.co-face { overflow: visible; }
.co-tip { filter: drop-shadow(0 0 3px var(--tone)); }
.co-eyes ellipse { transform-box: fill-box; transform-origin: center; animation: co-blink 4.6s infinite; }
.co-face-starting .co-eyes ellipse { animation-duration: 1.4s; }
.co-face-acting .co-eyes, .co-face-working .co-eyes { animation: co-look 2.4s ease-in-out infinite; }
.co-face-thinking .co-eyes { transform: translateY(-3px); }
.co-mouth-talk { transform-box: fill-box; transform-origin: center; animation: co-talk 0.32s ease-in-out infinite alternate; }

@keyframes co-breathe { 0%, 100% { opacity: 0.35; transform: scale(1); } 50% { opacity: 0.85; transform: scale(1.04); } }
@keyframes co-pulse { from { transform: scale(1); } to { transform: scale(1.09); } }
@keyframes co-ripple { 0% { transform: scale(1); opacity: 0.8; } 100% { transform: scale(1.3); opacity: 0; } }
@keyframes co-spin { to { transform: rotate(360deg); } }
@keyframes co-blink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(0.12); } }
@keyframes co-look { 0%, 100% { transform: translateX(0); } 30% { transform: translateX(-3px); } 70% { transform: translateX(3px); } }
@keyframes co-talk { from { transform: scaleY(0.35); } to { transform: scaleY(1.15); } }
@media (prefers-reduced-motion: reduce) {
  .co-ring, .co-ripple, .co-spin, .co-eyes ellipse, .co-eyes, .co-mouth-talk { animation: none !important; }
}

.co-panel {
  position: absolute; width: ${PANEL_W}px; box-sizing: border-box; display: flex; flex-direction: column;
  background: rgba(19, 19, 23, 0.97); border: 1px solid rgba(255,255,255,0.13); border-radius: 22px;
  color: #f4f4f5; animation: co-in 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@keyframes co-in { from { opacity: 0; } to { opacity: 1; } }
.co-head { display: flex; align-items: center; }
.co-head-text { flex: 1; min-width: 0; padding: 0 14px 0 2px; }
.co-right .co-head { flex-direction: row-reverse; }
.co-right .co-head-text { padding: 0 2px 0 14px; text-align: right; }
.co-bottom { flex-direction: column-reverse; }
.co-bottom .co-body { padding: 10px 10px 0; }
.co-title { font-size: 14px; font-weight: 650; letter-spacing: -0.01em; }
.co-caption { margin-top: 2px; font-size: 12px; line-height: 16px; color: #a1a1aa; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.co-body { padding: 0 10px 10px; display: flex; flex-direction: column; gap: 8px; }
.co-transcript { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; border-radius: 14px; background: rgba(255,255,255,0.05); }
.co-line { display: flex; gap: 8px; font-size: 12.5px; line-height: 17px; }
.co-who { flex: none; width: 46px; color: #71717a; font-weight: 600; }
.co-said { color: #e4e4e7; display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; }
.co-clamp-2 { -webkit-line-clamp: 2; }
.co-clamp-3 { -webkit-line-clamp: 3; }
.co-ask { padding: 10px; border-radius: 14px; background: rgba(251,191,36,0.09); border: 1px solid rgba(251,191,36,0.35); }
.co-ask-title { font-size: 13px; font-weight: 650; color: ${AMBER}; }
.co-ask-message { margin-top: 4px; font-size: 12.5px; line-height: 17px; color: #e4e4e7; white-space: pre-wrap; display: -webkit-box; -webkit-line-clamp: 6; -webkit-box-orient: vertical; overflow: hidden; }
.co-ask-buttons { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 6px; }
.co-btn {
  font: inherit; font-size: 12.5px; font-weight: 600; height: 30px; padding: 0 12px; border-radius: 15px; cursor: pointer;
  color: #f4f4f5; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.16);
  transition: background 120ms, transform 120ms;
}
.co-btn:hover { background: rgba(255,255,255,0.14); }
.co-btn:active { transform: scale(0.97); }
.co-btn-primary { background: ${AMBER}; border-color: ${AMBER}; color: #111; }
.co-btn-primary:hover { background: #fcd34d; }
.co-btn-quiet { background: transparent; }
.co-menu { display: flex; flex-direction: column; gap: 2px; }
.co-item {
  font: inherit; display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 10px; border-radius: 11px;
  background: transparent; border: none; color: #e4e4e7; cursor: pointer; text-align: left; font-size: 13px; font-weight: 500;
  transition: background 120ms;
}
.co-item:hover { background: rgba(255,255,255,0.08); }
.co-item:active { background: rgba(255,255,255,0.12); }
.co-item:disabled { opacity: 0.5; cursor: default; }
.co-item-label { flex: 1; }
.co-item-hint { font-size: 11px; color: #71717a; }
.co-item-danger { color: ${AMBER}; }
.co-item-danger:hover { background: rgba(251,191,36,0.12); }
`;
