import Feather from '@expo/vector-icons/Feather';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, findNodeHandle, Keyboard, Platform, Pressable, StyleSheet, Text, View, type TextInputInstance } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { OverKeyboardView, useGenericKeyboardHandler, useReanimatedFocusedInput } from 'react-native-keyboard-controller';
import Animated, { Easing, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useShallow } from 'zustand/react/shallow';
import { deleteQueued, sendQueuedNow, takeQueued } from '@/lib/chat';
import type { AttachmentPart } from '@/lib/providers';
import { splitQuotes } from '@/lib/quotes';
import { uploadFailed } from '@/lib/uploads';
import { useTheme } from '@/lib/theme';
import type { ContextUsage } from '@/lib/usage';
import { useChats } from '@/store/chats';
import { resolveEffort, useSettings, type ModelRef } from '@/store/settings';
import { useBackends } from '@/store/backends';
import { resolveRemoteEffort } from '@/lib/remote/effort';
import { defaultEffort } from '@/lib/providers/effort';
import { EFFORT_AMBIENT, effortTier, pageGlowEdgeColor, type EffortTier } from '@/lib/effortTheme';
import { useUI } from '@/store/ui';
import { useSubscriptionQuota } from '@/lib/useSubscriptionQuota';
import { Composer, composerGrowth, type ComposerModel } from './Composer';
import { EdgeFade } from './EdgeFade';
import { EffortAmbient } from './EffortAmbient';
import { liquidGlass } from './Glass';
import { EffortSlider } from './EffortSlider';
import { ChatStatus } from './ChatStatus';
import { SwarmCard } from './SwarmCard';
import { useBelowScreen, useSettledFocus } from './tabFrameContext';
import { QueuedMessages } from './QueuedMessages';
import { useChatOrchestrator, orchestratorLabel } from './ModelPicker';
import { setChatRun, useRun } from '@/lib/devices/runs';
import { useOutgoing } from '@/lib/devices/sending';
import { floatingGap, useWideLayout } from '@/lib/layout';
import { entering } from '@/lib/motion';

// Effort panel backdrop: a solid wash of background from just above the label down to the
// screen bottom, with a fade of VEIL_FADE above it, so text behind the panel drops out.
const VEIL_CAP = 26;
const VEIL_FADE = 120;
// Room under the slider for its glow (a 22px blur + 3px spread) over the keyboard, where the
// veil below the panel would otherwise paint across the glow's lower half.
const GLOW_ROOM = 28;
const EFFORT_FADE = { duration: Platform.OS === 'ios' ? 240 : 160 };
// How far up the glass box its fade reaches.
const GLASS_FADE = 26;
const DOCK_SLIDE = Platform.OS === 'ios' ? entering(220) : { duration: 180, easing: Easing.out(Easing.cubic) };
// Between the box and the keyboard.
const KEYBOARD_GAP = 8;
/** How far the composer's fade reaches past it into the content above. */
export const COMPOSER_FADE = 28;

/**
 * The gap under the composer with the keyboard closed, and how much of it goes as the composer
 * expands. On an iPhone the gap closes along with the box's expansion; elsewhere it changes at once.
 */
export function useDockGap() {
  const insets = useSafeAreaInsets();
  const wide = useWideLayout();
  // The tab bar, where there is one, has the system bar's space already, and only wants a little air.
  // Without it: clear of the system bar, plus some air. A home indicator has air of its own around it.
  const tabBar = useBelowScreen() > insets.bottom;
  const resting = tabBar ? KEYBOARD_GAP : liquidGlass && insets.bottom ? floatingGap(insets.bottom) : Math.max(insets.bottom, 8) + 12;
  return { resting, closing: Platform.OS === 'ios' && !wide ? resting - KEYBOARD_GAP : 0 };
}

/** How much taller the dock stands at a given progress than with its composer collapsed (`closing` from useDockGap). */
export function dockGrowth(progress: number, closing: number) {
  'worklet';
  return composerGrowth(progress) - closing * progress;
}

