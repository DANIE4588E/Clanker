import Feather from '@expo/vector-icons/Feather';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type Ref,
} from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type FlatListProps,
  type LayoutChangeEvent,
  type ListRenderItemInfo,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedRef,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type AnimatedRef,
  type LayoutAnimationFunction,
  type SharedValue,
} from 'react-native-reanimated';
import { Gesture, GestureDetector, PointerType } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import * as Haptics from '@/lib/haptics';
import { useWithOutgoing } from '@/lib/devices/sending';
import { createMessageRows } from '@/lib/messageList';
import { setStorageWriteDeferred } from '@/lib/storage';
import { useTheme } from '@/lib/theme';
import { useChats, type Message } from '@/store/chats';
import { useUI } from '@/store/ui';
import { FindContext, type FindTarget } from './FindHighlight';
import { MessageBubble } from './MessageBubble';
import { ChatListGestures } from './chatGestures';
import { ChatScrollContext, useJsScrollRelay, type ChatScrollHandle } from './NestedScroll';
import { UprightMessages, type UprightMessagesHandle } from './UprightMessages';
import { PULL_MAX, PULL_RESISTANCE, PULL_THRESHOLD, PullNewChat } from './PullNewChat';

const LIST_PADDING_TOP = 12;
const BOTTOM_STICK_THRESHOLD = 24;
// The browser can nudge the list up by a pixel as a message goes in: not the user scrolling up.
const WEB_NUDGE = 2;
// Always keep maintainVisibleContentPosition non-null from mount so ScrollView sets
// collapsableChildren={false} and never flattens cells or virtualization spacers.
// - At the bottom (offset <= 24): minIndexForVisible 0 anchors to item 0's fixed bottom-in-screen
//   edge, so scrollY stays 0 and follows new content smoothly.
// - Scrolled up (offset > 24): minIndexForVisible 1 anchors above item 0 (to item 1, the
//   virtualization spacer, or ListFooterComponent), shifting scrollY synchronously on the UI
//   thread inside Fabric's didMountItems with zero drift and zero jitter—even when item 0 alone
//   is taller than the screen.
const MAINTAIN_AT_BOTTOM = { minIndexForVisible: 0 };
const MAINTAIN_SCROLLED_UP = { minIndexForVisible: 1 };
const LIST_FOOTER = <View style={{ height: 1 }} />;
// Streaming line-wrap glide: max distance a cell may trail its real position, and the largest
// single shift still treated as a line wrap rather than a snap.
const MAX_GLIDE_LAG = 36;
const MAX_GLIDE_JUMP = 120;
// Cells this far past the bottom of the screen move without a glide: no one sees them, and in a
// long chat starting an animation for each of them on every line wrap took frames from the stream.
const GLIDE_MARGIN = 200;
// Screens of messages kept rendered (half each way); each one rendered is laid out again as a reply
// grows above it. The default of 21 kept far more than scrolling needs.
const WINDOW_SIZE = 7;
const INITIAL_BATCH = 5;
// The desktop app (web): its own upright list (UprightMessages), with no glides or snap-backs.
const IS_WEB = Platform.OS === 'web';

const CellLayoutContext = createContext<LayoutAnimationFunction | null>(null);

/**
 * Custom FlatList cell wrapper that attaches a synchronous Fabric layout transition so cells
 * glide upward in lockstep on the exact frame a streaming reply wraps to a new line, with zero
 * 1-frame jump or bounce.
 */
type SmoothCellProps = ComponentProps<NonNullable<FlatListProps<Message>['CellRendererComponent']>>;

function SmoothCell({ style, onLayout, onFocusCapture, children }: SmoothCellProps) {
  const cellLayout = useContext(CellLayoutContext);
  return (
    <Animated.View
      layout={cellLayout ?? undefined}
      style={style}
      onLayout={onLayout}
      onFocusCapture={onFocusCapture}
    >
      {children}
    </Animated.View>
  );
}

