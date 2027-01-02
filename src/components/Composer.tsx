import { useVoiceCall } from '@/components/VoiceCall';
import { withCallMic } from '@/lib/live/microphone';
import { useRun } from '@/lib/devices/runs';
import { hostFiles } from '@/lib/devices/workspaceFiles';
import { useWorkflows } from '@/store/workflows';
import Feather from '@expo/vector-icons/Feather';
import * as Haptics from '@/lib/haptics';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { ActivityIndicator, Dimensions, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, type GestureResponderEvent, type HostInstance, type TextInputInstance, type TextStyle } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AttachmentMenu, type AttachAction } from '@/components/AttachmentMenu';
import { BrandIcon, type BrandId } from '@/components/BrandIcon';
import { showGoalDetails } from '@/components/GoalSheet';
import { MentionBackdrop } from '@/components/MentionBackdrop';
import { MentionMenu } from '@/components/MentionMenu';
import {
  attachmentUri,
  copiedLocalFiles,
  deleteAttachment,
  importPastedMedia,
  importCopied,
  importDropped,
  importFile,
  pickFiles,
  pickMedia,
} from '@/lib/attachments';
import { bringIntoBox, sendingUploads } from '@/lib/boxUploads';
import { canCompact, cycleChatMode, setChatMode } from '@/lib/chat';
import { compactCommand, goalCommand, modelCommand, planCommand } from '@/lib/commands';
import { chatMode, DEFAULT_MODE, MODE_LABEL, nextMode } from '@/lib/permissions';
import { attachmentFor, type LibraryItem } from '@/lib/library';
import {
  atScope,
  atSections,
  loadMentions,
  browseSections,
  filterSections,
  mentionFor,
  mentionLabels,
  mentionSpans,
  mentionTrigger,
  placeCommand,
  SLASH_KINDS,
  slashSections,
  splitQuery,
  type MentionOption,
} from '@/lib/mentions';
import { onFileMention } from '@/lib/composerMention';
import {
  CONTEXT_METER_WIDTH,
  CONTEXT_RING_SIZE,
  ContextMeter,
  ContextPopover,
  ContextRing,
} from '@/components/ContextUsage';
import { ComposerPopover } from '@/components/ComposerPopover';
import { ContextMenu, type MenuAnchor } from '@/components/ContextMenu';
import { EFFORT_METER_EXTENT, EffortMeter } from '@/components/EffortMeter';
import { EffortAmbient } from '@/components/EffortAmbient';
import { EffortSlider } from '@/components/EffortSlider';
import { promptNewProject } from '@/components/ChatMenu';
import { ModelMenu } from '@/components/desktop/ModelMenu';
import { FileIcon } from '@/components/FileIcon';
import { LineIcon, type LineIconName } from '@/components/LineIcon';
import { HorizontalScroll } from '@/components/HorizontalScroll';
import { measureInOverlay } from '@/components/OverlayHost';
import { NeedsYouStrip } from '@/components/NeedsYou';
import { QUOTA_METER_WIDTH, QuotaMeter, QuotaPopover, quotaMeterLabel } from '@/components/QuotaUsage';
import type { AttachmentPart, FilePart, ImagePart } from '@/lib/providers';
import type { EffortTier } from '@/lib/effortTheme';
import { describeEffort } from '@/lib/providers/effort';
import { useImagePaste } from '@/components/useImagePaste';
import { useWebFileAttach } from '@/components/useWebFileAttach';
import { notify } from '@/components/Dialogs';
import { useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import type { ContextUsage } from '@/lib/usage';
import { useChats } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { useUI } from '@/store/ui';
import { chatBox, useDrafts } from '@/store/drafts';
import type { SubscriptionQuota } from '@/lib/useSubscriptionQuota';
import { DictationBar } from '@/components/DictationBar';
import { DictationPill } from '@/components/DictationPill';
import { ComputerRunCard } from '@/components/ComputerRunCard';
import { useSettledFocus } from '@/components/tabFrameContext';
import { speechOffered } from '@/lib/speech';
import { uid } from '@/lib/storage';
import { useDictation } from '@/store/dictation';
import { useSettings } from '@/store/settings';
import { startLiveSession } from '@/lib/live/driver';
import { liveSupported, realtimeProvider } from '@/lib/live/models';
import { startVoiceSession } from '@/lib/computer/voice';

// The composer is a one-line pill while the keyboard is down and a two-row box (text above,
// toolbar below) while the keyboard is available to it. One progress value drives every dimension
// between the two. A toolbar button can briefly blur the input while keeping the box expanded.
const ROW = 52;
// A file's name that says it's an image, for when the system can't say what type it is.
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp|heic|avif)$/i;
const BUTTON = 36;
const TOOLBAR_PAD = 8;
/** The most the permission mode's slot opens to: more than its longest label needs. */
const MODE_SLOT_MAX = 220;
const COLLAPSED = { margin: 36, padLeft: TOOLBAR_PAD + BUTTON + 2, padRight: TOOLBAR_PAD + BUTTON + 8, padBottom: 0 };
const EXPANDED = { margin: 12, padLeft: 16, padRight: 16, padBottom: ROW - 6 };
const TWEEN = { duration: 80, easing: Easing.bezier(0.2, 0, 0, 1) };
const TOOLBAR_GAP = 4;
// The visible space wanted between neighbouring toolbar icons once expanded. The effort gauge is
// drawn well inside its round button while the two meters fill their boxes, so equal box gaps
// read as uneven; the meters' padding makes up the difference.
const ICON_SPACING = 14;
// Empty space inside the effort button on either side of its drawn gauge.
const EFFORT_INSET = (BUTTON - EFFORT_METER_EXTENT) / 2;
// Empty space inside the Stop button beside its square, when it sits uncoloured next to Send.
const STOP_INSET = (BUTTON - 12) / 2;
// Empty space inside the dictation button on either side of its microphone (18pt Feather glyph, 12pt drawn).
const MIC_INSET = (BUTTON - 12) / 2;
// The visible space between neighbours on a phone's right-hand side: what the microphone has beside
// the solid Send button with nothing adjusted.
const TRAILING_SPACING = TOOLBAR_GAP + MIC_INSET;
// The same on a desktop, where the row starts with the model's name and has room for a little more.
const DESKTOP_TRAILING_SPACING = 20;
// Empty space inside the computer use button on either side of its pointer (18pt Feather glyph, 14pt drawn).
const LIVE_INSET = (BUTTON - 14) / 2;
// Side padding of the model button, and right padding of the desktop effort one: bare text at rest.
const MODEL_PAD = 10;
const EFFORT_PILL_PAD = 12;
// Empty space inside the attach button beside its plus (24pt Feather glyph: 14pt of lines plus round caps).
const ATTACH_INSET = (BUTTON - 16) / 2;
// Room on each side of a desktop's context ring, which sits right of the plus: with the plus's own
// inset it puts the ring ICON_SPACING from it. The hit slop gives the pointer more.
const RING_PAD = Math.max(0, ICON_SPACING - ATTACH_INSET);

// The text box's font and padding (the copy that colors mentions on the web must match them).
const INPUT_TEXT = { fontSize: 17, lineHeight: 22, paddingVertical: (ROW - 22) / 2 } as const;

// The mention list's tallest, and the room it keeps from the top of the screen.
const MENTION_MAX_HEIGHT = 320;
const MENTION_TOP_ROOM = 16;

/** Margin that puts two trailing buttons' drawings `spacing` apart, from the empty space each has inside. */
const trailingMargin = (leftInset: number, rightInset: number, spacing = TRAILING_SPACING) => spacing - TOOLBAR_GAP - leftInset - rightInset;

/** How much taller the box stands at a given progress than it does collapsed. */
export function composerGrowth(progress: number) {
  'worklet';
  return interpolate(progress, [0, 1], [0, EXPANDED.padBottom - COLLAPSED.padBottom]);
}

/** The box's distance from either side of the screen at a given progress. */
export function composerMargin(progress: number) {
  'worklet';
  return interpolate(progress, [0, 1], [COLLAPSED.margin, EXPANDED.margin]);
}

/** The model button in a desktop composer's toolbar: what the chat runs on, and a way to change it. */
export type ComposerModel = {
  title: string;
  /** The provider's or backend's mark, with friendly model names on. */
  brand?: BrandId;
  /** The remote backend it runs on, for a remote chat. */
  backend?: string;
  /**
   * The chat runs its turns on an Orchestrator rather than on `title` alone (which is the pair's
   * name): its two models, raw ids, and a note when a side or the pair itself is missing. The card
   * says both models, since the turns pass between them.
   */
  orchestrator?: { planner?: string; executor?: string; note?: string };
  /** Opens the full model sheet (search, backends, accounts), from the bottom of the card's list. */
  onPress: () => void;
};

/**
 * Side margins for the box, or for a card lined up with it `inset` further in. A desktop window
 * keeps the box expanded, so it gets them fixed: react-native-web never applies an animated margin
 * (the box stayed at its collapsed one).
 */