// Keeps the keyboard height so the over-keyboard effort panel can sit just above it.
function useKeyboard() {
  const [state, setState] = useState(() => ({ visible: Keyboard.isVisible(), height: Keyboard.metrics()?.height ?? 0 }));
  useEffect(() => {
    const show = (height: number) => setState({ visible: true, height });
    const showWill = Keyboard.addListener('keyboardWillShow', (e) => show(e.endCoordinates.height));
    const showDid = Keyboard.addListener('keyboardDidShow', (e) => show(e.endCoordinates.height));
    const hide = () => setState((s) => ({ visible: false, height: s.height }));
    const hideWill = Keyboard.addListener('keyboardWillHide', hide);
    const hideDid = Keyboard.addListener('keyboardDidHide', hide);
    return () => [showWill, showDid, hideWill, hideDid].forEach((s) => s.remove());
  }, []);
  return state;
}

type Props = {
  /** The chat it sends to, whose queued messages show above the box; none for a chat yet to start. */
  conversationId?: string | null;
  draft: string;
  onChangeDraft: (text: string) => void;
  /** Text picked from the chat to ask about, shown as pills in the box; the screen sends them with the message. */
  quotes?: string[];
  onChangeQuotes?: (quotes: string[]) => void;
  streaming: boolean;
  onSend: (text: string, attachments: AttachmentPart[]) => void;
  onStop: () => void;
  /** Present when the latest turn was interrupted and can be continued in place. */
  onContinue?: () => void;
  usage: ContextUsage | null;
  /** The composer's expansion; the screen reads it to keep content clear of the growing box. */
  progress: SharedValue<number>;
  /** The screen reads the dock's slide to give its space back to the chat. */
  slideProgress?: SharedValue<number>;
  /** The dock's height with the composer collapsed, its fade included, whenever it settles. */
  onBaseHeight: (height: number) => void;
  /** The attachments in the box (see store/drafts), which uploads finish in. */
  attachments: AttachmentPart[];
  onChangeAttachments: (attachments: AttachmentPart[] | ((prev: AttachmentPart[]) => AttachmentPart[])) => void;
  /** The chat is still opening: its messages mustn't be used yet (see lib/useChatReady). */
  loading?: boolean;
  /** The box holds an edit of an earlier message; sending sends the edit. */
  editing?: boolean;
  onCancelEdit?: () => void;
  /** Slides the box off screen for Find in Chat or a text prompt and keeps what it holds. */
  hidden?: boolean;
  /** A new value focuses the box (a chat just started). */
  focusKey?: number;
  /** A new chat in a desktop window: the box sits this far down the screen, with no fade, and
   *  chips under it (see Composer's tray) instead of resting at the bottom. */
  heroTop?: number;
  /** A desktop window: the model button in the toolbar (see Composer's model). */
  model?: ComposerModel;
  /** Opens the model sheet, for /model without that button. */
  onOpenModels?: () => void;
  /** Reports the effective effort tier, so the page behind the dock can carry the max-effort glow. */
  onEffortTierChange?: (tier: EffortTier) => void;
  /** How far the fade behind the box reaches past each side of the dock: on a desktop the dock
   *  keeps to the reading column, while the fade spans the window, as the header's does. */
  fadeBleed?: number;
  /** The page behind carries the max-effort glow, so the fade washes into its colour. */
  pageGlow?: boolean;
  /** The content fades itself out (a mask on the desktop list over the glow), so paint no fade. */
  noFade?: boolean;
};

/**
 * The composer floating at the bottom of a screen, with the effort slider that cross-fades with
 * it. Place it inside the screen's keyboard-avoiding box, over the content it fades out.
 */