// VirtualizedList clones the element from renderScrollComponent and replaces its ref, so we
// merge VirtualizedList's ref with our Reanimated AnimatedRef here.
function RelayScrollView({
  ref,
  animatedRef,
  ...props
}: ScrollViewProps & {
  ref?: Ref<ScrollView>;
  animatedRef: AnimatedRef<Animated.ScrollView>;
}) {
  const mergedRef = useCallback(
    (node: Animated.ScrollView | null) => {
      animatedRef(node);
      if (typeof ref === 'function') ref(node as unknown as ScrollView | null);
      else if (ref && typeof ref === 'object') (ref as { current: ScrollView | null }).current = node as unknown as ScrollView | null;
    },
    [animatedRef, ref],
  );
  return <Animated.ScrollView {...props} ref={mergedRef} />;
}

type Props = {
  conversationId: string;
  onRegenerate?: (messageId: string) => void;
  onEdit?: (messageId: string) => void;
  onBranch?: (messageId: string) => void;
  /** A reply is running, so the chat's messages can't be changed. */
  busy?: boolean;
  /** Another screen covers the chat: a reply being written waits to be seen again. */
  paused?: boolean;
  // Heights of the header and composer floating over the list, so content rests clear of them.
  // The composer's is a shared value: it follows the box's expand animation on the UI thread.
  topInset: number;
  bottomInset: SharedValue<number>;
  /** Find in chat: the text to mark in every message, and the message to bring into view. */
  find?: { needle: string; focusId: string | null } | null;
  /** Bumped when a message is sent from the box, to bring the end of the chat into view. */
  sendKey?: number;
  /** Given while nothing runs: pulling the chat up past its end and letting go starts a new chat. */
  onPullNewChat?: () => void;
  /** A desktop: the list spans the window (its scrollbar at the far right) with messages centred this wide. */
  contentMaxWidth?: number;
};