export function useComposerMargins(progress: SharedValue<number>, inset = 0) {
  const wide = useWideLayout();
  const animated = useAnimatedStyle(() => {
    if (wide) return {};
    const margin = composerMargin(progress.value) + inset;
    return { marginLeft: margin, marginRight: margin };
  }, [wide, inset]);
  return wide ? [{ marginLeft: EXPANDED.margin + inset, marginRight: EXPANDED.margin + inset }, animated] : animated;
}

type Props = {
  text: string;
  onChangeText: (text: string) => void;
  /** Text picked from the chat to ask about, shown as pills above the text. */
  quotes: string[];
  onRemoveQuote: (index: number) => void;
  /** Held by the dock, so a queued message can be brought back here to edit. */
  attachments: AttachmentPart[];
  onChangeAttachments: Dispatch<SetStateAction<AttachmentPart[]>>;
  placeholder: string;
  suggestedPrompt?: string;
  inputRef: RefObject<TextInputInstance | null>;
  /** While a reply streams, Stop shows beside Send, or alone when there's nothing to send. */
  streaming: boolean;
  onSend: (text: string, attachments: AttachmentPart[]) => void;
  onStop: () => void;
  /** When set and the box is empty, replaces Send with a Continue button to resume the interrupted turn. */
  onContinue?: () => void;
  /** Keeps the box expanded while the keyboard is available to it. */
  keyboardVisible: boolean;
  /** The dock is out of view, so its overlays should be closed too. */
  hidden: boolean;
  /** Shown when the selected model takes an effort level. On a desktop it opens a card on the
   *  composer to pick the level with (onChange); on a phone onPress opens the dock's slider. */
  effort?: { levels: string[]; level: string; defaultLevel?: string; onPress?: () => void; onChange?: (level: string) => void };
  /** The desktop app: the effort button names its level and opens its card on the box. */
  desktop?: boolean;
  /** Chips under the box for a new chat on a desktop: start it in a project, mention a file, use a plugin. */
  tray?: boolean;
  /** The desktop app: the model button, which names the effort level too and picks both in a card. */
  model?: ComposerModel;
  /** Opens the model sheet for /model where there's no model button (a phone or a narrow window). */
  onOpenModels?: () => void;
  /** Shown beside the effort gauge while expanded, when context usage is turned on. */
  context?: ContextUsage | null;
  /** Shown beside the context gauge while expanded, when the model runs on a subscription. */
  quota?: SubscriptionQuota | null;
  /** Expansion, 0 collapsed to 1 expanded. The composer drives it; the screen reads it so the
   *  conversation's inset can follow the box's growth on the UI thread. */
  progress: SharedValue<number>;
  /** The chat it sends to (null for one yet to start), whose workspace and siblings "@" offers. */
  conversationId?: string | null;
  /** That chat is still opening: its messages mustn't be used yet (see lib/useChatReady). */
  loading?: boolean;
  /** A remote chat: "@" offers only Library files, and there are no commands, skills or plugins. */
  remote?: boolean;
  /**
   * The side chat's box (the desktop workbench's), beside the chat `conversationId` names: it offers
   * nothing that acts on that chat (commands, plugins, skills), picks among the models on this
   * computer, leaves files mentioned from elsewhere to the chat's own box, and waits for a running
   * answer before sending.
   */
  side?: boolean;
};

/**
 * The chat's permission mode, cycled by tapping it or by Shift+Tab in the box (see lib/permissions):
 * Accept edits, the default, asks before shell commands that look hard to undo; Auto runs everything;
 * Plan changes nothing until the user approves a plan.
 */
function ModeChip({ conversationId }: { conversationId?: string | null }) {
  const { colors } = useTheme();
  const setMode = useChats((s) => (conversationId ? s.conversations[conversationId]?.mode : undefined));
  const pending = useSettings((s) => s.newChatMode);
  const setPending = useSettings((s) => s.setNewChatMode);
  // On the Opening screen the button sets the mode the first chat will start in; in a chat, it's the chat's.
  const mode = setMode ?? (conversationId ? DEFAULT_MODE : pending);
  const cycle = () => (conversationId ? cycleChatMode(conversationId) : setPending(nextMode(pending)));
  const tint = mode === DEFAULT_MODE ? colors.textSecondary : colors.accentText;
  return (
    <Pressable
      onPress={cycle}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={`Permission mode: ${MODE_LABEL[mode]}`}
      {...({ title: 'Permission mode (Shift+Tab)' } as object)}
      accessibilityHint="Tap to switch: Accept edits, Auto, Plan"
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.modeChip,
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <Feather name={mode === 'plan' ? 'map' : mode === 'auto' ? 'zap' : 'edit-3'} size={15} color={tint} />
      <Text numberOfLines={1} style={[styles.modeText, { color: tint }]}>{MODE_LABEL[mode]}</Text>
    </Pressable>
  );
}