export function ComposerDock({
  conversationId,
  loading = false,
  draft,
  onChangeDraft,
  quotes = [],
  onChangeQuotes,
  streaming,
  onSend,
  onStop,
  onContinue,
  usage,
  progress,
  slideProgress,
  onBaseHeight,
  attachments,
  onChangeAttachments: setAttachments,
  editing = false,
  onCancelEdit,
  hidden = false,
  focusKey = 0,
  heroTop,
  model,
  onOpenModels,
  onEffortTierChange,
  fadeBleed = 0,
  pageGlow = false,
  noFade = false,
}: Props) {
  const { colors, scheme } = useTheme();
  const ambientTheme = EFFORT_AMBIENT[scheme];
  const input = useRef<TextInputInstance>(null);
  // A desktop window (see lib/layout).
  const wide = useWideLayout();
  // One already on its way shows in the chat instead.
  const outgoing = useOutgoing(conversationId);
  const queue = useChats((s) => (conversationId ? s.conversations[conversationId]?.queue : undefined))?.filter((m) => m !== outgoing);
  // A chat whose replies are written on a paired device says so, and waits while that can't be reached.
  const { run, online, hosted, endpoints, active } = useRun(conversationId ?? null);
  const blocked = !!run && !online;
  // A message sent while the reply waits on its questions answers them (see lib/chat submitMessage).
  const asking = useChats((s) => {
    const messages = conversationId && !loading ? s.conversations[conversationId]?.messages : undefined;
    return !!messages?.[messages.length - 1]?.content.some((p) => p.type === 'tool' && p.name === 'ask_user' && p.status === 'running');
  });
  // Likewise a plan waiting for approval: a message sent then is feedback on it.
  const reviewing = useChats((s) => {
    const messages = conversationId && !loading ? s.conversations[conversationId]?.messages : undefined;
    return !!messages?.[messages.length - 1]?.content.some((p) => p.type === 'tool' && p.name === 'exit_plan_mode' && p.status === 'running');
  });
  const selectedBackend = useBackends((s) => s.selected);
  const backendId = useChats((s) => conversationId ? s.conversations[conversationId]?.backendId ?? 'local' : selectedBackend);
  const remote = !run && backendId !== 'local';
  const followUpsOn = useSettings((s) => s.followUpSuggestions);
  const suggestedPrompt = useChats((s) => {
    if (!followUpsOn || !conversationId || loading || editing || streaming || asking || reviewing || blocked || outgoing || queue?.length) return;
    const chat = s.conversations[conversationId];
    const last = chat?.messages[chat.messages.length - 1];
    return chat?.memory !== false && last?.role === 'assistant' && last.status === 'done' && !last.interrupted
      ? last.suggestedPrompt : undefined;
  });
  const followUpSetting = useSettings((s) => s.followUp);
  const followUp = remote ? 'queue' : followUpSetting;
  const insets = useSafeAreaInsets();
  const belowScreen = useBelowScreen();
  // An Orchestrator runs the chat's turns on two models. The composer then names the pair (its title
  // comes from the screen), and its gauge is the planner's level: the model that takes each turn
  // first, at the level the pair gives it or, while it gives none, the provider default.
  const orchestrator = useChatOrchestrator(conversationId ?? null);
  const pair = orchestrator.kind === 'ready' ? orchestrator.pair : null;
  const turnModel = orchestrator.kind === 'ready'
    ? { ...orchestrator.pair.planner, effort: orchestrator.planner.effort }
    : active;
  const localEffort = useSettings(useShallow((s) => remote ? null : turnEffort({ endpoints, efforts: s.efforts }, turnModel)));
  const pairLabel = orchestratorLabel(orchestrator);
  // The button keeps the pair's name (the screen's title); its card adds both models it runs on.
  const composerModel = model && pairLabel ? { ...model, orchestrator: pairLabel } : model;
  const backend = useBackends((s) => s.remotes.find((b) => b.id === backendId));
  const remoteChoice = useChats(useShallow((s) => {
    const chat = conversationId ? s.conversations[conversationId] : undefined;
    return { model: chat?.model, effort: chat?.remote?.effort };
  }));
  const effort = remote ? resolveRemoteEffort(backend, remoteChoice.model ?? backend?.model, remoteChoice.effort) : localEffort;
  // Where resetting the level puts it: the backend's default for the model, else the usual one.
  const backendDefault = remote ? backend?.modelOptions?.[remoteChoice.model ?? backend?.model ?? '']?.defaultEffort : undefined;
  const effortDefault = effort ? (backendDefault && effort.levels.includes(backendDefault) ? backendDefault : defaultEffort(effort.levels)) : undefined;
  const changeEffort = (level: string) => {
    if (!remote) {
      const s = useSettings.getState();
      // The planner slider belongs to this pair, never to another pair or a single-model chat.
      if (pair) s.updateOrchestrator(pair.id, { planner: { ...pair.planner, effort: level } });
      else if (active) s.setEffort(active, level);
      return;
    }
    if (conversationId) useChats.getState().setRemote(conversationId, { effort: level });
    else if (backend) useBackends.getState().save({ ...backend, efforts: { ...backend.efforts, [backend.model]: level } });
  };
  // Chats that run elsewhere use the models there, so this device's subscription quota doesn't apply.
  const quota = useSubscriptionQuota(!remote && !run);
  const effortOpen = useUI((s) => s.effortOpen);
  const setEffortOpen = useUI((s) => s.setEffortOpen);
  // Screens under the one on top keep their dock mounted; only the visible one shows the slider.
  const focused = useSettledFocus();
  const showEffort = focused && effortOpen && !!effort;
  // The tier under the knob while the slider is up (including a mid-drag preview). It lights the
  // selector's starry backdrop; the committed tier lights the quieter page glow.
  const [shownTier, setShownTier] = useState<EffortTier>(0);
  // Reset during render (as ModelMenu does when its view flips) so reopening never inherits
  // the previous max glow for a frame before the slider reports its real tier.
  if (!showEffort && shownTier !== 0) setShownTier(0);
  const activeTier = effort ? effortTier(effort.levels, effort.level) : 0;
  useEffect(() => {
    onEffortTierChange?.(activeTier);
  }, [activeTier, onEffortTierChange]);
  const keyboard = useKeyboard();
  const keyboardVisible = keyboard.visible;
  const { input: focusedInput } = useReanimatedFocusedInput();
  const keyboardHeight = useSharedValue(keyboard.height);
  const keyboardActive = useSharedValue(keyboardVisible);
  const inputTag = useSharedValue<number | null>(null);
  const dockHeight = useSharedValue(0);
  const ownSlide = useSharedValue(0);
  const slide = slideProgress ?? ownSlide;
  const keyboardTakenOnUI = useSharedValue(false);
  const [keyboardTaken, setKeyboardTaken] = useState(false);
  const dockHidden = hidden || keyboardTaken;

  useLayoutEffect(() => {
    // Native view tags don't exist on web (the desktop app), where there's no keyboard to track.
    inputTag.set(Platform.OS === 'web' ? null : (findNodeHandle(input.current) ?? null));
  }, [inputTag, blocked]);

  useGenericKeyboardHandler({
    onStart: (e) => {
      'worklet';
      if (e.height > 0) keyboardActive.set(true);
    },
    onMove: (e) => {
      'worklet';
      keyboardHeight.set(e.height);
    },
    onInteractive: (e) => {
      'worklet';
      keyboardHeight.set(e.height);
    },
    onEnd: (e) => {
      'worklet';
      keyboardHeight.set(e.height);
      keyboardActive.set(e.height > 0);
    },
  }, []);

  useAnimatedReaction(
    () => {
      if (!focused || !keyboardActive.get()) return false;
      const tag = focusedInput.get()?.target;
      const composerTag = inputTag.get();
      // Keep the last owner across a brief gap in focus, including during dismissal.
      if (tag == null || composerTag == null) return null;
      return tag !== composerTag;
    },
    (taken) => {
      if (taken == null || taken === keyboardTakenOnUI.get()) return;
      keyboardTakenOnUI.set(taken);
      scheduleOnRN(setKeyboardTaken, taken);
    },
  );

  // Find and text prompts request the slide before their input takes focus.
  useAnimatedReaction(
    () => hidden || keyboardTakenOnUI.get(),
    (offscreen, previous) => {
      if (offscreen !== previous) slide.set(withTiming(offscreen ? 1 : 0, DOCK_SLIDE));
    },
  );

  const { resting: restingGap, closing } = useDockGap();
  // The parent pads for the keyboard. Travel past that padding and the dock's full height.
  const dockStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: slide.get() * (dockHeight.get() + keyboardHeight.get()) }],
    ...(closing ? { paddingBottom: restingGap - closing * progress.get() } : null),
  }));
  // The fade under the box moves down as the gap closes.
  const fadeStyle = useAnimatedStyle(() => ({ transform: [{ translateY: liquidGlass ? closing * progress.get() : 0 }] }));

  // The slider lives in an over-keyboard layer (its own window on top of the IME), so the
  // keyboard stays up underneath it, the veil paints across it, and every touch hits the
  // layer's scrim instead of a key. If the system dismisses the keyboard anyway (back
  // gesture), that layer can go down with it, so close the slider to match. The layer can
  // itself make the IME blink on mount, so a dismissal right as it appears is ignored.
  const overlayAppearedAt = useRef(0);
  useEffect(() => {
    if (!showEffort) return;
    overlayAppearedAt.current = Date.now();
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      if (Date.now() - overlayAppearedAt.current > 400) setEffortOpen(false);
    });
    return () => hide.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showEffort]);

  // The panel cross-fades with the composer both ways. The over-keyboard layer stays up until
  // the fade-out finishes; hiding it with the slider would cut the panel off mid-fade.
  const effortFade = useSharedValue(0);
  const [effortMounted, setEffortMounted] = useState(false);
  if (showEffort && !effortMounted) setEffortMounted(true);
  useEffect(() => {
    if (showEffort) {
      effortFade.set(withTiming(1, EFFORT_FADE));
      return;
    }
    effortFade.set(
      withTiming(0, EFFORT_FADE, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(setEffortMounted, false);
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showEffort]);
  const effortStyle = useAnimatedStyle(() => ({ opacity: effortFade.value }));
  const composerStyle = useAnimatedStyle(() => ({ opacity: 1 - effortFade.value }));
  // The keyboard fade beneath the slider cross-fades from the page background to the night-sky
  // sheet colour, so keys emerge from the same themed base while max is shown.
  const effects = useSettings((s) => s.specialEffects);
  const maxShown = showEffort && shownTier === 3 && effects;
  const themedFade = useSharedValue(0);
  useEffect(() => {
    themedFade.set(withTiming(maxShown ? 1 : 0, { duration: maxShown ? 340 : 180, easing: Easing.out(Easing.cubic) }));
  }, [maxShown, themedFade]);
  const themedFadeStyle = useAnimatedStyle(() => ({ opacity: themedFade.value }));
  // The composer's fade turns the page glow's colour along with the glow (EffortAmbient's timing).
  const glowFade = useSharedValue(pageGlow ? 1 : 0);
  useEffect(() => {
    glowFade.set(withTiming(pageGlow ? 1 : 0, { duration: pageGlow ? 340 : 180, easing: Easing.out(Easing.cubic) }));
  }, [pageGlow, glowFade]);
  const glowFadeStyle = useAnimatedStyle(() => ({ opacity: glowFade.value }));
  // The slider's layer covers the whole window, the tab bar included, so it counts from the window's foot.
  const panelBottom = keyboardVisible ? keyboard.height + KEYBOARD_GAP : restingGap + (belowScreen > insets.bottom ? belowScreen : 0);
  const bottomPad = keyboardVisible && !closing ? KEYBOARD_GAP : restingGap;
  // A glass box needs the messages behind it to show, so there only what's below its middle fades.
  const fadeFrame = liquidGlass ? [styles.glassFade, { height: bottomPad + GLASS_FADE }] : fadeBleed ? [StyleSheet.absoluteFill, { left: -fadeBleed, right: -fadeBleed }] : StyleSheet.absoluteFill;

  // Picking "Ask Clanker" on some text opens the box to ask about it.
  const quoteCount = quotes.length;
  // Only for what's added while its chat is up: opening one with quotes or an edit waiting in its
  // box doesn't raise the keyboard.
  const lastBox = useRef({ conversationId, quoteCount, editing });
  useEffect(() => {
    const last = lastBox.current;
    lastBox.current = { conversationId, quoteCount, editing };
    if (last.conversationId !== conversationId) return;
    if (quoteCount > last.quoteCount || (editing && !last.editing)) input.current?.focus();
  }, [conversationId, quoteCount, editing]);

  useEffect(() => {
    if (focusKey) input.current?.focus();
  }, [focusKey]);

  // Editing brings a queued message back into the box, after anything already being written there,
  // and its quotes back among the pills.
  const editQueued = (id: string) => {
    const message = conversationId && takeQueued(conversationId, id);
    if (!message) return;
    const queued = onChangeQuotes ? splitQuotes(message.text) : { quotes: [], text: message.text };
    onChangeDraft([draft.trimEnd(), queued.text].filter(Boolean).join('\n\n'));
    if (queued.quotes.length) onChangeQuotes?.([...quotes, ...queued.quotes]);
    setAttachments((prev) => [...prev, ...message.attachments.filter((a) => !uploadFailed(a))]);
    input.current?.focus();
  };
  const sendNow = (id: string) => {
    if (!conversationId) return;
    try {
      sendQueuedNow(conversationId, id);
    } catch (e) {
      Alert.alert('Could not send', e instanceof Error ? e.message : String(e));
    }
  };

  // Hidden while typing in it, the box lets go of the keyboard for whatever hid it.
  useEffect(() => {
    if (hidden) input.current?.blur();
  }, [hidden]);

  return (
    <>
      {/* Floats over the bottom of the content; what scrolls under it fades out into the
          background instead of being cut off at a hard edge. */}
      <Animated.View
        pointerEvents={dockHidden ? 'none' : 'box-none'}
        accessibilityElementsHidden={dockHidden}
        importantForAccessibility={dockHidden ? 'no-hide-descendants' : 'auto'}
        onLayout={(e) => {
          const { height } = e.nativeEvent.layout;
          dockHeight.set(height);
          // Mid-animation sizes race the UI thread; the layout after it settles is exact.
          const p = progress.get();
          if (p > 0 && p < 1) return;
          onBaseHeight(Math.round(height - dockGrowth(p, closing)));
        }}
        style={[
          styles.area,
          { paddingBottom: bottomPad },
          // 'auto', not undefined: react-native-web keeps the area's bottom: 0 for an undefined one, which
          // stretched the dock to the foot of the column and pushed the suggestions (placed under its
          // measured height) off the screen.
          heroTop != null && { top: heroTop, bottom: 'auto', paddingTop: 0, paddingBottom: 0 },
          dockStyle,
        ]}
      >
        {heroTop == null && !noFade && (
          <Animated.View pointerEvents="none" style={[fadeFrame, fadeStyle]}>
            <EdgeFade solid="bottom" style={StyleSheet.absoluteFill} />
          </Animated.View>
        )}
        {heroTop == null && !noFade && (
          <Animated.View pointerEvents="none" style={[fadeFrame, glowFadeStyle, fadeStyle]}>
            <EdgeFade solid="bottom" color={pageGlowEdgeColor(scheme, colors.background, 'bottom')} style={StyleSheet.absoluteFill} />
          </Animated.View>
        )}
        {/* Faded out rather than unmounted while the slider is up, so attached images survive,
            and untouchable as a backstop in case the overlay window mounts a beat late. */}
        <Animated.View style={composerStyle} pointerEvents={showEffort ? 'none' : 'auto'}>
          {conversationId && queue?.length ? (
            <QueuedMessages
              messages={queue}
              streaming={streaming}
              progress={progress}
              onEdit={editQueued}
              onDelete={(id) => deleteQueued(conversationId, id)}
              onSendNow={sendNow}
              allowSteer={!remote}
            />
          ) : null}
          {!!conversationId && !editing && !remote && <SwarmCard conversationId={conversationId} progress={progress} />}
          {!!conversationId && !editing && !remote && <ChatStatus conversationId={conversationId} progress={progress} />}
          {editing && (
            <View style={[styles.editing, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Feather name="edit-2" size={14} color={colors.textSecondary} />
              <Text style={[styles.editingText, { color: colors.textSecondary }]}>Editing message</Text>
              <Pressable onPress={onCancelEdit} hitSlop={10} accessibilityLabel="Cancel editing" style={styles.editingClose}>
                <Feather name="x" size={16} color={colors.textSecondary} />
              </Pressable>
            </View>
          )}
          {blocked ? (
            <View style={[styles.blocked, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <Feather name="wifi-off" size={18} color={colors.textSecondary} />
              <Text style={[styles.blockedText, { color: colors.textSecondary }]}>
                {hosted
                  ? `This ${conversationId ? 'chat' : 'project'} is on ${run.name}, which can’t be reached right now.${conversationId ? ' You’re seeing it as it last was here.' : ''}`
                  : run.device
                    ? `${run.name} can’t be reached right now, and this chat runs there.`
                    : 'This chat runs on a device that isn’t paired with this one.'}
              </Text>
              {!hosted && (
                <Pressable
                  onPress={() => (conversationId ? setChatRun(conversationId, null) : useBackends.getState().select('local'))}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.blockedButton, { backgroundColor: colors.sendBg, opacity: pressed ? 0.8 : 1 }]}
                >
                  <Text style={[styles.blockedButtonText, { color: colors.sendFg }]}>Run here instead</Text>
                </Pressable>
              )}
            </View>
          ) : (
          <Composer
            text={draft}
            suggestedPrompt={suggestedPrompt}
            onChangeText={onChangeDraft}
            quotes={quotes}
            onRemoveQuote={(index) => onChangeQuotes?.(quotes.filter((_, i) => i !== index))}
            attachments={attachments}
            onChangeAttachments={setAttachments}
            placeholder={
              editing ? 'Edit message' : asking ? 'Answer the question' : reviewing ? 'Give feedback on the plan' : streaming ? (followUp === 'steer' ? 'Steer the reply' : 'Queue a follow-up') : run ? `Ask ${run.name}` : 'Ask anything'
            }
            inputRef={input}
            streaming={streaming}
            onSend={onSend}
            onStop={onStop}
            onContinue={onContinue}
            // A desktop has no on-screen keyboard to wait for: the box stays open, toolbar and all,
            // in a narrow window too.
            keyboardVisible={(wide || Platform.OS === 'web' || keyboardVisible) && !dockHidden}
            // Its popovers live in the root overlay, so they'd float over a page pushed on top
            // (the desktop's Library, say) unless closed while this screen isn't the one showing.
            hidden={dockHidden || !focused}
            faded={showEffort}
            effort={
              effort
                ? wide
                  ? { ...effort, defaultLevel: effortDefault, onChange: changeEffort }
                  : { ...effort, onPress: () => setEffortOpen(true) }
                : undefined
            }
            desktop={wide}
            model={wide ? composerModel : undefined}
            onOpenModels={onOpenModels}
            tray={heroTop != null}
            context={usage}
            quota={quota}
            progress={progress}
            conversationId={conversationId ?? null}
            loading={loading}
            remote={remote}
          />
          )}
        </Animated.View>
      </Animated.View>

      {/* The layer floats above the keyboard window, so the keyboard keeps showing under the
          veil and stays untouched: every tap lands on this layer's scrim. */}
      <OverKeyboardView visible={effortMounted}>
        <GestureHandlerRootView style={styles.overlay}>
          {effortMounted && (
            // Transparent: it only catches taps. The veil gradients below do the visual work,
            // so the header and content above the fade stay undimmed, as in ChatGPT.
            <Pressable style={styles.scrim} onPress={() => setEffortOpen(false)} accessibilityLabel="Close effort" />
          )}
          {effortMounted && effort && (
            // At max effort the selector page takes a night-sky wash, faint over the chat and
            // deepening toward the sheet. It sits above the chat and below the sheet, never
            // catching touches.
            // It stops at the keyboard, which stays readable under the same fade as lower levels.
            <EffortAmbient variant="selector" active={maxShown} style={{ bottom: keyboardVisible ? keyboard.height : 0 }} />
          )}
          {effortMounted && effort && (
            // A full-width column from the top of the fade to the screen bottom. Every veil
            // piece lies inside it: Android dropped most of the pieces that used to hang
            // outside the panel's bounds while the keyboard was up, leaving a strip at the left.
            <Animated.View pointerEvents={showEffort ? 'box-none' : 'none'} style={[styles.effort, effortStyle]}>
              {/* Content fades out into solid background just above the label. */}
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                <EdgeFade solid="bottom" style={styles.veilFade} />
                {/* Solid behind the label and slider; without a keyboard it runs flush to the
                    screen bottom. With one, the keyboard fade below takes over at its foot. */}
                <View
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: VEIL_FADE,
                    bottom: keyboardVisible ? panelBottom : 0,
                    backgroundColor: colors.background,
                  }}
                />
              </View>
              {/* At max effort the same veil cross-fades to the night-sky colour, so it keeps
                  the lower levels' shape (no box around the slider) and stops at the keyboard. */}
              <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, themedFadeStyle]}>
                <EdgeFade solid="bottom" color={ambientTheme.sheet} style={styles.veilFade} />
                <View
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: VEIL_FADE,
                    bottom: keyboardVisible ? panelBottom : 0,
                    backgroundColor: ambientTheme.sheet,
                  }}
                />
              </Animated.View>
              {/* In-flow spacers and content set the column's height. */}
              <View pointerEvents="none" style={styles.veilFade} />
              <View
                pointerEvents="box-none"
                style={[styles.panel, { paddingBottom: keyboardVisible ? GLOW_ROOM : panelBottom }]}
              >
                <EffortSlider
                  levels={effort.levels}
                  value={effort.level}
                  onChange={changeEffort}
                  onTierChange={setShownTier}
                />
              </View>
              {keyboardVisible && <View pointerEvents="none" style={{ height: panelBottom }} />}
              {/* Over the keyboard the veil keeps going as a gradient — solid just below the
                  slider, washing out toward the bottom of the screen so the keys emerge from
                  it, as in ChatGPT. */}
              {keyboardVisible && (
                <>
                  <EdgeFade solid="top" style={[styles.keyboardFade, { height: panelBottom }]} />
                  <Animated.View
                    pointerEvents="none"
                    style={[styles.keyboardFade, { height: panelBottom }, themedFadeStyle]}
                  >
                    <EdgeFade solid="top" color={ambientTheme.sheet} style={StyleSheet.absoluteFill} />
                  </Animated.View>
                </>
              )}
            </Animated.View>
          )}
        </GestureHandlerRootView>
      </OverKeyboardView>
    </>
  );
}