export const MessageList = memo(function MessageList({
  conversationId,
  onRegenerate,
  onEdit,
  onBranch,
  busy,
  paused = false,
  topInset,
  bottomInset,
  find,
  sendKey = 0,
  onPullNewChat,
  contentMaxWidth,
}: Props) {
  const focusId = find?.focusId ?? null;
  const needle = find?.needle ?? '';
  // One value for the found message and one for the rest, so other cells don't re-render.
  const findCurrent = useMemo<FindTarget>(() => (needle ? { needle, current: true } : null), [needle]);
  const findOther = useMemo<FindTarget>(() => (needle ? { needle, current: false } : null), [needle]);
  const { colors } = useTheme();
  const selectRows = useMemo(() => {
    const rows = createMessageRows();
    return (s: ReturnType<typeof useChats.getState>) => rows(s.conversations[conversationId]?.messages);
  }, [conversationId]);
  const messages = useWithOutgoing(conversationId, useChats(selectRows));
  const webTouch = useUI((s) => s.webTouch);
  const listRef = useRef<FlatList<Message>>(null);
  const uprightRef = useRef<UprightMessagesHandle>(null);
  const [scrollState, setScrollState] = useState({ id: conversationId, pinned: true, showJump: false });
  const pinnedToBottom = scrollState.id === conversationId ? scrollState.pinned : true;
  const showJump = scrollState.id === conversationId ? scrollState.showJump : false;
  // WebView2 scrolls across iframe boundaries natively. Keep its list upright so
  // the same wheel direction works over messages, embedded cards and the scrollbar.
  const data = useMemo(() => IS_WEB ? messages : [...messages].reverse(), [messages]);
  const lastAssistantId = messages.findLast((m) => m.role === 'assistant')?.id;

  const latest = messages.at(-1);
  const isStreaming = latest?.role === 'assistant' && latest.status === 'streaming';
  const reduceMotion = useReducedMotion();
  const pinnedSV = useSharedValue(true);
  // At the newest end of the list (offset 0, inverted), where pulling further up starts a new chat.
  const atEndSV = useSharedValue(true);
  const draggingSV = useSharedValue(false);
  const streamingSV = useSharedValue(isStreaming);
  const reduceMotionSV = useSharedValue(reduceMotion);
  // The list's height, for telling which cells are on screen.
  const viewportSV = useSharedValue(0);

  useEffect(() => {
    streamingSV.set(isStreaming);
  }, [isStreaming, streamingSV]);

  useEffect(() => {
    reduceMotionSV.set(reduceMotion);
  }, [reduceMotion, reduceMotionSV]);

  useEffect(() => {
    pinnedSV.set(true);
    draggingSV.set(false);
  }, [conversationId, draggingSV, pinnedSV]);

  // Runs synchronously inside Fabric's mount transaction before paint, so both the growing
  // streaming cell (dh > 0, dy = 0) and every older message above it (dy > 0, dh = 0) start at
  // their exact pre-layout screen position and glide upward together with zero gap and zero jump.
  const cellLayout = useMemo<LayoutAnimationFunction>(
    () => (values) => {
      'worklet';
      if (!pinnedSV.get() || draggingSV.get() || !streamingSV.get() || reduceMotionSV.get()) {
        return { initialValues: {}, animations: {} };
      }
      if (Math.abs(values.targetWidth - values.currentWidth) > 0.5) {
        return { initialValues: {}, animations: {} };
      }
      // Pinned, the list sits at offset 0, so its screen is the first `viewport` of its content.
      const viewport = viewportSV.get();
      if (viewport > 0 && values.currentOriginY > viewport + GLIDE_MARGIN) {
        return { initialValues: {}, animations: {} };
      }
      // current* is the in-flight animated frame when a glide is interrupted, so topJump already
      // includes whatever lag is left over from the previous line.
      const dy = values.targetOriginY - values.currentOriginY;
      const dh = values.targetHeight - values.currentHeight;
      const topJump = dy + dh;
      if (topJump <= 0.5 || dh < -0.5) {
        return { initialValues: {}, animations: {} };
      }
      // Big shifts (a new message, a large block landing at once) aren't line wraps: snap so the
      // list stays glued to the bottom instead of sliding content in from behind the composer.
      if (topJump > MAX_GLIDE_JUMP) {
        return { initialValues: {}, animations: {} };
      }
      // Never trail the real position by more than ~1.5 lines, otherwise fast streams keep
      // restarting the glide and the newest text stays hidden under the composer.
      const lag = Math.min(topJump, MAX_GLIDE_LAG);
      return {
        initialValues: { originY: values.targetOriginY - lag },
        animations: {
          originY: withTiming(values.targetOriginY, {
            duration: Math.round(140 + lag * 2),
            easing: Easing.out(Easing.cubic),
          }),
        },
      };
    },
    [draggingSV, pinnedSV, reduceMotionSV, streamingSV, viewportSV],
  );

  const deferredRef = useRef(false);
  const pinnedRef = useRef(true);
  const userScrollingRef = useRef(false);
  const lastOffsetRef = useRef(0);
  const lastTopRef = useRef(0);

  useEffect(() => {
    pinnedRef.current = true;
    userScrollingRef.current = false;
    lastOffsetRef.current = 0;
  }, [conversationId]);

  const setDeferred = useCallback((active: boolean) => {
    if (deferredRef.current === active) return;
    deferredRef.current = active;
    setStorageWriteDeferred(active);
  }, []);

  useEffect(() => () => setDeferred(false), [setDeferred]);

  const outerRef = useAnimatedRef<Animated.ScrollView>();
  const outerOffsetY = useSharedValue(0);
  const outerContentH = useSharedValue(0);
  const outerLayoutH = useSharedValue(0);
  const outerDriving = useSharedValue(false);
  const outerFlingToken = useSharedValue(0);
  const chatScroll = useMemo<ChatScrollHandle | null>(
    () =>
      useJsScrollRelay
        ? {
            ref: outerRef,
            offsetY: outerOffsetY,
            contentHeight: outerContentH,
            layoutHeight: outerLayoutH,
            driving: outerDriving,
            flingToken: outerFlingToken,
          }
        : null,
    [outerContentH, outerDriving, outerFlingToken, outerLayoutH, outerOffsetY, outerRef],
  );

  const renderScrollComponent = useCallback(
    (props: ScrollViewProps) => <RelayScrollView {...props} animatedRef={outerRef} />,
    [outerRef],
  );

  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      if (useJsScrollRelay) {
        outerContentH.set(contentSize.height);
        outerLayoutH.set(layoutMeasurement.height);
        if (!outerDriving.get()) {
          outerOffsetY.set(contentOffset.y);
        }
      }
      const y = IS_WEB
        ? uprightRef.current?.moreBelow() ? Infinity : Math.max(0, contentSize.height - layoutMeasurement.height - contentOffset.y)
        : contentOffset.y;
      atEndSV.set(y <= 1);
      const prevY = lastOffsetRef.current;
      lastOffsetRef.current = y;
      // Only the user (a drag, its fling, or a nested scroll relaying into the list) may unpin.
      // Anything else that nudges the offset while pinned — layout glides, anchor corrections,
      // content reflow — gets snapped straight back to the bottom so the reply stays followed.
      const userMoving = userScrollingRef.current || (useJsScrollRelay && outerDriving.get());
      let nextPinned = y <= BOTTOM_STICK_THRESHOLD;
      // On the web a mouse wheel or the scrollbar never starts a drag, but only the user moves the view
      // up off the end, or down to it. Off it without moving up, a reply grew before this event came
      // through; at it without moving down, what was below shrank (the box sliding away for Find).
      let nudged = false;
      if (IS_WEB && y < Infinity) {
        const top = lastTopRef.current;
        nudged = pinnedRef.current && contentOffset.y < top && contentOffset.y >= top - WEB_NUDGE;
        if ((contentOffset.y >= top || nudged) && pinnedRef.current) nextPinned = true;
        else if (contentOffset.y <= top && !pinnedRef.current) nextPinned = false;
      }
      // Kept through a nudge, so scrolling up slowly still adds up to leaving the end.
      if (!nudged) lastTopRef.current = contentOffset.y;
      if (!IS_WEB && !userMoving && pinnedRef.current) {
        nextPinned = true;
        // Moving toward the bottom (e.g. the jump button's animated scroll) is left alone.
        if (y > 0.5 && y >= prevY) {
          listRef.current?.scrollToOffset({ offset: 0, animated: false });
        }
      }
      pinnedRef.current = nextPinned;
      pinnedSV.set(nextPinned);
      const nextJump = !nextPinned && y > 300;
      setScrollState((prev) =>
        prev.id === conversationId && prev.pinned === nextPinned && prev.showJump === nextJump
          ? prev
          : { id: conversationId, pinned: nextPinned, showJump: nextJump },
      );
    },
    [conversationId, outerContentH, outerDriving, outerLayoutH, outerOffsetY, pinnedSV, atEndSV],
  );

  const onScrollBeginDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      setDeferred(true);
      draggingSV.set(true);
      userScrollingRef.current = true;
      if (useJsScrollRelay) {
        outerFlingToken.set(outerFlingToken.get() + 1);
        outerDriving.set(false);
        outerOffsetY.set(e.nativeEvent.contentOffset.y);
      }
    },
    [draggingSV, outerDriving, outerFlingToken, outerOffsetY, setDeferred],
  );

  const onScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      draggingSV.set(false);
      if (useJsScrollRelay && !outerDriving.get()) {
        outerOffsetY.set(e.nativeEvent.contentOffset.y);
      }
      const vy = e.nativeEvent.velocity?.y ?? 0;
      if (Math.abs(vy) < 0.05) {
        setDeferred(false);
        userScrollingRef.current = false;
      }
    },
    [draggingSV, outerDriving, outerOffsetY, setDeferred],
  );

  const onMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      setDeferred(false);
      draggingSV.set(false);
      userScrollingRef.current = false;
      if (useJsScrollRelay && !outerDriving.get()) {
        outerOffsetY.set(e.nativeEvent.contentOffset.y);
      }
    },
    [draggingSV, outerDriving, outerOffsetY, setDeferred],
  );

  const onContentSizeChange = useCallback(
    (_w: number, h: number) => {
      outerContentH.set(h);
    },
    [outerContentH],
  );

  // Follow changes to the reply, composer or window only while reading the latest
  // message. Above it, leave the browser's normal scroll anchoring alone. Set before the first
  // paint, so a chat never opens on its top.
  useLayoutEffect(() => {
    if (!IS_WEB) return;
    const node = uprightRef.current?.getScrollableNode();
    if (!node) return;
    const follow = () => {
      if (pinnedRef.current) node.scrollTop = node.scrollHeight;
    };
    const observer = new ResizeObserver(follow);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    follow();
    return () => observer.disconnect();
  }, []);
  // Centred messages would sit half a scrollbar left of the composer: keep its room on both sides.
  useEffect(() => {
    if (!IS_WEB || !contentMaxWidth) return;
    const node = uprightRef.current?.getScrollableNode();
    if (node?.style) node.style.setProperty('scrollbar-gutter', 'stable both-edges');
  }, [contentMaxWidth]);

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      viewportSV.set(e.nativeEvent.layout.height);
      if (useJsScrollRelay) outerLayoutH.set(e.nativeEvent.layout.height);
    },
    [outerLayoutH, viewportSV],
  );

  const jumpToBottom = useCallback(() => {
    setScrollState({ id: conversationId, pinned: true, showJump: false });
    pinnedRef.current = true;
    userScrollingRef.current = false;
    pinnedSV.set(true);
    if (useJsScrollRelay) {
      outerFlingToken.set(outerFlingToken.get() + 1);
      outerDriving.set(false);
    }
    if (IS_WEB) {
      uprightRef.current?.scrollToEnd();
    } else listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [conversationId, outerDriving, outerFlingToken, pinnedSV]);

  // A message just sent is shown, and its reply followed, even from further up. Runs once the message
  // is in the list; a list that has just mounted already opens at its end.
  const lastSendKey = useRef(sendKey);
  useEffect(() => {
    if (lastSendKey.current === sendKey) return;
    lastSendKey.current = sendKey;
    jumpToBottom();
  }, [sendKey, jumpToBottom]);

  // Find in chat: the found message's top is brought to just under the header. Inverted, the
  // list's far end is the screen's top, so viewPosition 1 lines the message's top up with it.
  const focusRetries = useRef(0);
  const scrollToFocus = useCallback(
    (index: number, animated: boolean) => {
      if (IS_WEB) uprightRef.current?.scrollToIndex({ index, viewOffset: topInset + 8 });
      else listRef.current?.scrollToIndex({ index, viewPosition: 1, viewOffset: -(topInset + 8), animated });
    },
    [topInset],
  );
  useEffect(() => {
    if (!focusId) return;
    const index = data.findIndex((m) => m.id === focusId);
    if (index < 0) return;
    // Unpinned first, or onScroll would snap the list straight back to the bottom. The pinned
    // state for rendering follows from onScroll as the list moves.
    pinnedRef.current = false;
    pinnedSV.set(false);
    userScrollingRef.current = false;
    if (useJsScrollRelay) {
      outerFlingToken.set(outerFlingToken.get() + 1);
      outerDriving.set(false);
    }
    focusRetries.current = 0;
    scrollToFocus(index, true);
    // Only a new match scrolls; the list changing as a reply streams leaves the view alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);
  const onScrollToIndexFailed = useCallback(
    (info: { index: number; averageItemLength: number }) => {
      // Not laid out yet: jump near it so it renders, then aim again.
      listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
      if (focusRetries.current++ < 5) setTimeout(() => scrollToFocus(info.index, false), 60);
    },
    [scrollToFocus],
  );

  // Pull up for a new chat. The pan runs alongside the list's own scrolling and only counts once the
  // list is at its end and the finger keeps going up, which the list itself can't follow (its
  // bounce and overscroll are off meanwhile). The list then rises with resistance over a ring that
  // fills; let go past the threshold and the chat fades out into a new one.
  const pullEnabled = !!onPullNewChat;
  const pull = useSharedValue(0);
  const pullFrom = useSharedValue(-1);
  const armed = useSharedValue(false);
  const leaving = useSharedValue(0);
  const onArmed = useCallback(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium), []);
  const finishPull = useCallback(() => onPullNewChat?.(), [onPullNewChat]);
  const startNewChat = useCallback(() => {
    leaving.set(
      withTiming(1, { duration: 160, easing: Easing.out(Easing.quad) }, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(finishPull);
      }),
    );
  }, [leaving, finishPull]);
  // Shown again if the chat stays (another one opening unmounts the list instead).
  useEffect(() => {
    leaving.set(0);
  }, [conversationId, leaving]);
  const [listGesture, listGestures] = useMemo(() => {
    const native = Gesture.Native();
    const pan = Gesture.Pan()
      .enabled(pullEnabled)
      // Only a drag up starts it, so sideways swipes (the drawer, code scrolling) never meet it.
      .activeOffsetY(-8)
      .failOffsetX([-20, 20])
      .onStart(() => {
        pullFrom.set(-1);
      })
      .onUpdate((e) => {
        // A mouse dragging up through the chat is selecting text (on the desktop), not pulling.
        if (!atEndSV.get() || e.pointerType === PointerType.MOUSE) {
          pullFrom.set(-1);
          pull.set(0);
          return;
        }
        // Measured from where the finger was when the list reached its end.
        if (pullFrom.get() < 0) pullFrom.set(e.absoluteY);
        const raw = pullFrom.get() - e.absoluteY;
        if (raw < 0) pullFrom.set(e.absoluteY);
        const distance = Math.min(Math.max(raw, 0) * PULL_RESISTANCE, PULL_MAX);
        pull.set(distance);
        const ready = distance >= PULL_THRESHOLD;
        if (ready !== armed.get()) {
          armed.set(ready);
          if (ready) scheduleOnRN(onArmed);
        }
      })
      .onFinalize(() => {
        if (armed.get()) {
          armed.set(false);
          scheduleOnRN(startNewChat);
        }
        pullFrom.set(-1);
        pull.set(withTiming(0, { duration: 220, easing: Easing.out(Easing.cubic) }));
      });
    // Both are shared with the messages too, so a widget's slider can hold them off.
    return [Gesture.Simultaneous(native, pan), [native, pan]] as const;
  }, [pullEnabled, atEndSV, pull, pullFrom, armed, onArmed, startNewChat]);
  const pullStyle = useAnimatedStyle(() => ({
    opacity: 1 - leaving.get(),
    transform: [{ translateY: -pull.get() }],
  }));

  const spacerStyle = useAnimatedStyle(() => ({ height: bottomInset.value }));
  const jumpStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -bottomInset.value }] }));
  const composerSpacer = useMemo(() => <Animated.View style={spacerStyle} />, [spacerStyle]);
  const contentContainerStyle = useMemo(
    () => ({
      paddingTop: IS_WEB ? 12 + topInset : LIST_PADDING_TOP,
      paddingBottom: IS_WEB ? LIST_PADDING_TOP : 12 + topInset,
      // A short chat starts under the header, with the free space falling below the last
      // message. The upright web list does this by itself once the container isn't stretched;
      // the inverted native list reaches the same visual top by packing the cells to the end
      // of the flipped container. Past one viewport flex-end stops mattering, and the normal
      // bottom-anchored streaming takes over without a jump.
      ...(IS_WEB ? null : { flexGrow: 1, justifyContent: 'flex-end' as const }),
      ...(contentMaxWidth ? { width: '100%' as const, maxWidth: contentMaxWidth, alignSelf: 'center' as const } : null),
    }),
    [topInset, contentMaxWidth],
  );

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Message>) => (
      <FindContext.Provider value={item.id === focusId ? findCurrent : findOther}>
        <MessageBubble
          conversationId={conversationId}
          message={item}
          isLast={item.id === lastAssistantId}
          onRegenerate={onRegenerate}
          onEdit={onEdit}
          onBranch={onBranch}
          busy={busy}
          paused={paused && item.status === 'streaming'}
        />
      </FindContext.Provider>
    ),
    [conversationId, lastAssistantId, onRegenerate, onEdit, onBranch, busy, paused, focusId, findCurrent, findOther],
  );

  const renderUpright = useCallback((item: Message) => renderItem({ item } as ListRenderItemInfo<Message>), [renderItem]);

  return (
    <ChatScrollContext.Provider value={chatScroll}>
      {/* The glides are Fabric's: on the web they only shook the list. */}
      <CellLayoutContext.Provider value={IS_WEB ? null : cellLayout}>
      <ChatListGestures.Provider value={listGestures}>
        {/* Text selected in here gets the desktop selection menu (components/desktop/SelectionMenu). */}
        <View style={styles.container} {...(IS_WEB ? ({ dataSet: { askScope: 'chat' } } as object) : null)}>
          <Animated.View style={[styles.container, pullStyle]}>
          <GestureDetector gesture={listGesture}>
          {IS_WEB ? (
            <UprightMessages
              ref={uprightRef}
              data={data}
              renderItem={renderUpright}
              footer={composerSpacer}
              contentContainerStyle={contentContainerStyle}
              // A web preview being touched gets the drag instead.
              scrollEnabled={!webTouch}
              onScroll={onScroll}
              onLayout={onLayout}
            />
          ) : (
            <FlatList
              ref={listRef}
              inverted
              initialNumToRender={INITIAL_BATCH}
              maxToRenderPerBatch={4}
              data={data}
              keyExtractor={(m) => m.id}
              renderItem={renderItem}
              CellRendererComponent={SmoothCell}
              // The composer sits at the visual bottom, which is the header of an inverted list.
              ListHeaderComponent={composerSpacer}
              ListFooterComponent={LIST_FOOTER}
              contentContainerStyle={contentContainerStyle}
              // FlatList defaults removeClippedSubviews=true on Android, which detaches off-screen
              // siblings from contentView and leaves MaintainVisibleScrollPositionHelper with no
              // anchor above a streaming message taller than one viewport.
              removeClippedSubviews={false}
              windowSize={WINDOW_SIZE}
              maintainVisibleContentPosition={pinnedToBottom ? MAINTAIN_AT_BOTTOM : MAINTAIN_SCROLLED_UP}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              // Selectable text takes focus when tapped or held, and on Android the list then scrolls
              // the focused text into view, which in an inverted list lands somewhere else entirely.
              scrollsChildToFocus={false}
              // A web preview being touched gets the drag instead.
              scrollEnabled={!webTouch}
              renderScrollComponent={useJsScrollRelay ? renderScrollComponent : undefined}
              onScroll={onScroll}
              onScrollToIndexFailed={onScrollToIndexFailed}
              onScrollBeginDrag={onScrollBeginDrag}
              onScrollEndDrag={onScrollEndDrag}
              onMomentumScrollEnd={onMomentumScrollEnd}
              // Pulling past the end is the new-chat gesture's, so the list doesn't bounce or stretch there.
              bounces={!pullEnabled}
              overScrollMode={pullEnabled ? 'never' : 'auto'}
              onContentSizeChange={useJsScrollRelay ? onContentSizeChange : undefined}
              onLayout={onLayout}
              scrollEventThrottle={16}
            />
          )}
          </GestureDetector>
          </Animated.View>
          {pullEnabled && <PullNewChat pull={pull} armed={armed} bottom={bottomInset} />}
          {showJump && (
            <Animated.View style={[styles.jumpSlot, jumpStyle]}>
              <Pressable
                onPress={jumpToBottom}
                style={[styles.jump, { backgroundColor: colors.background, borderColor: colors.border }]}
              >
                <Feather name="arrow-down" size={18} color={colors.text} />
              </Pressable>
            </Animated.View>
          )}
        </View>
      </ChatListGestures.Provider>
      </CellLayoutContext.Provider>
    </ChatScrollContext.Provider>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  jumpSlot: { position: 'absolute', alignSelf: 'center', bottom: 12 },
  jump: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
});
