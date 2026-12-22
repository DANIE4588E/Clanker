import * as Clipboard from 'expo-clipboard';
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector, type TouchData } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';
import { scheduleOnRN } from 'react-native-worklets';
import { askAbout, askInSideChat, useSideChatToAsk } from '@/lib/ask';
import { submitMessage } from '@/lib/chat';
import * as Haptics from '@/lib/haptics';
import { inputPlace } from '@/lib/savedInput';
import { useTheme } from '@/lib/theme';
import { WIDGET_BASE_URL, widgetPage } from '@/lib/widget';
import { checkWidgetCopy, checkWidgetSend, widgetUserActed } from '@/lib/widgetActions';
import { useWidgetState, WIDGET_STATE_MAX } from '@/store/widgets';
import { ChatListGestures } from './chatGestures';
import { useDrawerGestures } from './drawerGestures';
import { useInSideChat, useTextSelection } from './SelectionArea';
import { hashKey, useStudyReply } from './study/shared';

// Tall enough for a long quiz or answer sheet; past this the page is clipped.
const MAX_HEIGHT = 5000;
const MIN_HEIGHT = 24;
/** How long after a touch the widget may send, copy or open a link for the user. */
const GESTURE_MS = 4000;
/** How long a refused or failed send or copy stays under the card. */
const ACTION_ERROR_MS = 6000;
/** How far outside a slider or other drag zone a finger still lands on it, in dp. */
const ZONE_SLOP = 6;
const MAX_ZONES = 200;

/** The phone's toolbar over text selected in a widget, in place of the system's. */
const SELECTION_MENU = [
  { label: 'Copy', key: 'copy' },
  { label: 'Ask Clanker', key: 'ask' },
];
/** With a side chat on screen: in the chat, and in the side chat's own thread. */
const SELECTION_MENU_SIDE = [...SELECTION_MENU, { label: 'Ask in side chat', key: 'side' }];
const SELECTION_MENU_IN_SIDE = [...SELECTION_MENU, { label: 'Ask again here', key: 'side' }];

// Heights already measured, so a widget scrolled back into view takes its size at once.
const heights = new Map<string, number>();

/** Where the page's drags go, as [x, y, width, height] rects in the widget's own coordinates. */
type Zones = { drag: number[][]; side: number[][] };
const NO_ZONES: Zones = { drag: [], side: [] };

/** The touch the widget is following (see the gesture in Widget). */
const IDLE = 0;
/** On a slider or draggable thing, not moved yet. */
const PRESSED = 1;
/** Dragging one, the touch passed into the page. */
const DRAGGING = 2;
/** On a sideways scroller, direction not known yet. */
const SIDEWAYS = 3;
/** Swiping a sideways scroller sideways. */
const SWIPING = 4;
/** How far a finger on a sideways scroller moves before its direction counts, in dp. */
const SIDEWAYS_DECIDE = 6;

type Phase = 'start' | 'move' | 'end' | 'cancel';

/**
 * A widget's line to its page for touches: it remembers when the user last touched the widget (a
 * send, copy or link is honoured only right after), and passes a drag the gesture took into the
 * page, at most one move a frame.
 */
class TouchRelay {
  private web: WebView<object> | null = null;
  private touchedAt = 0;
  private move: [number, number] | null = null;

  attach = (web: WebView<object> | null) => {
    this.web = web;
  };

  touched = () => {
    this.touchedAt = Date.now();
  };

  /** Whether the user touched the widget just now. */
  justTouched = () => Date.now() - this.touchedAt < GESTURE_MS;

  private inject(phase: Phase, x: number, y: number) {
    this.web?.injectJavaScript(
      `window.clanker&&clanker.__touch&&clanker.__touch('${phase}',${x.toFixed(1)},${y.toFixed(1)});true;`
    );
  }

  private flush = () => {
    const p = this.move;
    this.move = null;
    if (p) this.inject('move', p[0], p[1]);
  };

  send = (phase: Phase, x: number, y: number) => {
    if (phase === 'move') {
      if (!this.move) requestAnimationFrame(this.flush);
      this.move = [x, y];
      return;
    }
    // A start or an end first sends the move still waiting.
    this.flush();
    if (phase === 'start') this.touched();
    this.inject(phase, x, y);
  };
}

const toRects = (value: unknown): number[][] =>
  Array.isArray(value)
    ? value
        .filter((r): r is number[] => Array.isArray(r) && r.length === 4 && r.every((n) => typeof n === 'number' && Number.isFinite(n)))
        .slice(0, MAX_ZONES)
    : [];

