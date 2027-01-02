import { useWorkbench } from '@/store/workbench';
import { router, useFocusEffect } from 'expo-router';
import * as Haptics from '@/lib/haptics';
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Alert, AppState, Platform, StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue } from 'react-native-reanimated';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';
import { AgentBar, AgentRunFooter } from '@/components/AgentCards';
import { ChatHeader } from '@/components/ChatHeader';
import { chatScreenActions } from '@/components/ChatMenu';
import { ChatSkeleton } from '@/components/ChatSkeleton';
import { ContextMenu, type MenuAnchor } from '@/components/ContextMenu';
import { usePromptOpen } from '@/components/Dialogs';
import { FindBar } from '@/components/FindBar';
import { COMPOSER_FADE, ComposerDock, dockGrowth, useDockGap } from '@/components/ComposerDock';
import { EdgeFade, edgeFadeMask } from '@/components/EdgeFade';
import { EffortAmbient } from '@/components/EffortAmbient';
import { DesktopHome } from '@/components/desktop/DesktopHome';
import { EmptyState } from '@/components/EmptyState';
import { liquidGlass } from '@/components/Glass';
import { ItemSync } from '@/components/ItemSync';
import { MessageList } from '@/components/MessageList';
import { ModelPicker, useChatOrchestrator } from '@/components/ModelPicker';
import { attachmentsForEdit, continueReply, editMessage, regenerate, stopStreaming, submitMessage } from '@/lib/chat';
import { deleteAttachment } from '@/lib/attachments';
import { brandOfBackendKind, brandOfModel, friendlyModelName } from '@/lib/modelNames';
import type { AttachmentPart } from '@/lib/providers';
import { splitQuotes, withQuotes } from '@/lib/quotes';
import { useTheme } from '@/lib/theme';
import { pageGlowEdgeColor, type EffortTier } from '@/lib/effortTheme';
import { useContextUsage } from '@/lib/usage';
import { useChatReady } from '@/lib/useChatReady';
import { isWorking, messageCount, messageText, useChats, type Conversation } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { chatBox, useBox, useDrafts, type Box } from '@/store/drafts';
import { useSettings, findOrchestrator, type ModelRef, type OrchestratorPair } from '@/store/settings';
import { mainView, useUI } from '@/store/ui';
import { CHAT_COLUMN_MAX, useWideLayout } from '@/lib/layout';
import { SwarmPanelDock, useSwarmBoard } from './SwarmPanel';
import { useBottomInset, useSettledFocus } from './tabFrameContext';
import { useBackends } from '@/store/backends';
import { refreshRemoteBackend, resumeRemoteChat } from '@/lib/remote/chat';
import { onAsk } from '@/lib/ask';
import { branchChat, LOOK_AGAIN_MS, lookAtChat } from '@/lib/devices/hosted';
import { runOf, useRun } from '@/lib/devices/runs';
import { useOutgoing } from '@/lib/devices/sending';

// How far the header fade reaches past its controls into the conversation.
const HEADER_FADE = 16;
// Under glass controls, how far it runs past the status bar instead.
const GLASS_FADE = 24;

/** Says why sending failed, with the way to Settings when it's for want of a model. */
export function reportSendError(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  if (useSettings.getState().active) return Alert.alert('Could not send', message);
  Alert.alert('No model selected', message, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Open Settings', onPress: () => router.push('/settings/providers') },
  ]);
}

/**
 * What reopening a chat puts back on the page as its pick: the Orchestrator it was started on, even
 * when that pair or one of its models has gone missing - that pair, not whatever another chat left
 * picked, is what the chat's turns run on - or its one model when it runs on one, which takes the
 * page off any pair it isn't on. Returned as the settings to apply: the model first (`setActive`
 * drops the pair), then the pair (`setActiveOrchestrator` moves the model to its planner). Nothing
 * when the page already says this. A model that isn't set up here is left for the user to pick.
 */