export function Composer({
  text,
  onChangeText,
  quotes,
  onRemoveQuote,
  attachments,
  onChangeAttachments: setAttachments,
  placeholder,
  suggestedPrompt,
  inputRef: input,
  streaming,
  onSend,
  onStop,
  onContinue,
  keyboardVisible,
  hidden,
  effort,
  context,
  quota,
  progress,
  conversationId = null,
  loading = false,
  remote = false,
  side = false,
  desktop = false,
  tray = false,
  model,
  onOpenModels,
}: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  // Voice dictation: each composer is its own owner, so only the one dictating shows the bar.
  const [composerId] = useState(() => uid());
  const dictate = speechOffered();
  const voiceCall = useVoiceCall(conversationId);
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);
  const dictationPhase = useDictation((s) => s.phase);
  const dictationOwner = useDictation((s) => s.owner);
  const listening = dictationOwner === composerId && (dictationPhase === 'recording' || dictationPhase === 'requesting');
  const finishingDictation = dictationOwner === composerId && dictationPhase === 'finishing';
  // While dictating, the bottom row turns into the dictation pill (Cancel, the wave, Stop, Send).
  const dictating = listening || finishingDictation;
  // Send was tapped mid-dictation: it goes once the last words are in the draft.
  const [sendAfterDictation, setSendAfterDictation] = useState(false);
  // Live mode: a spoken conversation with a realtime model that sees the screen and uses the computer.
  // The orb shows progress while it runs (lib/computer/orb, components/ComputerOrb).
  // Shown whenever computer use is on in the desktop app. With a realtime model set up (Settings →
  // Computer → Live mode) it is a spoken conversation; otherwise the orb listens through on-device
  // dictation and the chat's own model does the work (lib/computer/voice).
  const liveConfig = useSettings((s) => liveSupported() && s.computer.mode !== 'off');
  const liveReady = useSettings((s) => {
    const live = s.computer.live;
    const endpoint = live ? s.endpoints.find((e) => e.id === live.endpointId) : undefined;
    return !!endpoint && realtimeProvider(endpoint) === live?.provider;
  });
  const [liveOn, setLiveOn] = useState(false);
  const liveAbort = useRef<AbortController | null>(null);
  const toggleLive = () => {
    if (liveAbort.current) {
      liveAbort.current.abort();
      return;
    }
    if (['recording', 'requesting', 'finishing'].includes(useDictation.getState().phase)) return notify('Computer use', 'Finish dictating first.');
    const controller = new AbortController();
    liveAbort.current = controller;
    setLiveOn(true);
    withCallMic(() => (liveReady ? startLiveSession : startVoiceSession)({ conversationId, signal: controller.signal }))
      .then(({ ended }) => ended)
      .then(reason => {
        if (liveReady && !controller.signal.aborted && reason !== 'Stopped.') notify('Computer use ended', reason);
      })
      .catch((e) => {
        notify('Computer use', e instanceof Error ? e.message : String(e));
        return '';
      })
      .finally(() => {
        if (liveAbort.current === controller) {
          liveAbort.current = null;
          setLiveOn(false);
        }
      });
  };
  useEffect(() => () => liveAbort.current?.abort(), []);
  const images = attachments.filter((a): a is ImagePart => a.type === 'image');
  const files = attachments.filter((a): a is FilePart => a.type === 'file' && !a.uploading);
  // Still coming in. Sending doesn't wait for them: they catch up with the message (see lib/uploads).
  const uploading = attachments.filter((a): a is FilePart => a.type === 'file' && !!a.uploading);
  const canSend = !(side && streaming) && (text.trim().length > 0 || attachments.length > 0 || quotes.length > 0);
  const showContinue = !streaming && !canSend && !!onContinue;
  const hint = !text && !canSend && !showContinue && !streaming && !dictating && !sendAfterDictation ? suggestedPrompt : undefined;
  const sendEnabled = canSend || !!hint;
  // While a reply streams, sending queues or steers, and Stop stays beside Send.
  const bothButtons = streaming && canSend;
  // A zero-impact overlay inside the box that we can measure (Animated.View refs are awkwardly
  // typed); its window position is the box's content top-left.
  const box = useRef<HostInstance>(null);
  useWebAutoGrow(input, text);

  // Popovers: the attach menu hangs off the box's top-left corner and the context breakdown off
  // its top-right, measured at open time so they track the box wherever the keyboard pushed it.
  const [popover, setPopover] = useState<'attach' | 'context' | 'quota' | 'browse' | 'effort' | 'model' | null>(null);
  // The desktop effort card takes the night-sky backdrop while its slider shows max.
  const [effortShownTier, setEffortShownTier] = useState<EffortTier>(0);
  if ((popover !== 'effort' || hidden) && effortShownTier !== 0) setEffortShownTier(0);
  const effortLit = !hidden && popover === 'effort' && effortShownTier === 3;
  // The model card lines up with its button, dropping below it when there's room (a new chat's box
  // partway down the window) and popping up above it otherwise.
  const modelButton = useRef<HostInstance>(null);
  const [modelAnchor, setModelAnchor] = useState<{ right: number; top?: number; bottom?: number; hostWidth: number }>({
    right: 12,
    bottom: 96,
    hostWidth: Dimensions.get('window').width,
  });
  // The card opens on the effort level, or for /model straight on the list of models.
  const [modelView, setModelView] = useState<'effort' | 'models'>('effort');
  const openModelMenu = (view: 'effort' | 'models') => {
    measureInOverlay(modelButton.current, ({ x, y, width, height, hostWidth, hostHeight }) => {
      const below = hostHeight - (y + height);
      setModelAnchor({
        right: hostWidth - x - width,
        hostWidth,
        ...(below > 440 ? { top: y + height + 8 } : { bottom: hostHeight - y + 8 }),
      });
      setModelView(view);
      setPopover('model');
    });
  };
  /** Shows the models to pick from, for /model. */
  const openModels = () => {
    if (model) {
      openModelMenu('models');
      return;
    }
    if (Platform.OS !== 'web') input.current?.blur();
    onOpenModels?.();
  };
  const [anchor, setAnchor] = useState({
    x: TOOLBAR_PAD + 8,
    right: COLLAPSED.margin,
    bottom: 96,
    hostWidth: Dimensions.get('window').width,
    // The box's own left edge, width and top, for the mention list that spans it.
    left: COLLAPSED.margin,
    width: Dimensions.get('window').width - COLLAPSED.margin * 2,
    top: 400,
  });
  // The right-hand icons are spaced by what's drawn, not by their buttons: each leaves a different
  // amount of its button empty. The margins go on the left of the computer use button, of the
  // microphone, and of whichever of Stop, Continue and Send comes first after them.
  const trailingSpacing = desktop ? DESKTOP_TRAILING_SPACING : TRAILING_SPACING;
  const marginAfter = (leftInset: number | undefined, rightInset: number) =>
    leftInset === undefined ? 0 : trailingMargin(leftInset, rightInset, trailingSpacing);
  // The empty space at the right of what each one follows; undefined when it comes first.
  const beforeLive = model ? MODEL_PAD : effort ? (desktop ? EFFORT_PILL_PAD : EFFORT_INSET) : undefined;
  const beforeMic = liveConfig ? LIVE_INSET : beforeLive;
  const beforeAction = dictate ? MIC_INSET : beforeMic;
  const liveMargin = liveConfig ? marginAfter(beforeLive, LIVE_INSET) : 0;
  const micMargin = dictate ? marginAfter(beforeMic, MIC_INSET) : 0;
  const actionMargin = marginAfter(beforeAction, bothButtons ? STOP_INSET : 0);
  const sendMargin = bothButtons ? marginAfter(STOP_INSET, 0) : actionMargin;
  // Collapsed, the text runs up to the right-hand buttons, so leave room for the mic and effort ones too.
  const collapsedPadRight =
    COLLAPSED.padRight +
    (liveConfig ? BUTTON + TOOLBAR_GAP : 0) +
    (dictate ? BUTTON + TOOLBAR_GAP : 0) +
    (effort ? BUTTON + TOOLBAR_GAP : 0) +
    (bothButtons ? BUTTON + TOOLBAR_GAP : 0) +
    liveMargin +
    micMargin +
    actionMargin;

  // Keep the toolbar expanded during brief focus changes, such as tapping a toolbar button.
  useEffect(() => {
    progress.set(withTiming(keyboardVisible ? 1 : 0, TWEEN));
  }, [keyboardVisible, progress]);

  // Dismissing the keyboard (back gesture, swipe) can leave the input focused on Android, so
  // blur it to make the next tap fire again. Collapse no longer depends on this — the keyboard
  // state drives it.
  useEffect(() => {
    const blur = () => input.current?.blur();
    const subs = [Keyboard.addListener('keyboardWillHide', blur), Keyboard.addListener('keyboardDidHide', blur)];
    return () => subs.forEach((s) => s.remove());
  }, [input]);

  const boxMargins = useComposerMargins(progress);
  const boxStyle = useAnimatedStyle(() => ({
    paddingBottom: COLLAPSED.padBottom + composerGrowth(progress.value),
  }));
  const inputStyle = useAnimatedStyle(() => ({
    paddingLeft: interpolate(progress.value, [0, 1], [COLLAPSED.padLeft, EXPANDED.padLeft]),
    paddingRight: interpolate(progress.value, [0, 1], [collapsedPadRight, EXPANDED.padRight]),
  }));
  // Toolbar: attach and the quota bar on the left; the context meter, effort gauge, then Stop
  // and/or Send on the right. A desktop moves the context ring to the left, beside attach. The meters' padding is set by what they sit beside, so the
  // icons on each side end up evenly spaced.
  // A desktop shows a ring instead of the bar.
  const meterPadRight = desktop
    ? 0
    : Math.max(0, trailingMargin(0, effort ? EFFORT_INSET : liveConfig ? LIVE_INSET : dictate ? MIC_INSET : bothButtons ? STOP_INSET : 0));
  const meterWidth = desktop ? CONTEXT_RING_SIZE + 2 * RING_PAD : CONTEXT_METER_WIDTH + meterPadRight;
  // The quota bar follows the plus, or on a desktop the context ring when there is one.
  const quotaGap = Math.max(0, ICON_SPACING - (desktop && context ? RING_PAD : ATTACH_INSET));

  // The meters grow in with the expanded toolbar; collapsed, they take no room (their gap included).
  const meterStyle = useAnimatedStyle(() => ({
    width: interpolate(progress.value, [0, 1], [0, meterWidth]),
    // On a phone it sits in the gapped trailing row, so collapsed it gives back its gap too.
    marginRight: desktop ? 0 : interpolate(progress.value, [0, 1], [-TOOLBAR_GAP, 0]),
    opacity: progress.value,
  }));
  const quotaStyle = useAnimatedStyle(() => ({
    width: interpolate(progress.value, [0, 1], [0, QUOTA_METER_WIDTH]),
    marginLeft: interpolate(progress.value, [0, 1], [0, quotaGap]),
    opacity: progress.value,
  }));
  // A narrow box, collapsed, has no room for the permission mode beside the text: it grows in too.
  const wide = useWideLayout();
  const hideMode = !wide && !keyboardVisible;
  const modeStyle = useAnimatedStyle(
    () => (wide ? { maxWidth: MODE_SLOT_MAX, opacity: 1 } : { maxWidth: interpolate(progress.value, [0, 1], [0, MODE_SLOT_MAX]), opacity: progress.value }),
    [wide]
  );

  const pickIn = (load: (picked: () => void) => Promise<AttachmentPart[]>, failure = 'Could not attach', name?: string) =>
    bringIntoBox(setAttachments, load, (message) => notify(failure, message), name);
  /** Like pickIn, for what there's no picker for: it starts coming in at once. */
  const bringIn = (load: () => Promise<AttachmentPart[]>, failure?: string, name?: string) =>
    pickIn((begin) => {
      begin();
      return load();
    }, failure, name);
  // Media from the phone's own Paste menu or its keyboard.
  useImagePaste(input, (id, index) => bringIn(async () => [await importPastedMedia(id, index)], 'Could not paste'));
  // The chat's own box takes files dropped anywhere on the window; the side chat's, those dropped on it.
  const dragging = useWebFileAttach(input, {
    onFiles: (blobs) => void bringIn(() => importDropped(blobs), 'Could not attach'),
    onCopiedFiles: async () => {
      const copied = await copiedLocalFiles();
      if (copied.length) await bringIn(() => importCopied(copied), 'Could not paste');
    },
    dropZone: side ? box : 'window',
    enabled: !hidden,
  });

  const attach = async (source: AttachAction) => {
    setPopover(null);
    // The Plugins row lists plugins, skills and commands.
    if (source === 'plugins') {
      openPopover('browse');
      return;
    }
    if (source === 'files') await pickIn(pickFiles);
    else await pickIn((picked) => pickMedia(source === 'camera' ? 'camera' : 'library', picked));
  };

  // Dismissing the keyboard or folding/unfolding moves the composer out from under an open popover.
  useEffect(() => {
    if (!popover) return;
    const close = () => setPopover(null);
    if (hidden) {
      close();
      return;
    }
    const kb = Keyboard.addListener('keyboardDidHide', close);
    const dim = Dimensions.addEventListener('change', close);
    return () => {
      kb.remove();
      dim.remove();
    };
  }, [hidden, popover]);

  // Popovers float above the box, anchored where it measures to sit in the root overlay host.
  // Keeping them in the main Activity window (instead of Modal or OverKeyboardView) leaves the
  // keyboard open without relying on a separate WindowManager panel.
  const measureBox = useCallback((then?: () => void) => {
    measureInOverlay(box.current, ({ x, y, width, hostWidth, hostHeight }) => {
      setAnchor({ x: x + TOOLBAR_PAD, right: hostWidth - x - width, bottom: hostHeight - y + 8, hostWidth, left: x, width, top: y });
      then?.();
    });
  }, []);
  const openPopover = (which: 'attach' | 'context' | 'quota' | 'browse' | 'effort') => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    measureBox(() => setPopover(which));
  };

  // ---- mentions: "@" for plugins, skills, files, folders and chats; "/" for commands ----
  // The cursor, to find the "@" or "/" being typed before it.
  const [selection, setSelection] = useState({ start: text.length, end: text.length });
  const cursor = Math.min(selection.end, text.length);
  // Dictation inserts where the cursor is, if the box has focus; otherwise at the end.
  const selectionRef = useRef(selection);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);
  const focusedRef = useRef(false);
  const toggleDictation = () => {
    if (!dictate || liveOn) return;
    if (voiceCall.active) return voiceCall.toggle();
    const d = useDictation.getState();
    if (d.phase === 'idle') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void d.start({
        owner: composerId,
        conversationId,
        getText: () => textRef.current,
        getSelection: () => (focusedRef.current ? selectionRef.current : null),
        setText: onChangeText,
      });
    } else if (d.phase === 'recording' || d.phase === 'requesting') {
      d.stop();
    } else if (d.phase === 'review' || d.phase === 'error') {
      d.dismiss();
    }
  };
  const toggleDictationRef = useRef(toggleDictation);
  useEffect(() => {
    toggleDictationRef.current = toggleDictation;
  });
  // Ctrl+Shift+M (or Cmd+Shift+M) toggles dictation in the desktop app.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !dictate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'm' || !e.shiftKey || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      e.preventDefault();
      toggleDictationRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dictate]);
  // Leaving the composer while dictating keeps the words: finish and insert them.
  useEffect(() => () => useDictation.getState().release(composerId), [composerId]);
  const pendingSend = useRef(false);
  const finishAndSend = () => {
    pendingSend.current = true;
    setSendAfterDictation(true);
    const d = useDictation.getState();
    if (d.phase === 'recording') d.stop();
  };
  const cancelDictation = () => {
    pendingSend.current = false;
    setSendAfterDictation(false);
    useDictation.getState().cancel();
  };
  // Once dictation is done, send. It waits a turn so the final draft has rendered and send() (via
  // sendRef) sees it. A polished result is kept as it is (no review strip); an error stops the
  // send so it can be read.
  const sendRef = useRef<() => void>(() => {});
  useEffect(
    () =>
      useDictation.subscribe((s) => {
        if (!pendingSend.current || s.phase === 'requesting' || s.phase === 'recording' || s.phase === 'finishing') return;
        pendingSend.current = false;
        const phase = s.phase;
        setTimeout(() => {
          setSendAfterDictation(false);
          if (phase === 'error') return;
          if (phase === 'review') useDictation.getState().dismiss();
          sendRef.current();
        }, 0);
      }),
    []
  );
  // Where a mention's list was closed (with back, or by picking from it): it stays shut until the
  // cursor leaves that mention.
  const [dismissed, setDismissed] = useState<{ start: number; token: string } | null>(null);
  // Only while typing; remote chats have nothing for "/".
  const screenFocused = useSettledFocus();
  const typed = keyboardVisible && !hidden && screenFocused && selection.start === selection.end ? mentionTrigger(text, cursor) : null;
  const closed = dismissed && typed && typed.start === dismissed.start && text.startsWith(dismissed.token, typed.start);
  if (dismissed && !closed) setDismissed(null);
  const trigger = typed && !closed && (typed.char === '@' || !(remote || side)) ? typed : null;

  // What a trigger can offer is gathered once, when it's typed; typing after it only filters.
  const triggerChar = trigger?.char;
  const triggerStart = trigger?.start;
  // Share one snapshot between the menu and inline coloring. A slash command alone
  // must never enumerate a workspace or the Library. Refresh for each new @ token.
  const chosenProjectId = useUI((s) => s.newChatProjectId);
  const atCount = text.match(/(?:^|\s)@/g)?.length ?? 0;
  // On the desktop, files are listed in the background; this changes when that finds something new.
  const [listed, setListed] = useState(0);
  const hostId = useRun(conversationId).run?.id;
  const target = conversationId ?? (chosenProjectId ? `project:${chosenProjectId}` : null);
  const { scope, leaf } = splitQuery(trigger?.query ?? '');
  const [hostListing, setHostListing] = useState<{ key: string; data: MentionOption[] }>();
  const listingKey = JSON.stringify([hostId, target, scope]);
  useEffect(() => {
    if (!hostId || !target || triggerChar !== '@') return;
    let gone = false;
    void hostFiles(hostId, target, scope.slice(0, -1)).then((entries) => {
      if (gone) return;
      const data = entries.map(({ name, isDirectory }): MentionOption => {
        const label = scope + name + (isDirectory ? '/' : '');
        return { key: `host:${label}`, kind: isDirectory ? 'folder' : 'file', label, title: name,
          match: [name.toLowerCase()], ...(isDirectory ? { enter: label } : {}) };
      });
      setHostListing({ key: listingKey, data });
    }).catch(() => { if (!gone) setHostListing(undefined); });
    return () => { gone = true; };
  }, [hostId, target, triggerChar, triggerStart, scope, listingKey]);
  const atPool = useMemo(() => {
    if (!atCount) return [];
    const all = atSections(conversationId, remote, !!hostId);
    if (hostId && hostListing?.key === listingKey) all.unshift({ title: 'Workspace', data: hostListing.data });
    return side ? all.filter((s) => !s.data.some((o) => o.kind === 'plugin' || o.kind === 'skill')) : all;
    // A new draft can switch project without changing conversationId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atCount, conversationId, chosenProjectId, remote, side, listed, hostId, hostListing, listingKey]);
  const slashOpen = triggerChar === '/';
  const workflows = useWorkflows(s => s.workflows);
  const workflowProject = useChats(s => conversationId ? s.conversations[conversationId]?.projectId : chosenProjectId);
  const workflowSections = useMemo(() => {
    if (remote || side) return [];
    const data = Object.values(workflows).filter(w => !w.projectId || w.projectId === workflowProject).map(w => ({
      key: 'flow:' + w.id, kind: 'command' as const, label: w.slug, title: '/' + w.slug,
      subtitle: [w.name, ...w.inputs.map(i => i.name)].join(' · '), match: [w.slug, w.name.toLowerCase()], icon: 'git-branch' as const,
    }));
    return data.length ? [{ title: 'Workflows', data }] : [];
  }, [workflows, workflowProject, remote, side]);
  const commands = useMemo(() => slashOpen ? [...slashSections(true), ...workflowSections] : null, [slashOpen, workflowSections]);
  const pool = triggerChar === '@' ? atPool : commands;
  // Opened from the plus menu: plugins, skills and commands, gathered as it opens.
  const browsing = popover === 'browse';
  const browsed = useMemo(() => (browsing ? [...browseSections(conversationId), ...workflowSections] : []),
    // A new chat's project decides which skills it has.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [browsing, workflowSections, conversationId, chosenProjectId]);
  const query = trigger?.query;
  // Typed up to a slash, an "@" looks inside the folder, chat or Library named so far (gathered
  // once for each), and what follows filters what's there.
  const scoped = useMemo(
    () => (triggerChar === '@' && scope ? hostId ? atPool.filter((s) => s.title === 'Workspace') : atScope(conversationId, remote, scope) : null),
    // Keyed by the trigger's position too, as the pool is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [triggerChar, triggerStart, scope, conversationId, remote, chosenProjectId, listed, hostId, atPool]
  );
  // Listed as the box is focused, so it's there by the time "@" is typed, and again for each "@"
  // and each folder gone into.
  const listing = keyboardVisible && !hidden && screenFocused;
  useEffect(() => {
    if (!listing) return;
    let gone = false;
    void loadMentions(conversationId, remote || !!hostId, scope).then((version) => !gone && setListed(version));
    return () => {
      gone = true;
    };
  }, [listing, conversationId, chosenProjectId, remote, scope, triggerStart, hostId]);
  const sections = useMemo(
    () =>
      browsing
        ? browsed
        : query === undefined
          ? []
          : scoped
            ? filterSections(scoped, leaf)
            : pool
              ? filterSections(pool, query)
              : [],
    [browsing, browsed, query, scoped, leaf, pool]
  );
  const typedOpen = !browsing && !!trigger && sections.length > 0;
  // The list shows once the box has been measured for this mention, never at a stale spot. The
  // box moves without changing size when a desktop chat switches between the new-chat layout and
  // the foot of the window, so a measurement holds only for the chat and layout it was taken in.
  const measureKey = triggerStart === undefined ? null : `${triggerStart}:${tray}:${conversationId}`;
  const [measuredFor, setMeasuredFor] = useState<string | null>(null);
  useEffect(() => {
    if (typedOpen && measureKey !== null) measureBox(() => setMeasuredFor(measureKey));
  }, [typedOpen, measureKey, measureBox]);
  const mentionOpen = browsing || (typedOpen && measuredFor === measureKey);

  // What mentions can name, for coloring them in the text. Gathered when the text first gets an
  // "@" or "/", and again after each pick (whatever was picked is then sure to be among them).
  const [picks, setPicks] = useState(0);
  const hasMarks = /(^|\s)[@/]\S/.test(text);
  // Files attached to the message can be named too (one sent from another chat's Files, say).
  const attachedNames = attachments.flatMap((a) => (a.type === 'file' && !a.uploading ? [a.name] : [])).join('\n');
  const labels = useMemo(
    () => {
      if (!hasMarks) return null;
      const base = mentionLabels(conversationId, remote, atPool, !hostId && atCount > 0);
      return attachedNames ? { ...base, at: [...base.at, ...attachedNames.split('\n')] } : base;
    },
    // `picks` only asks for a fresh gathering.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasMarks, conversationId, remote, picks, attachedNames, atPool, atCount]
  );
  // Unlisted paths (hidden files, other chats) still resolve, but only after a pause.
  // Every partial name would otherwise trigger synchronous file stats while typing.
  const [checked, setChecked] = useState<{ text: string; labels: NonNullable<typeof labels>; spans: ReturnType<typeof mentionSpans> }>();
  useEffect(() => {
    if (!labels?.path || !atCount || hidden || !screenFocused) return;
    const timer = setTimeout(() => setChecked({ text, labels, spans: mentionSpans(text, labels) }), 300);
    return () => clearTimeout(timer);
  }, [text, labels, atCount, hidden, screenFocused]);
  const spans = useMemo(() => {
    if (!labels) return null;
    if (checked?.labels === labels && checked.text === text) return checked.spans;
    return mentionSpans(text, labels, false);
  }, [labels, text, checked]);
  const hasMentions = !!spans?.some((s) => s.mention);
  // The web's textarea can't color its runs, so there a copy behind it does (MentionBackdrop).
  const coloredMentions = Platform.OS !== 'web' && hasMentions;
  const backdropMentions = Platform.OS === 'web' && hasMentions;

  /** Attaches a copy of a file on this computer (another chat's, mentioned from the Files tab). */
  const attachCopy = (uri: string, name: string, mimeType?: string) =>
    bringIn(async () => [await importFile({ uri, name, mimeType, size: new File(uri).size })], `Could not attach ${name}`, name);

  const attachLibrary = (item: LibraryItem) => bringIn(async () => [await attachmentFor(item)], undefined, item.name);

  /** Writes the picked option into the text as "@label " or "/label ", in place of what was typed for it. */
  const pickMention = (option: MentionOption) => {
    Haptics.selectionAsync();
    let start: number;
    let end: number;
    if (browsing) {
      start = end = cursor;
      setPopover(null);
    } else if (trigger) {
      start = trigger.start;
      end = cursor;
    } else return;
    if (option.key === 'x:model') {
      // It takes nothing after it, so picking it opens the models at once. The rest of the draft stays.
      const next = `${text.slice(0, start)}${text.slice(end).replace(/^ +/, '')}`;
      if (model) writeText(next, start);
      else onChangeText(next);
      openModels();
    } else if (option.kind === 'command') {
      // Commands only work at the start of a message: wherever it was picked, it goes there.
      const { text: next, cursor: at } = placeCommand(text, start, end, option.label);
      setDismissed({ start: 0, token: `/${option.label} ` });
      writeText(next, at);
    } else writeMention(start, end, `${SLASH_KINDS.includes(option.kind) ? '/' : '@'}${option.label}`);
    if (option.item && option.attach) void attachLibrary(option.item);
  };

  /** Goes into a folder, chat or the Library: "@" and its name go in the text, and the list shows what's in it. */
  const enterMention = (option: MentionOption) => {
    if (!option.enter || !trigger) return;
    Haptics.selectionAsync();
    const token = `@${option.enter}`;
    writeText(`${text.slice(0, trigger.start)}${token}${text.slice(cursor)}`, trigger.start + token.length);
  };

  /** Writes a mention ("@label") in place of `text[start, end)`, spaced from what's around it. */
  const writeMention = (start: number, end: number, mention: string) => {
    const token = `${mention} `;
    const before = text.slice(0, start);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    // Written, its list stays shut while the cursor sits just after it.
    setDismissed({ start: before.length + lead.length, token });
    writeText(`${before}${lead}${token}${text.slice(end).replace(/^ +/, '')}`, before.length + lead.length + token.length);
  };

  /** Puts `next` in the box with the cursor at `at`, and the box in focus. */
  const writeText = (next: string, at: number) => {
    onChangeText(next);
    setSelection({ start: at, end: at });
    setPicks((n) => n + 1);
    // Once the new text has reached the input, the cursor goes after what was written.
    requestAnimationFrame(() => {
      if (Platform.OS === 'web' && (input.current as unknown as HTMLTextAreaElement | null)?.value !== next) return;
      input.current?.focus();
      // On the web the ref is the page's textarea, which has no setSelection.
      if (Platform.OS === 'web') (input.current as unknown as HTMLTextAreaElement | null)?.setSelectionRange(at, at);
      else input.current?.setSelection(at, at);
    });
  };

  // A file or folder mentioned from elsewhere on screen (the workbench's Files tab), at the cursor:
  // by its path in this chat's workspace, or another chat's ("@Trip ideas/plans/"), which the
  // model may then read.
  const takeFileMention = useRef<Parameters<typeof onFileMention>[0] | null>(null);
  useEffect(() => {
    takeFileMention.current = (m) => {
      const label = remote ? null : mentionFor(conversationId, m);
      if (label) {
        writeMention(cursor, cursor, `@${label}`);
        return { ok: true };
      }
      // One the chat can't name (it works on another computer, or can't read that chat): a copy
      // goes along, attached.
      if (m.folder) {
        return {
          ok: false,
          reason: remote
            ? 'This chat works on another computer, so it can’t see this folder. Mention files one at a time to send copies.'
            : 'This chat can’t read that chat’s files, and only files can be sent along as copies. Mention the files in it instead.',
        };
      }
      const name = m.path.split('/').pop() || m.path;
      let mimeType: string | undefined;
      try {
        mimeType = new File(m.uri).type || undefined;
      } catch {
        // Typed by its name instead.
      }
      const ext = IMAGE_NAME.exec(name)?.[1].toLowerCase();
      if (!mimeType && ext) mimeType = `image/${ext === 'jpg' ? 'jpeg' : ext}`;
      const image = !!mimeType?.startsWith('image/');
      void attachCopy(m.uri, name, mimeType);
      // A file is named, so the model knows which one is meant; an image goes along without a name.
      if (!image) writeMention(cursor, cursor, `@${name}`);
      return { ok: true };
    };
  });
  useEffect(() => {
    if (!screenFocused || side) return;
    return onFileMention((m) => takeFileMention.current?.(m) ?? { ok: false, reason: 'The message box isn’t ready yet.' });
  }, [screenFocused, side]);

  const closeMention = () => {
    if (popover === 'browse') setPopover(null);
    else if (triggerStart !== undefined) setDismissed({ start: triggerStart, token: text.slice(triggerStart, cursor) });
  };

  const removeAttachment = (a: AttachmentPart) => {
    if (a.type === 'image' && a.file) deleteAttachment(a.file);
    if (a.type === 'file' && a.file) deleteAttachment(a.file);
    setAttachments((prev) => prev.filter((x) => x !== a));
  };

  // The tray's chips (desktop, new chat). Project starts the chat in a project; Files types an "@"
  // so the mention list offers files; Plugins opens the plugins, skills and commands.
  const projects = useProjects((s) => s.projects);
  const projectList = useMemo(() => Object.values(projects).sort((a, b) => a.name.localeCompare(b.name)), [projects]);
  const [projectMenu, setProjectMenu] = useState<MenuAnchor | null>(null);
  // The chat about to start goes in this project (on the main screen, without leaving it).
  const chosenProject = chosenProjectId ? projects[chosenProjectId] : undefined;
  // What's in the box goes along to the chat's new place.
  const startIn = (projectId: string | null) => {
    useDrafts.getState().move(chatBox(null, chosenProjectId), chatBox(null, projectId));
    if (projectId) useUI.getState().openNewInProject(projectId);
    else useUI.getState().open(null);
  };
  const projectItems = [
    ...projectList.map((p) => ({
      label: p.name,
      selected: p.id === chosenProjectId,
      icon: { feather: 'folder' as const },
      onPress: () => startIn(p.id),
    })),
    {
      label: 'New project',
      icon: { feather: 'folder-plus' as const },
      separated: projectList.length > 0,
      onPress: () => promptNewProject(startIn),
    },
    ...(chosenProject
      ? [{ label: 'No project', icon: { feather: 'x-circle' as const }, onPress: () => startIn(null) }]
      : []),
  ];
  const mentionFile = () => {
    const next = text && !/\s$/.test(text) ? `${text} @` : `${text}@`;
    onChangeText(next);
    setSelection({ start: next.length, end: next.length });
    input.current?.focus();
  };

  const send = () => {
    if (hint) {
      onChangeText(hint);
      input.current?.focus();
      return;
    }
    if (!canSend) return;
    // /model opens the models, and "/plan" and "/plan off" switch plan mode. None of them sends
    // anything; what else is in the box stays there.
    const modelCmd = remote || side ? null : modelCommand(text);
    if (modelCmd) {
      onChangeText(modelCmd.rest);
      setSelection({ start: modelCmd.rest.length, end: modelCmd.rest.length });
      openModels();
      return;
    }
    const planCmd = remote || side ? null : planCommand(text);
    if (planCmd && !('task' in planCmd)) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const planning = (conversationId ? chatMode(conversationId) : useSettings.getState().newChatMode) === 'plan';
      const on = 'on' in planCmd;
      if (on !== planning) {
        const mode = on ? 'plan' : DEFAULT_MODE;
        if (conversationId) setChatMode(conversationId, mode);
        else useSettings.getState().setNewChatMode(mode);
      }
      onChangeText('');
      return;
    }
    // "/goal" alone shows how the goal is doing, and "/goal clear", "pause" and "resume" manage it;
    // with no goal to manage, it needs saying what to work toward.
    const goalCmd = remote || side ? null : goalCommand(text);
    if (goalCmd && !('goal' in goalCmd)) {
      if (!(conversationId && useChats.getState().conversations[conversationId]?.goal)) {
        notify('What’s the goal?', 'Write what to work toward after /goal, like “/goal Get every test passing”.');
        return;
      }
      if ('status' in goalCmd && conversationId) {
        showGoalDetails(conversationId);
        onChangeText('');
        return;
      }
    }
    // /compact summarises the chat as it is; it needs a chat to summarise and takes no files.
    if (!remote && !side && compactCommand(text)) {
      if (attachments.length) {
        notify('Send the files on their own', '/compact only summarises the chat. Send the attachments in a message of their own.');
        return;
      }
      if (!canCompact(conversationId ?? null)) {
        notify('Nothing to compact', '/compact summarises the chat so far to free up context, and there’s nothing new here to summarise yet.');
        return;
      }
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // Cleared first, so an owner that fills the box again on send (ending an edit) keeps what it puts back.
    const sent = attachments;
    const message = text.trim();
    setAttachments([]);
    sendingUploads(sent);
    // It shows in the chat at once; the slow part of starting a reply comes after (see lib/chat runCompletion).
    onSend(message, sent);
  };
  useLayoutEffect(() => {
    sendRef.current = send;
  });

  const continueTurn = () => {
    if (!showContinue) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onContinue?.();
  };

  // The context meter: a bar beside the buttons on the right on a phone; on a desktop, a ring
  // just right of the attach button (its card then hangs from the box's left corner).
  const contextMeter = context ? (
    <Animated.View style={[styles.meterSlot, meterStyle]} pointerEvents={keyboardVisible ? 'auto' : 'none'}>
      <Pressable
        onPress={() => openPopover('context')}
        // Kept narrow on the side of the button it sits against (attach on a desktop, the next
        // button on a phone) so it doesn't reach over it.
        hitSlop={desktop ? { top: 8, bottom: 8, left: 2, right: 10 } : { top: 8, bottom: 8, left: 10, right: 2 }}
        style={({ pressed }) => [
          styles.meterButton,
          { width: meterWidth, paddingRight: meterPadRight },
          pressed && { opacity: 0.5 },
        ]}
        accessibilityLabel={`Context: ${Math.round(
          ((context.system + context.tools + context.messages) / context.budget) * 100
        )}% used`}
        {...(desktop
          ? {
              title: `${Math.round(
                ((context.system + context.tools + context.messages) / context.budget) * 100
              )}% of context used`,
            }
          : {})}
      >
        {desktop ? <ContextRing usage={context} /> : <ContextMeter usage={context} />}
      </Pressable>
    </Animated.View>
  ) : null;

  return (
    <>
      {dictate && voiceCall.menu}
      <AttachmentMenu
        visible={!hidden && popover === 'attach'}
        x={anchor.x}
        bottom={anchor.bottom}
        onPick={attach}
        onClose={() => setPopover(null)}
        slash={!remote && !side}
      />
      <MentionMenu
        input={input}
        visible={!hidden && screenFocused && mentionOpen}
        sections={sections}
        query={browsing ? '' : scoped ? leaf : (trigger?.query ?? '')}
        left={anchor.left}
        width={anchor.width}
        bottom={anchor.bottom}
        maxHeight={Math.min(MENTION_MAX_HEIGHT, anchor.top - insets.top - MENTION_TOP_ROOM)}
        modal={browsing}
        onPick={pickMention}
        onEnter={browsing ? undefined : enterMention}
        onClose={closeMention}
      />
      {context && (
        <ContextPopover
          visible={!hidden && popover === 'context'}
          usage={context}
          {...(desktop ? { left: anchor.x - TOOLBAR_PAD } : { right: anchor.right })}
          bottom={anchor.bottom}
          maxWidth={anchor.hostWidth}
          onClose={() => setPopover(null)}
        />
      )}
      {quota && (
        <QuotaPopover
          visible={!hidden && popover === 'quota'}
          quota={quota}
          left={anchor.x - TOOLBAR_PAD}
          bottom={anchor.bottom}
          maxWidth={anchor.hostWidth}
          onClose={() => setPopover(null)}
        />
      )}
      {desktop && effort?.onChange && (
        <ComposerPopover
          visible={!hidden && popover === 'effort'}
          right={anchor.right}
          bottom={anchor.bottom}
          maxWidth={anchor.hostWidth}
          clip
          lit={effortLit}
          ambient={<EffortAmbient variant="card" active={effortLit} />}
          onClose={() => setPopover(null)}
          closeLabel="Close effort"
        >
          <View style={styles.effortCard}>
            <EffortSlider
              levels={effort.levels}
              value={effort.level}
              onChange={effort.onChange}
              onTierChange={setEffortShownTier}
            />
          </View>
        </ComposerPopover>
      )}
      {tray && <ContextMenu anchor={projectMenu} items={projectItems} onClose={() => setProjectMenu(null)} />}
      {model && (
        <ModelMenu
          visible={!hidden && popover === 'model'}
          start={modelView}
          right={modelAnchor.right}
          top={modelAnchor.top}
          bottom={modelAnchor.bottom}
          maxWidth={modelAnchor.hostWidth}
          conversationId={conversationId}
          local={side}
          modelTitle={model.title}
          orchestrator={model.orchestrator}
          effort={effort?.onChange ? { levels: effort.levels, level: effort.level, defaultLevel: effort.defaultLevel, onChange: effort.onChange } : undefined}
          onMore={model.onPress}
          onClose={() => setPopover(null)}
        />
      )}
      <Animated.View
        ref={box}
        // The box grows as lines are added; the list above it moves up with it.
        onLayout={typedOpen ? () => measureBox() : undefined}
        style={[styles.box, { backgroundColor: colors.composer }, boxMargins, boxStyle, tray && styles.overTray]}
      >
        {/* What the reply waits on the user for, answered without leaving the input. */}
        {voiceCall.bar}
        <NeedsYouStrip conversationId={loading ? null : conversationId} />
        {dragging && (
          <View
            pointerEvents="none"
            style={[styles.dropHint, { backgroundColor: colors.composer, borderColor: colors.accent }]}
          >
            <Feather name="paperclip" size={16} color={colors.accentText} />
            <Text style={[styles.dropHintText, { color: colors.accentText }]}>Drop to attach</Text>
          </View>
        )}
        {(attachments.length > 0 || quotes.length > 0) && (
          <HorizontalScroll contentContainerStyle={styles.thumbs}>
            {quotes.map((q, i) => (
              <View key={`${i}-${q}`} style={[styles.quote, { backgroundColor: colors.surface }]}>
                <Feather name="corner-down-right" size={14} color={colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.quoteText, { color: colors.text }]}>
                  {q.replace(/\s+/g, ' ')}
                </Text>
                <Pressable
                  onPress={() => onRemoveQuote(i)}
                  hitSlop={8}
                  style={({ pressed }) => pressed && { opacity: 0.5 }}
                  accessibilityLabel="Remove quote"
                >
                  <Feather name="x" size={15} color={colors.textSecondary} />
                </Pressable>
              </View>
            ))}
            {images.map((img) => (
              <View key={img.file}>
                <Image source={{ uri: attachmentUri(img.file) }} style={styles.thumb} contentFit="cover" />
                <Pressable
                  onPress={() => removeAttachment(img)}
                  hitSlop={8}
                  style={[styles.remove, { backgroundColor: colors.text }]}
                >
                  <Feather name="x" size={12} color={colors.background} />
                </Pressable>
              </View>
            ))}
            {files.map((f, i) => (
              <View key={`${f.file ?? f.name}-${i}`} style={[styles.fileChip, { backgroundColor: colors.surface }]}>
                <FileIcon name={f.name} uri={f.file ? attachmentUri(f.file) : undefined} size={26} />
                <Text numberOfLines={1} style={[styles.fileChipName, { color: colors.text }]}>
                  {f.name}
                </Text>
                <Pressable
                  onPress={() => removeAttachment(f)}
                  hitSlop={8}
                  style={[styles.remove, { backgroundColor: colors.text }]}
                >
                  <Feather name="x" size={12} color={colors.background} />
                </Pressable>
              </View>
            ))}
            {uploading.map((u) => (
              <View key={u.uploading}>
                <View style={[styles.thumb, styles.loading, { backgroundColor: colors.surface }]} accessibilityLabel={`Uploading ${u.name}`}>
                  <ActivityIndicator color={colors.textSecondary} />
                </View>
                <Pressable
                  onPress={() => removeAttachment(u)}
                  hitSlop={8}
                  accessibilityLabel={`Cancel uploading ${u.name}`}
                  style={[styles.remove, { backgroundColor: colors.text }]}
                >
                  <Feather name="x" size={12} color={colors.background} />
                </Pressable>
              </View>
            ))}
          </HorizontalScroll>
        )}

      {/* Collapsed, the pill row would sit over the draft's last line: dictating into a draft
          (or with live insertion on), the box keeps a row for it below the text. */}
      <Animated.View style={[inputStyle, dictating && !keyboardVisible && !!text && { marginBottom: ROW }]}>
        <ComputerRunCard owner={conversationId} />
        <DictationBar owner={composerId} />
        <View>
        {backdropMentions && spans && (
          <MentionBackdrop input={input} spans={spans} textStyle={styles.inputText} color={colors.text} mentionColor={colors.accentText} />
        )}
        {/* Drawn here rather than by the text box, which wraps a long one (a device's name in it) and
            grows the collapsed pill to fit. */}
        {!text && (
          <Text
            numberOfLines={hint && keyboardVisible ? 4 : 1}
            style={[styles.inputText, styles.placeholder, hint && keyboardVisible ? styles.wrappedHint : null,
              { color: hint ? colors.textSecondary : colors.textTertiary }]}
            accessible={false}
            importantForAccessibility="no"
            aria-hidden
          >
            {hint ?? placeholder}
          </Text>
        )}
        <TextInput
          ref={input}
          accessibilityLabel={hint ? 'Suggested prompt: ' + hint : placeholder}
          // With mentions in it, the text goes in as styled runs so they show in color; otherwise as is.
          // The web's textarea can't show runs (it ignores children), so there the text always goes in
          // as is; left without a value, it would keep showing the "@" after a mention is picked.
          value={coloredMentions ? undefined : text}
          onChangeText={onChangeText}
          // On web selection events can arrive several characters late (or not at all
          // for paste/IME). Read the actual caret in the same update as the new text.
          onChange={Platform.OS === 'web' ? (e) => {
            const area = e.target as unknown as HTMLTextAreaElement;
            setSelection({ start: area.selectionStart, end: area.selectionEnd });
          } : undefined}
          onSelectionChange={(e) => {
            const { start, end } = e.nativeEvent.selection;
            setSelection((old) => old.start === start && old.end === end ? old : { start, end });
          }}
          onFocus={() => {
            focusedRef.current = true;
          }}
          onBlur={() => {
            focusedRef.current = false;
          }}
          multiline
          // On web (the desktop app) this is a <textarea>, which defaults to two rows: start at one
          // and let useWebAutoGrow size it to its text, as the native input does by itself.
          rows={Platform.OS === 'web' ? 1 : undefined}
          // With a hardware keyboard (the desktop app), Enter sends and Shift+Enter starts a new
          // line, as in other chat apps. On a phone the return key keeps adding lines.
          onKeyPress={Platform.OS === 'web' ? (e) => {
            const key = e.nativeEvent as unknown as KeyboardEvent;
            // Shift+Tab cycles the chat's permission mode, as in other coding agents; on the
            // Opening screen it sets the mode the first chat will start in.
            if (key.key === 'Tab' && key.shiftKey) {
              e.preventDefault();
              if (conversationId) cycleChatMode(conversationId);
              else {
                const st = useSettings.getState();
                st.setNewChatMode(nextMode(st.newChatMode));
              }
              return;
            }
            if (key.key !== 'Enter' || key.shiftKey || key.ctrlKey || key.altKey || key.metaKey || key.isComposing) return;
            if (mentionOpen) return;
            e.preventDefault();
            if (key.repeat) return;
            if (dictating) finishAndSend();
            else send();
          } : undefined}
          // The browser's focus ring would box the text in; the composer itself shows it's active.
          style={[
            styles.input,
            hint && keyboardVisible ? StyleSheet.absoluteFill : null,
            { color: colors.text },
            Platform.OS === 'web' && styles.noOutline,
            // The copy behind shows the text; the textarea keeps only its caret and selection.
            backdropMentions && ({ color: 'transparent', caretColor: colors.text } as TextStyle),
          ]}
        >
          {coloredMentions && spans ? (
            <Text>
              {spans.map((s, i) =>
                s.mention ? (
                  <Text key={i} style={{ color: colors.accentText }}>
                    {s.text}
                  </Text>
                ) : (
                  s.text
                )
              )}
            </Text>
          ) : null}
        </TextInput>
        </View>
      </Animated.View>

      {/* Pinned to the bottom row: beside the text when collapsed, below it when expanded. */}
      <View style={styles.toolbar} pointerEvents="box-none">
        <View style={styles.leading}>
          <Pressable
            onPress={() => openPopover('attach')}
            hitSlop={6}
            style={({ pressed }) => [styles.circle, pressed && { opacity: 0.5 }]}
            accessibilityLabel="Attach"
          >
            <Feather name="plus" size={24} color={colors.text} />
          </Pressable>
          {desktop && contextMeter}
          {quota && (
            <Animated.View style={[styles.meterSlot, quotaStyle]} pointerEvents={keyboardVisible ? 'auto' : 'none'}>
              <Pressable
                onPress={() => {
                  quota.refresh();
                  openPopover('quota');
                }}
                // Short on the left, where the attach button's own slop reaches.
                hitSlop={{ top: 8, bottom: 8, left: 2, right: 10 }}
                style={({ pressed }) => [styles.meterButton, { width: QUOTA_METER_WIDTH }, pressed && { opacity: 0.5 }]}
                accessibilityLabel={quotaMeterLabel(quota.usage)}
                accessibilityHint="Shows usage details"
              >
                <QuotaMeter usage={quota.usage} />
              </Pressable>
            </Animated.View>
          )}
          {!side && (
            <Animated.View
              style={[styles.modeSlot, modeStyle]}
              pointerEvents={hideMode ? 'none' : 'auto'}
              accessibilityElementsHidden={hideMode}
              importantForAccessibility={hideMode ? 'no-hide-descendants' : 'auto'}
            >
              <ModeChip conversationId={conversationId} />
            </Animated.View>
          )}
        </View>

        <View style={styles.trailing}>
          {!desktop && contextMeter}
          {model && (
            // One button for the model and its effort level ("Opus 5.5 High"), as in ChatGPT.
            <Pressable
              ref={modelButton}
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                openModelMenu('effort');
              }}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.modelPill,
                // Bare text at rest; the pill appears on hover, press, or while its menu is open.
                (pressed || hovered || popover === 'model') && { backgroundColor: colors.surfaceHover },
              ]}
              accessibilityLabel={`${model.backend ? `${model.title} on ${model.backend}` : model.title}${effort ? `, ${describeEffort(effort.level)[0]} effort` : ''}, choose model`}
              {...({ title: model.backend ? `${model.title} on ${model.backend}` : model.title } as object)}
            >
              {model.brand ? (
                <BrandIcon brand={model.brand} size={15} />
              ) : (
                !!model.backend && <Feather name="server" size={14} color={colors.textSecondary} />
              )}
              <Text numberOfLines={1} style={[styles.modelText, { color: colors.text }]}>
                {model.title}
              </Text>
              {effort && (
                <Text numberOfLines={1} style={[styles.modelEffort, { color: colors.textTertiary }]}>
                  {describeEffort(effort.level)[0]}
                </Text>
              )}
            </Pressable>
          )}
          {model ? null : effort && desktop ? (
            // Names the level beside the gauge, and picks it in a card on the box.
            <Pressable
              onPress={() => openPopover('effort')}
              hitSlop={6}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.effortPill,
                (pressed || hovered) && { backgroundColor: colors.surfaceHover },
              ]}
              accessibilityLabel={`Effort: ${effort.level}`}
            >
              <EffortMeter levels={effort.levels} level={effort.level} />
              <Text style={[styles.effortText, { color: colors.textSecondary }]}>{describeEffort(effort.level)[0]}</Text>
            </Pressable>
          ) : effort ? (
            <Pressable
              onPress={effort.onPress}
              hitSlop={6}
              style={({ pressed }) => [styles.circle, pressed && { opacity: 0.5 }]}
              accessibilityLabel={`Effort: ${effort.level}`}
            >
              <EffortMeter levels={effort.levels} level={effort.level} />
            </Pressable>
          ) : null}
          {liveConfig && (
            <Pressable
              onPress={toggleLive}
              hitSlop={liveMargin < 0 ? { top: 6, bottom: 6, left: 0, right: 6 } : 6}
              style={({ pressed }) => [
                styles.circle,
                { marginLeft: liveMargin },
                liveOn && { backgroundColor: colors.accent },
                pressed && { opacity: 0.5 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={liveOn ? 'Stop computer use' : 'Start computer use'}
              accessibilityHint="A small orb appears. Say what you want Clanker to do on your computer."
              {...({ title: 'Computer use: talk while Clanker works' } as object)}
            >
              <Feather name={liveOn ? 'square' : 'mouse-pointer'} size={liveOn ? 14 : 18} color={liveOn ? colors.accentFg : colors.text} />
            </Pressable>
          )}
          {dictate && (
            <Pressable
              onPress={toggleDictation}
              onLongPress={e => voiceCall.open({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
              {...(Platform.OS === 'web' ? { onContextMenu: (e: MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                voiceCall.open({ x: e.clientX, y: e.clientY });
              } } as object : {})}
              // Drawn close to its neighbour, it mustn't take taps meant for that.
              hitSlop={micMargin < 0 ? { top: 6, bottom: 6, left: 0, right: 6 } : 6}
              style={({ pressed }) => [
                styles.circle,
                { marginLeft: micMargin },
                listening && { backgroundColor: colors.accent },
                pressed && { opacity: 0.5 },
              ]}
              accessibilityRole="button"
              accessibilityLabel={voiceCall.active ? 'Toggle microphone' : listening ? 'Stop dictation' : 'Dictate'}
              accessibilityHint="Tap to dictate. Hold or right-click for voice chat."
              {...({ title: 'Dictate (Ctrl+Shift+M or Cmd+Shift+M) · Hold or right-click for voice chat' } as object)}
            >
              {finishingDictation ? (
                <ActivityIndicator size="small" color={colors.text} />
              ) : (
                <Feather name={voiceCall.active ? 'phone' : listening ? 'square' : 'mic'} size={listening ? 14 : 18} color={listening ? colors.accentFg : colors.text} />
              )}
            </Pressable>
          )}
          {streaming && (
            <Pressable
              onPress={onStop}
              hitSlop={actionMargin < 0 ? { top: 6, bottom: 6, left: 0, right: 6 } : 6}
              style={({ pressed }) => [
                styles.circle,
                { marginLeft: actionMargin },
                !bothButtons && { backgroundColor: colors.accent },
                bothButtons && pressed && { opacity: 0.5 },
              ]}
              accessibilityLabel="Stop"
            >
              <View style={[styles.stop, { backgroundColor: bothButtons ? colors.text : colors.accentFg }]} />
            </Pressable>
          )}
          {showContinue ? (
            <Pressable
              onPress={continueTurn}
              hitSlop={6}
              style={({ pressed }) => [styles.circle, { backgroundColor: colors.accent, marginLeft: actionMargin }, pressed && { opacity: 0.75 }]}
              accessibilityLabel="Continue"
            >
              <Feather name="play" size={17} color={colors.accentFg} style={styles.continueIcon} />
            </Pressable>
          ) : (
            (!streaming || bothButtons) && (
              <Pressable
                onPress={send}
                disabled={!sendEnabled}
                hitSlop={6}
                style={({ pressed }) => [styles.circle, { backgroundColor: colors.accent, marginLeft: sendMargin }, pressed && { opacity: 0.75 }, !sendEnabled && { opacity: 0.45 }]}
                accessibilityLabel={hint ? 'Insert suggested prompt' : 'Send'}
              >
                <Feather name="arrow-up" size={20} color={colors.accentFg} />
              </Pressable>
            )
          )}
        </View>
      </View>
      {dictating && (
        <DictationPill height={ROW} button={BUTTON} pad={TOOLBAR_PAD} sending={sendAfterDictation} onSend={finishAndSend} onCancel={cancelDictation} />
      )}
    </Animated.View>
    {tray && (
      // A tab tucked under the box, as in ChatGPT's desktop app.
      <View style={[styles.tray, { backgroundColor: colors.chrome, borderColor: colors.chromeBorder }]}>
        {!conversationId && !remote && (
          <TrayChip
            icon="folder"
            label={chosenProject?.name ?? 'Choose project'}
            onPress={(e) => setProjectMenu({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY + 12 })}
          />
        )}
        <TrayChip icon="file" label="Files" onPress={mentionFile} />
        {!remote && <TrayChip icon="plug" label="Plugins" onPress={() => openPopover('browse')} />}
      </View>
    )}
    </>
  );
}

/** A chip in the tray under a desktop composer. */
function TrayChip({ icon, label, onPress }: { icon: LineIconName; label: string; onPress: (e: GestureResponderEvent) => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.chip,
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <LineIcon name={icon} size={15} color={colors.textSecondary} />
      <Text style={[styles.chipText, { color: colors.textSecondary }]}>{label}</Text>
    </Pressable>
  );
}

// A web <textarea> keeps the height it was given, so size it to its text: reset to auto, then
// take the content height (border-box, so padding included; min/max height still clamp it).
// Rewrapping when the box widens or narrows (expanding, resizing the window) changes it too.
function fitToText(node: HTMLTextAreaElement | null) {
  if (!node?.style) return;
  node.style.height = 'auto';
  node.style.height = `${node.scrollHeight}px`;
}

function useWebAutoGrow(input: RefObject<TextInputInstance | null>, text: string) {
  useLayoutEffect(() => {
    if (Platform.OS === 'web') fitToText(input.current as unknown as HTMLTextAreaElement | null);
  }, [input, text]);

  useEffect(() => {
    const node = input.current as unknown as HTMLTextAreaElement | null;
    if (Platform.OS !== 'web' || !node || typeof ResizeObserver === 'undefined') return;
    let width = node.clientWidth;
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return;
      width = node.clientWidth;
      fitToText(node);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [input]);
}

const styles = StyleSheet.create({
  box: { borderRadius: ROW / 2, overflow: 'hidden' },
  dropHint: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: ROW / 2,
  },
  dropHintText: { fontSize: 15, fontWeight: '500' },
  thumbs: { gap: 8, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 2 },
  thumb: { width: 64, height: 64, borderRadius: 14 },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    height: 40,
    maxWidth: 180,
    borderRadius: 20,
    paddingLeft: 7,
    paddingRight: 14,
  },
  fileChipName: { fontSize: 14, flexShrink: 1 },
  quote: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 6,
    height: 32,
    maxWidth: 220,
    borderRadius: 16,
    paddingLeft: 10,
    paddingRight: 9,
  },
  quoteText: { fontSize: 14, flexShrink: 1 },
  loading: { alignItems: 'center', justifyContent: 'center' },
  remove: {
    position: 'absolute',
    top: -4,
    right: -4,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    ...INPUT_TEXT,
    minHeight: ROW,
    maxHeight: 160,
    paddingHorizontal: 0,
    textAlignVertical: 'top',
  },
  // What lays the text out, shared with the copy that colors mentions on the web.
  inputText: INPUT_TEXT,
  wrappedHint: { position: 'relative' },
  placeholder: { position: 'absolute', left: 0, right: 0, top: 0, pointerEvents: 'none' },
  toolbar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: ROW,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: TOOLBAR_PAD,
  },
  leading: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
  trailing: { flexDirection: 'row', alignItems: 'center', gap: TOOLBAR_GAP },
  // Sized like the model button across the toolbar.
  modeChip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: BUTTON, borderRadius: BUTTON / 2, paddingHorizontal: 10, marginLeft: 4, flexShrink: 1 },
  modeText: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  meterSlot: { height: BUTTON, overflow: 'hidden' },
  // A row, so the chip keeps its own width and is clipped rather than wrapped while the slot grows.
  modeSlot: { flexDirection: 'row', alignItems: 'center', overflow: 'hidden', flexShrink: 1 },
  // Width and side padding are set inline from the neighbours; the glyph sits between the paddings.
  meterButton: { height: BUTTON, alignItems: 'center', justifyContent: 'center' },
  circle: { width: BUTTON, height: BUTTON, borderRadius: BUTTON / 2, alignItems: 'center', justifyContent: 'center' },
  continueIcon: { marginLeft: 2 },
  // Chromium ignores the width of its "auto" focus ring, so the style has to go (see also init.web).
  noOutline: { outlineWidth: 0, outlineStyle: 'none' as 'solid' },
  modelPill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: BUTTON, maxWidth: 240, borderRadius: BUTTON / 2, paddingHorizontal: MODEL_PAD },
  modelText: { fontSize: 14, fontWeight: '500', flexShrink: 1 },
  // Never shrinks: a long model name gives way (ellipsis) before the level does.
  modelEffort: { fontSize: 14, fontWeight: '500', flexShrink: 0 },
  effortPill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: BUTTON, borderRadius: BUTTON / 2, paddingLeft: 6, paddingRight: EFFORT_PILL_PAD },
  effortText: { fontSize: 14, fontWeight: '500' },
  effortCard: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 12 },
  // Drawn over the tray, whose top runs up behind the box's rounded bottom corners.
  overTray: { zIndex: 1 },
  // Starts half a row up, behind the box: with its top at the box's bottom edge, the background
  // showed through in the corners where the box rounds off above the tray's square ones.
  tray: {
    flexDirection: 'row',
    gap: 4,
    marginHorizontal: EXPANDED.margin + 16,
    marginTop: -ROW / 2,
    paddingHorizontal: 8,
    paddingTop: 6 + ROW / 2,
    paddingBottom: 6,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderTopWidth: 0,
  },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, borderRadius: 16, paddingHorizontal: 12 },
  chipText: { fontSize: 14, fontWeight: '500' },
  stop: { width: 12, height: 12, borderRadius: 2 },
});