/**
 * The effort levels the chat's next turn can be asked for, and the level it asks for: the level
 * saved for the model, or the Orchestrator's own for its planner while that model still takes it -
 * the same order lib/chat resolves when it sends. Null for models with no effort control.
 */
export function turnEffort(state: Parameters<typeof resolveEffort>[0], ref: (ModelRef & { effort?: string }) | null) {
  const base = resolveEffort(state, ref);
  if (!base) return null;
  const pinned = ref?.effort;
  return pinned && base.levels.includes(pinned) ? { ...base, level: pinned } : base;
}

const styles = StyleSheet.create({
  area: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingTop: COMPOSER_FADE },
  glassFade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  // The overlay host is stretched to the full screen by its native side; children fill it.
  overlay: { flex: 1 },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  effort: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  veilFade: { height: VEIL_FADE },
  keyboardFade: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  panel: { paddingHorizontal: 28, paddingTop: VEIL_CAP },
  editing: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 6,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  editingText: { fontSize: 13 },
  blocked: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    marginHorizontal: 16,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
  blockedText: { flex: 1, minWidth: 180, fontSize: 14, lineHeight: 20 },
  blockedButton: { height: 36, borderRadius: 18, paddingHorizontal: 14, justifyContent: 'center' },
  blockedButtonText: { fontSize: 14, fontWeight: '500' },
  editingClose: { padding: 2 },
});