export function restorePick(
  chat: { endpointId: string; model: string; orchestratorId?: string } | null,
  page: { active: ModelRef | null; activeOrchestratorId?: string },
  setup: { endpoints: { id: string; models: string[] }[]; orchestrators: OrchestratorPair[] }
): { active?: ModelRef; activeOrchestratorId?: string } {
  if (!chat) return {};
  const stored = { endpointId: chat.endpointId, model: chat.model };
  const here = setup.endpoints.some((e) => e.id === stored.endpointId && e.models.includes(stored.model));
  if (chat.orchestratorId) {
    const next: { active?: ModelRef; activeOrchestratorId?: string } = {};
    // A pair that was deleted leaves the chat on its own model, which is still the planner's. A pair
    // that's here needs only its id: picking it puts its planner in as the model.
    if (!findOrchestrator(setup.orchestrators, chat.orchestratorId) && here && (page.active?.endpointId !== stored.endpointId || page.active.model !== stored.model)) next.active = stored;
    if (page.activeOrchestratorId !== chat.orchestratorId) next.activeOrchestratorId = chat.orchestratorId;
    return next;
  }
  if (!here) return {};
  if (page.active?.endpointId === stored.endpointId && page.active.model === stored.model && !page.activeOrchestratorId) return {};
  return { active: stored };
}

type UI = ReturnType<typeof useUI.getState>;
/**
 * How long a new chat waits before taking the cursor. A phone doesn't raise the keyboard while the menu
 * it was started from is still closing, and the closing drawer would put it away again.
 */
const NEW_CHAT_FOCUS_MS = Platform.OS === 'web' ? 0 : 250;
const NO_CHAT = { currentId: null, newChatMemoryOff: false, newChatProjectId: null };
/** What a project's chat screen shows, and the main one (see `layered` below). */
const ownView = (s: UI) => s;
const mainChatView = (s: UI) => (Platform.OS === 'web' && s.layers.length ? NO_CHAT : mainView(s));

/**
 * The chat on screen (store/ui currentId), or the new-chat state. The main one sits in the drawer
 * and opens it from the header; a project's chat is pushed over the project page and goes back
 * to it instead. `startsNew`: it was opened to start a chat, so the cursor goes in its box.
 */