function inRects(rects: number[][], x: number, y: number) {
  'worklet';
  for (const r of rects) {
    if (x >= r[0] - ZONE_SLOP && x <= r[0] + r[2] + ZONE_SLOP && y >= r[1] - ZONE_SLOP && y <= r[1] + r[3] + ZONE_SLOP) return true;
  }
  return false;
}

function findTouch(touches: TouchData[], id: number) {
  'worklet';
  for (const t of touches) if (t.id === id) return t;
  return undefined;
}

/**
 * An interactive card the model wrote as HTML, CSS and JavaScript in a ```widget block: a quiz that
 * marks itself, a slider that moves a threshold, a checklist that remembers what was ticked, a
 * diagram. It sizes itself to its content and talks to the chat through window.clanker (see
 * lib/widget): it can send a message as the user, keep its state and copy text.
 */
function WidgetInner({ source }: { source: string }) {
  const { colors, scheme } = useTheme();
  const dark = scheme === 'dark';
  const conversationId = useStudyReply()?.conversationId;
  const key = useMemo(() => hashKey('w', source), [source]);
  const [reloads, setReloads] = useState(0);
  // What was typed into its fields is kept beside what it saved itself (see lib/widget).
  const fieldsKey = `${key}:fields`;
  // The state and fields the page has: what it was made with, or saved since.
  const known = useRef<string | null>(null);
  const knownFields = useRef<string | null>(null);
  const [arrived, setArrived] = useState(0);
  // The saved state is read when the page is made; the page's own saves don't remake it.
  const page = useMemo(() => {
    const { saved } = useWidgetState.getState();
    const state = saved[key]?.json ?? null;
    const fields = saved[fieldsKey]?.json ?? null;
    return { state, fields, html: widgetPage(source, { dark, state, fields }) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `arrived` and `reloads` remake it with what's saved by then
  }, [source, dark, key, arrived, reloads]);
  const html = page.html;
  useEffect(() => {
    known.current = page.state;
    knownFields.current = page.fields;
  }, [page]);
  // State the page doesn't have came from another device (see lib/devices/sources): the page is
  // made again with it, so what was put in there shows here.
  const stored = useWidgetState((s) => s.saved[key]?.json);
  const storedFields = useWidgetState((s) => s.saved[fieldsKey]?.json);
  useEffect(() => {
    const changed = (now: string | undefined, had: string | null) => now !== undefined && now !== had;
    if (changed(stored, known.current) || changed(storedFields, knownFields.current)) setArrived((n) => n + 1);
  }, [stored, storedFields]);
  const [height, setHeight] = useState<number | null>(() => heights.get(key) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [relay] = useState(() => new TouchRelay());
  const sentAt = useRef(0);
  // A send or copy the app refused or that failed, shown under the card for a while.
  const [actionError, setActionError] = useState<string | null>(null);
  const actionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showActionError = useCallback((message: string | null) => {
    if (actionTimer.current) clearTimeout(actionTimer.current);
    actionTimer.current = null;
    setActionError(message);
    if (message) actionTimer.current = setTimeout(() => setActionError(null), ACTION_ERROR_MS);
  }, []);
  useEffect(
    () => () => {
      if (actionTimer.current) clearTimeout(actionTimer.current);
    },
    []
  );

  // Drags. The chat list and the drawer both take an up-and-down or sideways drag for themselves
  // once the finger drifts, so a slider in the page would lose it. The page reports where its
  // sliders and draggable things are (and its sideways scrollers), and the gesture below decides
  // on the UI thread, holding the list and the drawer off meanwhile:
  // - On a slider or draggable thing, the first move takes the whole touch: from then on the chat
  //   can't scroll and the drawer can't open, and the drag goes into the page through the app. It
  //   waits for that first move because RNGH only cancels the list's scroll (and stops passing the
  //   touch to native views) for a gesture that activates once they have all seen the finger. A
  //   tap that never moves stays with the page as a real one.
  // - On a sideways scroller, a sideways swipe holds the list and the drawer off till the finger
  //   lifts while the page scrolls with the real touch; an up-and-down one lets the chat scroll.
  // - Anywhere else it steps aside at once, so the chat scrolls and the drawer opens as usual.
  const zones = useSharedValue<Zones>(NO_ZONES);
  const mode = useSharedValue(IDLE);
  const finger = useSharedValue(-1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  // The sidebar's swipe and the workbench's.
  const drawers = useDrawerGestures();
  const list = useContext(ChatListGestures);
  const touch = relay.send;
  const touched = relay.touched;
  const attachWeb = useCallback((web: WebView<object> | null) => relay.attach(web), [relay]);

  const gesture = useMemo(() => {
    const manual = Gesture.Manual()
      .onTouchesDown((e, manager) => {
        'worklet';
        // Every finger on the card counts as the user's touch (a send, copy or link may follow). The
        // View's onTouchStart below can't be relied on for this: the WebView takes the touch natively
        // and the JS touch event doesn't always come.
        scheduleOnRN(touched);
        if (mode.get() !== IDLE) return; // another finger joining in
        const t = e.changedTouches[0];
        if (!t) return;
        const z = zones.get();
        const next = inRects(z.drag, t.x, t.y) ? PRESSED : inRects(z.side, t.x, t.y) ? SIDEWAYS : IDLE;
        if (next === IDLE) {
          manager.fail();
          return;
        }
        mode.set(next);
        finger.set(t.id);
        startX.set(t.x);
        startY.set(t.y);
      })
      .onTouchesMove((e, manager) => {
        'worklet';
        const m = mode.get();
        if (m === IDLE || m === SWIPING) return;
        const t = findTouch(e.allTouches, finger.get());
        if (!t) return;
        if (m === PRESSED) {
          mode.set(DRAGGING);
          manager.activate();
          scheduleOnRN(touch, 'start', startX.get(), startY.get());
          scheduleOnRN(touch, 'move', t.x, t.y);
        } else if (m === DRAGGING) {
          scheduleOnRN(touch, 'move', t.x, t.y);
        } else {
          const dx = Math.abs(t.x - startX.get());
          const dy = Math.abs(t.y - startY.get());
          if (dx + dy < SIDEWAYS_DECIDE) return;
          if (dx > dy) {
            mode.set(SWIPING);
          } else {
            mode.set(IDLE);
            manager.fail();
          }
        }
      })
      .onTouchesUp((e, manager) => {
        'worklet';
        const t = findTouch(e.changedTouches, finger.get());
        if (!t) return;
        if (mode.get() === DRAGGING) scheduleOnRN(touch, 'end', t.x, t.y);
        mode.set(IDLE);
        // Ending (not failing) cancels the drawer and list gestures waiting on this one.
        manager.end();
      })
      .onFinalize(() => {
        'worklet';
        if (mode.get() === DRAGGING) scheduleOnRN(touch, 'cancel', 0, 0);
        mode.set(IDLE);
      });
    const held = [...drawers, ...list];
    return held.length ? manual.blocksExternalGesture(...held) : manual;
  }, [drawers, list, zones, mode, finger, startX, startY, touch, touched]);

  const openUrl = useCallback((url: string) => {
    if (!/^(https?:|mailto:|tel:)/i.test(url)) return;
    Linking.openURL(url).catch(() => {});
  }, []);

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      let msg: {
        type?: string;
        height?: number;
        json?: string;
        text?: string;
        kind?: string;
        url?: string;
        message?: string;
        drag?: unknown;
        side?: unknown;
      };
      try {
        msg = JSON.parse(e.nativeEvent.data);
      } catch {
        return;
      }
      // The desktop's WebView (an iframe, whose clicks never reach this view) says whether the user
      // just acted in the page; on the phone the touch the gesture saw counts.
      const userActed = () => widgetUserActed((e.nativeEvent as { userActivated?: unknown }).userActivated, relay.justTouched);
      switch (msg.type) {
        case 'height': {
          const h = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.ceil(Number(msg.height) || 0)));
          heights.set(key, h);
          setHeight(h);
          break;
        }
        case 'zones':
          zones.set({ drag: toRects(msg.drag), side: toRects(msg.side) });
          break;
        case 'save':
          if (typeof msg.json === 'string' && msg.json.length <= WIDGET_STATE_MAX) {
            known.current = msg.json;
            useWidgetState.getState().save(key, msg.json, inputPlace(conversationId));
          } else setError('Its state is too large to save.');
          break;
        case 'fields':
          if (typeof msg.json === 'string' && msg.json.length <= WIDGET_STATE_MAX) {
            knownFields.current = msg.json;
            useWidgetState.getState().save(fieldsKey, msg.json, inputPlace(conversationId));
          }
          break;
        case 'send': {
          // Only for the user's own tap, so a widget can't talk to the model by itself, and never
          // as a slash command (see lib/widgetActions). A refusal shows under the card.
          const now = Date.now();
          const verdict = checkWidgetSend({ text: msg.text, conversationId, userActed: userActed(), now, lastSentAt: sentAt.current });
          if (!verdict.ok) {
            if (verdict.error) showActionError(verdict.error);
            break;
          }
          sentAt.current = now;
          Haptics.selectionAsync();
          try {
            submitMessage(conversationId!, verdict.text, []);
            showActionError(null);
          } catch (err) {
            // Inline rather than an Alert, which does nothing on the desktop.
            showActionError(`Couldn’t send: ${err instanceof Error ? err.message : String(err)}`);
          }
          break;
        }
        case 'copy': {
          const verdict = checkWidgetCopy({ text: msg.text, userActed: userActed() });
          if (!verdict.ok) {
            if (verdict.error) showActionError(verdict.error);
            break;
          }
          // Called while the click's user activation lasts, which the desktop's clipboard needs. The
          // page can't write the clipboard itself: a sandboxed frame isn't allowed to.
          Clipboard.setStringAsync(verdict.text).then(
            (done) => {
              if (done === false) showActionError('Couldn’t copy: the clipboard refused the text.');
              else {
                showActionError(null);
                Haptics.selectionAsync();
              }
            },
            (err: unknown) => showActionError(`Couldn’t copy: ${err instanceof Error ? err.message : String(err)}`)
          );
          break;
        }
        case 'haptic':
          if (msg.kind === 'heavy') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
          else if (msg.kind === 'medium' || msg.kind === 'success' || msg.kind === 'error') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          else Haptics.selectionAsync();
          break;
        case 'open':
          if (typeof msg.url === 'string' && userActed()) openUrl(msg.url);
          break;
        case 'error':
          if (typeof msg.message === 'string') setError(msg.message.slice(0, 200));
          break;
      }
    },
    [key, fieldsKey, conversationId, openUrl, zones, relay, showActionError]
  );

  // The page stays put: links go to the browser (after a tap) and nothing else may load in it.
  const onShouldStartLoad = useCallback(
    (req: ShouldStartLoadRequest) => {
      if (req.url.startsWith(WIDGET_BASE_URL) || req.url === 'about:blank' || req.url.startsWith('data:')) return true;
      if ('isTopFrame' in req && req.isTopFrame === false) return true;
      if (widgetUserActed((req as { userActivated?: unknown }).userActivated, relay.justTouched)) openUrl(req.url);
      return false;
    },
    [openUrl, relay]
  );

  // On the phone, text selected in the page offers Ask Clanker beside Copy, as the chat's own text
  // does (the desktop's toolbar learns of it from the page itself, see platform/web/frameSelection).
  const textSelects = useTextSelection();
  const sideChat = useSideChatToAsk();
  const inSide = useInSideChat();
  const menu = sideChat ? (inSide ? SELECTION_MENU_IN_SIDE : SELECTION_MENU_SIDE) : SELECTION_MENU;
  const onMenu = useCallback((e: { nativeEvent: { key: string; selectedText: string } }) => {
    const text = e.nativeEvent.selectedText ?? '';
    if (!text.trim()) return;
    if (e.nativeEvent.key === 'ask') askAbout(text.trim());
    else if (e.nativeEvent.key === 'side') {
      if (sideChat) askInSideChat(sideChat, text.trim());
    } else void Clipboard.setStringAsync(text);
  }, [sideChat]);

  const restart = useCallback(() => {
    setError(null);
    zones.set(NO_ZONES);
    setReloads((n) => n + 1);
  }, [zones]);

  return (
    <View style={styles.wrap}>
      <GestureDetector gesture={gesture}>
        <View
          style={{ height: height ?? 160 }}
          onTouchStart={relay.touched}
        >
          <WebView
            ref={attachWeb}
            key={reloads}
            source={{ html, baseUrl: WIDGET_BASE_URL }}
            originWhitelist={['*']}
            javaScriptEnabled
            domStorageEnabled
            allowFileAccess={false}
            scrollEnabled={false}
            nestedScrollEnabled={false}
            overScrollMode="never"
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
            setSupportMultipleWindows={false}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction
            onMessage={onMessage}
            onShouldStartLoadWithRequest={onShouldStartLoad}
            menuItems={Platform.OS === 'android' && textSelects ? menu : undefined}
            onCustomMenuSelection={onMenu}
            onRenderProcessGone={restart}
            onContentProcessDidTerminate={restart}
            style={styles.web}
          />
          {height == null && (
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
              <ActivityIndicator color={colors.textTertiary} />
            </View>
          )}
        </View>
      </GestureDetector>
      {error && (
        <Text style={[styles.error, { color: colors.textTertiary }]} numberOfLines={2}>
          Widget error: {error}
        </Text>
      )}
      {actionError && (
        <Text style={[styles.error, { color: colors.danger }]} numberOfLines={3} accessibilityRole="alert">
          {actionError}
        </Text>
      )}
    </View>
  );
}

export const Widget = memo(WidgetInner);

const styles = StyleSheet.create({
  wrap: { marginVertical: 8 },
  web: { flex: 1, backgroundColor: 'transparent' },
  center: { alignItems: 'center', justifyContent: 'center' },
  error: { fontSize: 12, marginTop: 4 },
});