export function ChatScreen({ onMenu, onBack, sidebarOpen, startsNew }: { onMenu?: () => void; onBack?: () => void; sidebarOpen?: boolean; startsNew?: boolean }) {
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const bottomSpace = useBottomInset();

  // The main screen stays mounted under a project's. On a phone it keeps its own chat meanwhile, so
  // going back shows it at once instead of building it again as the screen slides away. On the web
  // it lets go of it: a hidden page's previews keep running, and its text would still be selectable.
  const layered = useUI((s) => !onBack && s.layers.length > 0);
  const viewOf = onBack ? ownView : mainChatView;
  const currentId = useUI((s) => viewOf(s).currentId);
  const open = useUI((s) => s.open);
  const wide = useWideLayout();
  const covered = useWorkbench((s) => !wide && s.open);
  // The swarm board takes a strip on the right when the window has room beside the chat column.
  const swarmDock = useSwarmBoard(currentId);
  const focused = useSettledFocus();
  // Committed effort tier reported by the dock; the quiet page glow shows at max only.
  const [pageTier, setPageTier] = useState<EffortTier>(0);
  useFocusEffect(useCallback(() => {
    if (!currentId || layered || sidebarOpen || covered || useUI.getState().currentId !== currentId) return;
    useUI.setState({ visibleChatId: currentId });
    if (AppState.currentState === 'active') useChats.getState().markRead(currentId);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && useUI.getState().currentId === currentId) {
        useChats.getState().markRead(currentId);
      }
    });
    return () => {
      listener.remove();
      useUI.setState({ visibleChatId: null });
    };
  }, [currentId, layered, sidebarOpen, covered]));
  // Covered by another screen: nothing here is worth keeping up with until it's seen again.
  const paused = Platform.OS !== 'web' && (!focused || layered);
  // A chat just opened shows its header, composer and a placeholder first; its messages, which may
  // have to be read from disk, come once that's on screen. Nothing before then may use them.
  const opened = useChatReady(currentId);
  // Only what this screen shows itself. The streaming bubble reads its own updates.
  const conversation = useChats(
    useShallow((s) => {
      const c = currentId ? s.conversations[currentId] : undefined;
      if (!c) return undefined;
      const last = opened ? c.messages[c.messages.length - 1] : undefined;
      return {
        title: c.title,
        memory: c.memory,
        backendId: c.backendId ?? 'local',
        model: c.model,
        pendingRemote: !!c.remote?.submissionId,
        projectId: c.projectId,
        syncOff: c.sync?.off,
        agentRun: c.agent?.role === 'run',
        agentThread: c.agent?.thread,
        agentMain: c.agent?.role === 'thread',
        empty: messageCount(c) === 0,
        // On another computer, and not seen here yet: its messages are on their way.
        arriving: c.snapshot === 0,
        // The reply being written is always the last message: steering closes it and continues in a
        // new one after the user's (see lib/chat), and that's what the store's `isWorking` and the
        // bubble's live read assume too. Searching every message for one ran the whole chat again
        // on every streamed token, for a state that doesn't happen.
        streaming: opened ? last?.status === 'streaming' : isWorking(c),
        interrupted: !!last && last.role === 'assistant' && (last.status === 'error' || !!last.interrupted),
      };
    })
  );
  // Where it runs: here, or on a paired device, with the models there (see lib/devices/runs).
  const { run, online, active } = useRun(currentId);
  // Until that device can be reached again, the chat is only there to read.
  const blocked = !!run && !online;
  const selectedBackend = useBackends((s) => s.selected);
  const backendId = run ? 'local' : (conversation?.backendId ?? selectedBackend);
  const remote = backendId !== 'local';
  const remoteName = useBackends((s) => s.remotes.find((b) => b.id === backendId)?.name ?? (backendId === 'local' ? 'Clanker' : 'Remote backend'));
  const backendName = run?.name ?? remoteName;
  const elsewhere = remote || !!run;
  const remoteModel = useBackends((s) => s.remotes.find((b) => b.id === backendId)?.model);
  const hasEndpoint = useSettings((s) => s.endpoints.some((e) => e.models.length > 0));
  const friendly = useSettings((s) => s.friendlyModelNames);
  const effects = useSettings((s) => s.specialEffects);
  const showUsage = useSettings((s) => s.contextUsage);
  const usage = useContextUsage(currentId, showUsage, focused && !layered && opened);
  const memorySetting = useSettings((s) => s.memory);
  const backendKind = useBackends((s) => s.remotes.find((b) => b.id === backendId)?.kind);
  const newChatMemoryOff = useUI((s) => viewOf(s).newChatMemoryOff);
  const memoryOff = !remote && memorySetting && (conversation ? conversation.memory === false : newChatMemoryOff);
  const newChatProjectId = useUI((s) => viewOf(s).newChatProjectId);
  const projectId = conversation ? conversation.projectId : newChatProjectId;
  const projectName = useProjects((s) => (projectId ? s.projects[projectId]?.name : undefined));

  // What the box holds is kept per chat (store/drafts), so leaving and coming back doesn't empty it.
  // It includes text picked from the chat with "Ask Clanker", sent as quotes ahead of the next
  // message, and a message being edited, which sits over the draft until it's sent or cancelled.
  const boxKey = chatBox(currentId, newChatProjectId);
  const { text: draft, quotes, attachments, edit, setText: setDraft, setQuotes, setAttachments } = useBox(boxKey);
  const addQuote = useCallback((text: string) => setQuotes((prev) => (prev.includes(text) ? prev : [...prev, text])), [setQuotes]);
  // Only the screen in front takes them, with a project chat open over the main one.
  useFocusEffect(useCallback(() => onAsk(addQuote), [addQuote]));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null);
  // Bumped to put the cursor in the box, with the keyboard up, for a new chat.
  const [composerFocus, setComposerFocus] = useState(0);
  const focusNew = useUI((s) => !onBack && s.focusNewChat);
  // One started from the sidebar waits for the pages over this screen, or the drawer, to go first.
  useEffect(() => {
    if (!focusNew || !focused || layered || sidebarOpen) return;
    const timer = setTimeout(() => {
      useUI.setState({ focusNewChat: false });
      setComposerFocus((n) => n + 1);
    }, NEW_CHAT_FOCUS_MS);
    return () => clearTimeout(timer);
  }, [focusNew, focused, layered, sidebarOpen]);
  // Only as it opens: the screen stays for the chat once that's under way.
  useEffect(() => {
    if (!startsNew) return;
    const timer = setTimeout(() => setComposerFocus((n) => n + 1), NEW_CHAT_FOCUS_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Bumped as a message is sent, which takes the chat to its end.
  const [sendKey, setSendKey] = useState(0);
  // Find in chat: the bar takes the header's place, for the chat it was opened in (another chat,
  // or a new one, closes it); `find` is what it marks in the messages and the one it shows.
  const [findIn, setFindIn] = useState<string | null>(null);
  const finding = !!currentId && findIn === currentId;
  const promptOpen = usePromptOpen();
  const [find, setFind] = useState<{ needle: string; focusId: string | null } | null>(null);
  const closeFind = useCallback(() => {
    setFindIn(null);
    setFind(null);
  }, []);
  // The conversation runs under the floating header and composer; these are their measured
  // heights (fade included) so content can rest clear of them. The composer's is measured
  // collapsed, and its growth while expanding is added on the UI thread: measuring it every
  // frame re-rendered the whole screen per frame and tanked the animation.
  const [headerHeight, setHeaderHeight] = useState(insets.top + 60 + HEADER_FADE);
  const [composerBase, setComposerBase] = useState(0);
  // The chat column's height, for placing a desktop new chat's composer partway down it.
  const [columnHeight, setColumnHeight] = useState(0);
  // The chat pane's width on a desktop, so the composer's fade can reach past the reading column.
  const [paneWidth, setPaneWidth] = useState(0);
  const listBox = useRef<ComponentRef<typeof View>>(null);
  const composerProgress = useSharedValue(0);
  const composerSlide = useSharedValue(0);
  const topInset = headerHeight - HEADER_FADE;
  const { closing } = useDockGap();
  // Let the conversation use the space the composer gives up as it slides away.
  const bottomInset = useDerivedValue(() => {
    const dockInset = Math.max(composerBase + dockGrowth(composerProgress.value, closing) - COMPOSER_FADE, 0);
    return Math.max(dockInset * (1 - composerSlide.value), finding ? bottomSpace : 0);
  });
  const emptyInsetStyle = useAnimatedStyle(() => ({ paddingBottom: bottomInset.value }));

  const streaming = !!conversation?.streaming || !!conversation?.pendingRemote;
  // A message on its way to the device the chat runs on, shown as sent; its reply is about to start.
  const sending = !!useOutgoing(currentId);
  const busy = streaming || sending;
  useEffect(() => {
    if (!remote) return;
    void refreshRemoteBackend(backendId).catch(() => {});
  }, [backendId, remote]);
  useEffect(() => {
    if (!currentId || !remote || layered) return;
    void resumeRemoteChat(currentId);
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') void resumeRemoteChat(currentId); });
    return () => listener.remove();
  }, [currentId, remote, layered]);

  // One that runs elsewhere is kept as it is there for as long as it's on screen.
  const runId = run?.id;
  useEffect(() => {
    if (!currentId || !runId || !online || layered) return;
    lookAtChat(currentId);
    const timer = setInterval(() => AppState.currentState !== 'background' && lookAtChat(currentId), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [currentId, runId, online, layered]);

  // Reopening a chat switches back to what it was using, as ChatGPT does (see restorePick), and so
  // does coming back to it from a project, whose chats may have picked something else.
  useEffect(() => {
    if (layered) return;
    const conversation = currentId ? useChats.getState().conversations[currentId] : undefined;
    if (!conversation || runOf(conversation) || (conversation.backendId && conversation.backendId !== 'local')) return;
    const settings = useSettings.getState();
    const next = restorePick(conversation, settings, settings);
    if (next.active) settings.setActive(next.active);
    if (next.activeOrchestratorId !== undefined) settings.setActiveOrchestrator(next.activeOrchestratorId);
  }, [currentId, layered]);

  const endEdit = useCallback(
    (sent: boolean) => {
      // The edit's attachments are copies of the message's (see attachmentsForEdit); unsent, they go.
      if (!sent) for (const a of useDrafts.getState().boxes[boxKey]?.edit?.attachments ?? []) if (a.file) deleteAttachment(a.file);
      useDrafts.getState().update(boxKey, ({ edit: _, ...box }) => box);
    },
    [boxKey]
  );

  const send = useCallback(
    (text: string, sent: AttachmentPart[]) => {
      if (edit && currentId) {
        try {
          editMessage(currentId, edit.messageId, withQuotes(quotes, text), sent);
          endEdit(true);
          setSendKey((n) => n + 1);
        } catch (e) {
          Alert.alert('Could not edit the message', e instanceof Error ? e.message : String(e));
          // The box was emptied on send; the edit goes back in it.
          setAttachments(sent);
        }
        return;
      }
      try {
        // While a reply runs, this queues the message or steers the reply with it.
        const id = submitMessage(currentId, withQuotes(quotes, text), sent);
        useDrafts.getState().update(boxKey, (box) => ({ ...box, text: '', quotes: [] }));
        setSendKey((n) => n + 1);
        if (id !== currentId) open(id);
      } catch (e) {
        // The box was emptied on send.
        setAttachments((prev) => [...sent, ...prev]);
        reportSendError(e);
      }
    },
    [boxKey, currentId, edit, endEdit, open, quotes, setAttachments]
  );

  // A new chat started from another screen (the Library's "Chat about this"), on the main screen
  // only: its files go in the box, or are sent with a question asked there.
  useEffect(() => {
    if (onBack) return;
    return useUI.subscribe((s, prev) => {
      const seed = s.seed;
      if (!seed || seed === prev.seed) return;
      useUI.setState({ seed: null });
      // The plain new chat's box, which the seed opened.
      const fill = (fn: (box: Box) => Box) => useDrafts.getState().update(chatBox(null), fn);
      setTimeout(() => {
        if (seed.send) {
          try {
            useUI.getState().open(submitMessage(null, seed.text ?? '', seed.attachments));
          } catch (e) {
            fill((box) => ({ ...box, attachments: [...box.attachments, ...seed.attachments] }));
            reportSendError(e);
          }
          return;
        }
        fill((box) => ({ ...box, text: seed.text || box.text, attachments: [...box.attachments, ...seed.attachments] }));
        setComposerFocus((n) => n + 1);
      }, 0);
    });
  }, [onBack]);

  const onEdit = useCallback(
    (messageId: string) => {
      if (!currentId || streaming) return;
      const message = useChats.getState().conversations[currentId]?.messages.find((m) => m.id === messageId);
      if (!message) return;
      // Switching to another message's edit leaves the draft under it as it was.
      endEdit(false);
      const parts = splitQuotes(messageText(message));
      const edit = { messageId, text: parts.text, quotes: parts.quotes, attachments: attachmentsForEdit(currentId, messageId) };
      useDrafts.getState().update(chatBox(currentId), (box) => ({ ...box, edit }));
    },
    [currentId, endEdit, streaming]
  );

  const onBranch = useCallback(
    async (messageId: string) => {
      if (!currentId || streaming) return;
      const messages = useChats.getState().conversations[currentId]?.messages ?? [];
      const next = messages[messages.findIndex((m) => m.id === messageId) + 1];
      let branch: string;
      try {
        branch = await branchChat(currentId, messageId);
        open(branch);
      } catch (e) {
        Alert.alert('Could not branch the chat', e instanceof Error ? e.message : String(e));
        return;
      }
      // The prompt that followed the reply waits in the box of the new chat, to be changed and sent.
      if (next?.role !== 'user') return;
      const parts = splitQuotes(messageText(next));
      const files = attachmentsForEdit(currentId, next.id);
      useDrafts.getState().update(chatBox(branch), () => ({ text: parts.text, quotes: parts.quotes, attachments: files }));
    },
    [currentId, open, streaming]
  );

  const onRegenerate = useCallback(
    (messageId: string) => {
      if (currentId && !streaming) regenerate(currentId, messageId);
    },
    [currentId, streaming]
  );

  const canContinue = !remote && !blocked && !busy && !!conversation?.interrupted && !!currentId;
  const onContinue = useCallback(() => {
    if (!currentId || streaming) return;
    try {
      continueReply(currentId);
    } catch (e) {
      reportSendError(e);
    }
  }, [currentId, streaming]);

  const newChat = useCallback(() => {
    const projectId = currentId ? useChats.getState().conversations[currentId]?.projectId : undefined;
    if (projectId) useUI.getState().openNewInProject(projectId);
    else open(null);
  }, [currentId, open]);

  // Pulling the finished chat up past its end starts a new one, ready to type in, as in ChatGPT.
  const pullNewChat = useCallback(() => {
    newChat();
    setComposerFocus((n) => n + 1);
  }, [newChat]);

  // The chat's menu, built when it opens so it shows the chat as it is then (pinned, archived).
  const menuChat = menuAnchor && currentId ? useChats.getState().conversations[currentId] : undefined;
  const chatMenu = (chat: Conversation) =>
    chatScreenActions(chat, {
      onNewChat: () => {
        newChat();
        setTimeout(() => setComposerFocus((n) => n + 1), NEW_CHAT_FOCUS_MS);
      },
      onFind: () => setFindIn(currentId),
      // An archived or deleted chat leaves the screen: back to the project, or to a new chat.
      onLeave: onBack ?? (() => open(null)),
    });
  const menuItems = menuChat ? chatMenu(menuChat) : [];

  // The header title: raw ids, or with friendly names the brand mark plus a tidied model name.
  // A remote chat carries its backend's mark (Hermes / DeepSeek Harness); local ones carry none.
  // A chat running on an Orchestrator is named for the pair, which is what its turns run on.
  const orchestrator = useChatOrchestrator(currentId ?? null);
  const pair = orchestrator.kind === 'ready' || orchestrator.kind === 'incomplete' ? orchestrator.pair : null;
  const rawTitle = remote ? (conversation?.model ?? remoteModel ?? backendName) : pair ? pair.name : (active?.model ?? run?.name ?? 'Clanker');
  const title = friendly && rawTitle !== 'Clanker' && rawTitle !== backendName && !pair ? friendlyModelName(rawTitle) || rawTitle : rawTitle;
  const titleBrand = friendly && !pair ? (remote ? (backendKind ? brandOfBackendKind(backendKind) : undefined) : active ? brandOfModel(active.model) : undefined) : undefined;

  // A new chat in a desktop window: heading, composer and suggestions gathered partway down the
  // column (DesktopHome), rather than the phone's composer at the bottom.
  const hasMessages = !!(currentId && conversation && (!conversation.empty || sending));
  const arriving = !!conversation?.arriving && !hasMessages;
  const ready = remote ? !!remoteModel : !!run || hasEndpoint;
  const hero = wide && !hasMessages && !arriving && !blocked && ready && columnHeight > 0;
  const heroTop = Math.max(topInset + 140, Math.round(columnHeight * 0.4));
  const pageGlow = focused && pageTier === 3 && effects;
  const fadeBleed = wide ? Math.max(0, Math.ceil((paneWidth - CHAT_COLUMN_MAX) / 2)) : 0;
  // Over the glow on a desktop, the list fades itself out under the header and composer (a CSS
  // mask) instead of the fades painting over it, so the glow's own gradients stay visible there.
  const maskList = Platform.OS === 'web' && wide && pageGlow && hasMessages;
  const dockFull = composerBase ? composerBase + dockGrowth(1, closing) : 0;
  useEffect(() => {
    const el = listBox.current as unknown as HTMLElement | null;
    if (Platform.OS !== 'web' || !el?.style) return;
    const mask = maskList ? edgeFadeMask(headerHeight, dockFull) : '';
    el.style.setProperty('mask-image', mask);
    el.style.setProperty('-webkit-mask-image', mask);
  }, [maskList, headerHeight, dockFull, currentId, opened]);

  const headerFade = liquidGlass ? [styles.glassFade, { height: insets.top + GLASS_FADE }] : StyleSheet.absoluteFill;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* A quiet starfield glow behind the conversation while max effort is active. */}
      <EffortAmbient variant="page" active={pageGlow} />
      {/* With KeyboardProvider mounted the Android window no longer resizes for the keyboard,
          so both platforms pad from the keyboard height. */}
      <KeyboardAvoidingView style={styles.container} behavior="padding">
        {/* An unpadded box, so the composer's absolute position isn't thrown off by the
            avoiding view's keyboard padding. */}
        {/* On a desktop the list spans the window, so its scrollbar sits at the far right, and
            centres its messages itself; the rest keeps to the reading column. */}
        <View
          style={[styles.container, swarmDock.docked && { paddingRight: swarmDock.width }]}
          onLayout={
            wide
              ? (e) => {
                  setColumnHeight(e.nativeEvent.layout.height);
                  setPaneWidth(e.nativeEvent.layout.width);
                }
              : undefined
          }
        >
          {hasMessages && currentId && !opened ? (
            <Animated.View style={[styles.container, { paddingTop: topInset }, emptyInsetStyle, wide && styles.column]}>
              <ChatSkeleton count={messageCount(useChats.getState().conversations[currentId])} />
            </Animated.View>
          ) : hasMessages && currentId ? (
            <ListBox web={Platform.OS === 'web'} boxRef={listBox}>
            <MessageList
              // A list of its own for each chat: one carried over would open the next chat with as
              // many messages mounted as this one had been scrolled through.
              key={currentId}
              conversationId={currentId}
              onRegenerate={remote || blocked ? undefined : onRegenerate}
              onEdit={remote || blocked ? undefined : onEdit}
              onBranch={remote || blocked ? undefined : onBranch}
              busy={busy}
              paused={paused}
              topInset={topInset}
              bottomInset={bottomInset}
              find={finding ? find : null}
              sendKey={sendKey}
              onPullNewChat={streaming || finding ? undefined : pullNewChat}
              contentMaxWidth={wide ? CHAT_COLUMN_MAX : undefined}
            />
            </ListBox>
          ) : arriving && !blocked ? (
            <Animated.View style={[styles.container, { paddingTop: topInset }, emptyInsetStyle, wide && styles.column]}>
              <ChatSkeleton count={Infinity} label={`Opening from ${backendName}…`} />
            </Animated.View>
          ) : arriving ? (
            <View style={[styles.container, styles.arriving]}>
              <Text style={[styles.arrivingText, { color: colors.textSecondary }]}>
                {`You haven’t opened this chat here before. It shows once ${backendName} can be reached.`}
              </Text>
            </View>
          ) : hero ? (
            <View style={[styles.container, styles.column]}>
            <DesktopHome
              top={heroTop}
              dockHeight={dockFull}
              project={projectName}
              remote={elsewhere ? backendName : undefined}
              memoryOff={memoryOff}
              onSuggestion={setDraft}
            />
            </View>
          ) : (
            <Animated.View style={[styles.container, { paddingTop: topInset }, emptyInsetStyle, wide && styles.column]}>
              <EmptyState
                covered={!focused || layered}
                hasEndpoint={ready}
                remote={elsewhere ? backendName : undefined}
                remoteBrand={remote && friendly && backendKind ? brandOfBackendKind(backendKind) : undefined}
                memoryOff={memoryOff}
                project={projectName}
                onSuggestion={setDraft}
                onAddEndpoint={() =>
                  router.push(remote ? { pathname: '/settings/backend', params: { id: backendId } } : '/settings/endpoint')
                }
                onAddSubscription={!remote ? () => router.push('/settings/subscription') : undefined}
              />
            </Animated.View>
          )}
          {conversation?.agentRun ? (
            <AgentRunFooter thread={conversation.agentThread} onHeight={setComposerBase} />
          ) : (
          <ColumnOverlay wide={wide}>
          <ComposerDock
            conversationId={currentId}
            loading={!opened}
            draft={draft}
            onChangeDraft={setDraft}
            quotes={quotes}
            onChangeQuotes={setQuotes}
            streaming={streaming}
            onSend={send}
            onStop={() => currentId && stopStreaming(currentId)}
            onContinue={canContinue ? onContinue : undefined}
            usage={usage}
            progress={composerProgress}
            slideProgress={composerSlide}
            onBaseHeight={setComposerBase}
            attachments={attachments}
            onChangeAttachments={setAttachments}
            editing={!!edit}
            onCancelEdit={() => endEdit(false)}
            // Text dialogs and Find take over before their input gets the keyboard.
            hidden={finding || promptOpen}
            focusKey={composerFocus}
            heroTop={hero ? heroTop : undefined}
            // On a desktop the model is picked in the composer, as in ChatGPT's desktop app.
            model={wide ? { title, brand: titleBrand, backend: elsewhere ? backendName : undefined, onPress: () => setPickerOpen(true) } : undefined}
            onOpenModels={() => setPickerOpen(true)}
            onEffortTierChange={setPageTier}
            fadeBleed={fadeBleed}
            pageGlow={pageGlow}
            noFade={maskList}
          />
          </ColumnOverlay>
          )}
          {swarmDock.docked ? <SwarmPanelDock chatId={currentId} top={headerHeight} /> : null}
        </View>
      </KeyboardAvoidingView>

      {/* Floats over the top of the list, fading what scrolls beneath it, as in ChatGPT. */}
      <View
        pointerEvents="box-none"
        onLayout={(e) => setHeaderHeight(e.nativeEvent.layout.height)}
        style={styles.headerArea}
      >
        {/* The agent's status sits lower, where the fade has nearly run out: solid behind it, or messages show around it. */}
        {!maskList && conversation?.agentMain && !finding ? (
          <>
            <View pointerEvents="none" style={[styles.headerSolid, { backgroundColor: colors.background }]} />
            <EdgeFade solid="top" style={styles.headerEdge} />
          </>
        ) : (
          // Glass needs the messages behind it to show, so there only the status bar's strip fades.
          !maskList && <EdgeFade solid="top" style={headerFade} />
        )}
        {/* Over the max-effort glow the fade washes into the glow's colour instead of plain background. */}
        {pageGlow && !maskList && <EdgeFade solid="top" color={pageGlowEdgeColor(scheme, colors.background, 'top')} style={headerFade} />}
        {finding ? (
          <FindBar conversationId={currentId} onClose={closeFind} onChange={setFind} />
        ) : (
          <ChatHeader
            title={title}
            onMenu={onMenu}
            onBack={onBack}
            onTitle={() => setPickerOpen(true)}
            backend={elsewhere ? backendName : undefined}
            brand={titleBrand}
            onMore={
              currentId
                ? (anchor) => {
                    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setMenuAnchor(anchor);
                  }
                : undefined
            }
            chatId={currentId}
            chatMenu={chatMenu}
            memoryOff={memoryOff}
            desktop={wide}
            chatTitle={hasMessages ? conversation?.title : undefined}
            onToggleMemory={
              !currentId && memorySetting && !remote ? () => useUI.getState().setNewChatMemoryOff(!newChatMemoryOff) : undefined
            }
          />
        )}
        <ItemSync chatId={currentId} projectId={projectId} off={conversation?.syncOff} />
        <AgentBar chatId={currentId} />
      </View>

      <ContextMenu anchor={menuAnchor} items={menuItems} onClose={() => setMenuAnchor(null)} />

      <ModelPicker visible={pickerOpen} onClose={() => setPickerOpen(false)} conversationId={currentId} />
    </View>
  );
}

/**
 * On the web, a box around the message list for the CSS mask that fades it under the header and
 * composer over the max-effort glow. Native keeps the list unwrapped, exactly as it was.
 */
function ListBox({ web, boxRef, children }: { web: boolean; boxRef: RefObject<ComponentRef<typeof View> | null>; children: ReactNode }) {
  if (!web) return children;
  return (
    <View ref={boxRef} style={styles.container}>
      {children}
    </View>
  );
}

/** On a desktop, the reading column laid over the window: the composer keeps to it. */
function ColumnOverlay({ wide, children }: { wide: boolean; children: ReactNode }) {
  if (!wide) return children;
  return (
    <View pointerEvents="box-none" style={styles.columnOverlay}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  arriving: { alignItems: 'center', justifyContent: 'center', gap: 14, paddingHorizontal: 40 },
  arrivingText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  column: { width: '100%', maxWidth: CHAT_COLUMN_MAX, alignSelf: 'center' },
  // Absolute and centred by auto margins, as the browser does for a box pinned to both sides.
  columnOverlay: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, maxWidth: CHAT_COLUMN_MAX, marginHorizontal: 'auto' },
  glassFade: { position: 'absolute', top: 0, left: 0, right: 0 },
  headerSolid: { position: 'absolute', top: 0, left: 0, right: 0, bottom: HEADER_FADE },
  headerEdge: { position: 'absolute', left: 0, right: 0, bottom: 0, height: HEADER_FADE },
  headerArea: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: HEADER_FADE },
});
