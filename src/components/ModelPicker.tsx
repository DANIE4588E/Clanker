import Feather from '@expo/vector-icons/Feather';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useShallow } from 'zustand/react/shallow';
import { isSubscriptionType, PROVIDER_LABELS, type Endpoint } from '@/lib/providers';
import { BrandIcon, type BrandId } from './BrandIcon';
import { QuotaLines, usageToneColor } from './SubscriptionUsageCard';
import { brandOfBackendKind, brandOfEndpoint, brandOfModel, friendlyModelName } from '@/lib/modelNames';
import { accountsOf, accountUsageKey, primaryDisplayAccount } from '@/lib/subscriptions/router';
import { sessionWindow } from '@/lib/subscriptions/usage';
import { useSheetInset } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { groupByProvider, groupLabel, isModelHidden, modelGroup, modelInGroup, modelProvider } from '@/lib/remote/types';
import { refreshHostModels } from '@/lib/devices/hosted';
import { useReach } from '@/lib/devices/reach';
import { canRunOn, useRun } from '@/lib/devices/runs';
import { useBackends } from '@/store/backends';
import { useChats } from '@/store/chats';
import { useDevices } from '@/store/devices';
import { deviceIcon } from './ChatMenu';
import { missingOrchestratorSides, orchestratorStatus, resolveTaskModel, useSettings, type OrchestratorStatus } from '@/store/settings';
import { useSubscriptionUsage } from '@/store/subscriptionUsage';
import { isDesktop } from '@/platform/desktop';
import { RemoteFiles } from './RemoteReply';

type Props = {
  visible: boolean;
  onClose: () => void;
  /** The chat on screen, or null for the new-chat state. */
  conversationId: string | null;
  /** Picks the side chat's model, among this app's own models even for a remote chat (see useModelSections). */
  local?: boolean;
};

const BACKEND_LABELS = { hermes: 'Hermes', harness: 'DeepSeek Harness' } as const;

const ENTER = { duration: 260, easing: Easing.bezier(0.23, 1, 0.32, 1) };
const EXIT = { duration: 180, easing: Easing.bezier(0.3, 0, 0.8, 0.6) };
/** The share of the screen it opens at, the same whichever backend's models it shows. */
const SHEET_HEIGHT = 0.6;

type Choice = { key: string; model: string; display: string; detail?: string; brand?: BrandId; selected: boolean; onPress: () => void };

/**
 * The models a chat can switch to, in sections by endpoint (or, for a remote chat, by its backend's
 * providers), with the current one marked. Shared by the phone's sheet and the desktop's menu.
 * For a chat that runs on a paired device, they're the models there. `local` picks the side chat's
 * model (Settings' sideModel) from this app's own models, whatever the chat runs on, with "Same as
 * the chat" first to follow the chat's.
 */
export function useModelSections(conversationId: string | null, query = '', local = false) {
  const own = useSettings((s) => s.endpoints);
  const pickedActive = useSettings((s) => s.active);
  // Orchestrator pairs, and the one this page runs its turns on. Only chats Clanker runs itself get
  // them, so the picker lists them for those alone (see useChatOrchestrator for what a chat uses).
  const orchestrators = useSettings((s) => s.orchestrators);
  const activeOrchestratorId = useSettings((s) => s.activeOrchestratorId);
  // The side chat's own model while it's still here; following the chat, nothing below is checked.
  const sideModel = useSettings((s) => (resolveTaskModel(s.endpoints, s.sideModel) ? s.sideModel : null));
  const ownActive = local ? sideModel : pickedActive;
  const there = useRun(conversationId);
  const run = local ? undefined : there.run;
  const online = local || there.online;
  const endpoints = run ? there.endpoints : own;
  const active = run ? there.active : ownActive;
  const { setActive } = there;
  // The callback is new each time; the rows take the latest without being made again for it.
  const pick = useRef(setActive);
  useEffect(() => {
    pick.current = setActive;
  });
  const runId = run?.id;
  useEffect(() => {
    if (runId && online) void refreshHostModels(runId).catch(() => {});
  }, [runId, online]);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const remotes = useBackends((s) => s.remotes);
  const devices = useDevices((s) => s.devices);
  const selectedBackend = useBackends((s) => s.selected);
  const conversation = useChats(
    useShallow((s) => {
      const c = conversationId ? s.conversations[conversationId] : undefined;
      return c ? { backendId: c.backendId ?? 'local', model: c.model, started: c.messages.length > 0 } : undefined;
    })
  );
  const backendId = local || run ? 'local' : (conversation?.backendId ?? selectedBackend);
  const backend = remotes.find((b) => b.id === backendId);
  const remote = backendId !== 'local';
  // Chats are created by their first message, so only the new-chat state can still switch (a chat
  // moves between devices in its menu). One in another computer's folder project runs there.
  const canSwitch = !local && !conversation && !there.hosted && (remotes.length > 0 || devices.some(canRunOn));
  const remoteStarted = remote && !!conversation?.started;
  // Bridges from before model switching keep a chat on the model it started with.
  const remoteLocked = remoteStarted && !backend?.modelSwitching;
  const chatModel = remoteStarted ? conversation?.model : undefined;

  // The current model stays listed even when hidden, so its check mark shows.
  const remoteModels = useMemo(() => {
    if (!remote || !backend || remoteLocked) return [];
    const current = chatModel ?? backend.model;
    // Bridges from before switching across providers keep a chat on the provider it started with.
    const provider = chatModel && backend.modelSwitching !== 'any' && modelProvider(chatModel);
    return backend.models.filter(
      (m) =>
        m === current ||
        (!isModelHidden(m, backend.hiddenModels, backend.hiddenProviders) && (!provider || modelProvider(m) === provider))
    );
  }, [remote, backend, remoteLocked, chatModel]);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    // With friendly names, rows show the brand mark and a tidied name; the raw id still matches search.
    const shown = (m: string, brand?: BrandId) => (friendly ? { display: friendlyModelName(m) || m, brand } : { display: m, brand: undefined as BrandId | undefined });
    if (remote) {
      if (!backend || remoteLocked) return [];
      const groups = groupByProvider(remoteModels);
      // Several providers each get a heading; a backend with one keeps its own name over the list.
      const grouped = groups.length > 1;
      return groups
        .map((g) => ({
          key: `${backend.id}-${g.provider}`,
          // Friendly mode: the backend's mark carries the kind, so the text drops it.
          title: grouped ? groupLabel(g.provider) : friendly ? backend.name : `${backend.name} · ${BACKEND_LABELS[backend.kind]}`,
          brand: friendly ? (grouped ? brandOfModel(g.provider) : brandOfBackendKind(backend.kind)) : undefined,
          subscriptionEndpoint: undefined as Endpoint | undefined,
          data: g.models
            .filter((m) => !q || m.toLowerCase().includes(q) || friendlyModelName(m).toLowerCase().includes(q))
            .map(
              (m): Choice => ({
                key: m,
                model: m,
                // Under its provider's heading, a raw id drops the provider it repeats.
                ...(grouped && !friendly && modelGroup(m) ? { display: modelInGroup(m), brand: undefined } : shown(m, brandOfModel(m))),
                selected: (chatModel ?? backend.model) === m,
                onPress: () =>
                  chatModel && conversationId
                    ? useChats.getState().setRemoteModel(conversationId, m)
                    : useBackends.getState().save({ ...backend, model: m }),
              })
            ),
        }))
        .filter((s) => s.data.length > 0);
    }
    // Orchestrators: a planner and an executor that hand one conversation between them. They're
    // this device's pairs, so a chat on a bridge, one that runs on a paired device, and the side
    // chat, which answers with a single model, list none. Picking a pair sets its planner as the
    // model and runs the turns on both; picking any model below goes back to that one alone.
    const pairRows: Choice[] =
      !local && !remote && !runId
        ? orchestrators
          .map(
              (pair): Choice => ({
                key: pair.id,
                // Both members' ids, so searching for either model finds the pair that runs on it.
                model: `${pair.planner.model} ${pair.executor.model}`,
                detail: [pair.planner.model, pair.executor.model].map(m => (friendly && friendlyModelName(m)) || m).join(' → '),
                display: missingOrchestratorSides(endpoints, pair).length ? `${pair.name} · needs setup` : pair.name,
                brand: undefined,
                selected: activeOrchestratorId === pair.id,
                onPress: () => useSettings.getState().setActiveOrchestrator(pair.id),
              })
            )
          .filter((r) => !q || `${r.display} ${r.model}`.toLowerCase().includes(q))
        : [];
    const pairSections = pairRows.length
      ? [{ key: 'orchestrators', title: 'Orchestrators', brand: undefined as BrandId | undefined, subscriptionEndpoint: undefined as Endpoint | undefined, data: pairRows }]
      : [];

    const own = endpoints
      .map((e) => ({
        key: e.id,
        title: friendly ? e.name : `${e.name} · ${PROVIDER_LABELS[e.type]}`,
        brand: friendly ? brandOfEndpoint(e) : undefined,
        // Another device's accounts and quota are its own business.
        subscriptionEndpoint: !runId && isSubscriptionType(e.type) ? e : undefined,
        data: e.models
          .filter((m) => !q || m.toLowerCase().includes(q) || e.name.toLowerCase().includes(q) || (friendly && friendlyModelName(m).toLowerCase().includes(q)))
          .map(
            (m): Choice => ({
              key: `${e.id}-${m}`,
              model: m,
              // A route like `openrouter/qwen/...` names its own brand; a plain id takes the endpoint's.
              ...shown(m, brandOfModel(m) ?? brandOfEndpoint(e)),
              selected: (local || !!runId || !activeOrchestratorId) && active?.endpointId === e.id && active.model === m,
              onPress: () =>
                local
                  ? useSettings.getState().setSideModel({ endpointId: e.id, model: m })
                  : (runId ? pick.current : useSettings.getState().setActive)({ endpointId: e.id, model: m }),
            })
          ),
      }))
      .filter((s) => s.data.length > 0);
    if (!local) return [...pairSections, ...own];
    // The side chat can follow the chat's model rather than keep one of its own.
    const chatName = pickedActive ? (friendly && friendlyModelName(pickedActive.model)) || pickedActive.model : '';
    const follow = `Same as the chat${chatName ? ` (${chatName})` : ''}`;
    if (q && !follow.toLowerCase().includes(q)) return own;
    const followSection = {
      key: 'side-follow',
      title: 'Side chat',
      brand: undefined as BrandId | undefined,
      subscriptionEndpoint: undefined as Endpoint | undefined,
      data: [{ key: 'side-follow', model: '', display: follow, brand: undefined, selected: !sideModel, onPress: () => useSettings.getState().setSideModel(null) } as Choice],
    };
    return [followSection, ...own];
  }, [remote, backend, remoteLocked, remoteModels, chatModel, conversationId, endpoints, active, query, friendly, runId, local, sideModel, pickedActive, orchestrators, activeOrchestratorId]);

  // Count unfiltered options even when a search matches nothing.
  const pairRows = !local && !remote && !run ? orchestrators.length : 0;
  const totalModels = (remote ? remoteModels.length : endpoints.reduce((n, e) => n + e.models.length, 0)) + pairRows;

  // Why there's nothing to pick from, when that's up to another device.
  const note = !run
    ? undefined
    : !run.device
      ? 'This chat runs on a device that isn’t paired with this one.'
      : !online
        ? `${run.name} can’t be reached right now.`
        : totalModels
          ? undefined
          : `${run.name} has no models yet. Add an endpoint or subscription there.`;

  return { backendId, backend, run, remote, canSwitch, remoteStarted, remoteLocked, sections: online ? sections : NO_SECTIONS, totalModels, note };
}
const NO_SECTIONS: never[] = [];

/**
 * What the Orchestrator a chat's next turns run on is doing, for the composer's label and its
 * effort gauge: the pair picked on this page (store/settings `activeOrchestratorId`), which is what
 * sending a message stamps on the chat (lib/chat's `setModel`) and what reopening the chat restores.
 * `{kind:'none'}` when the turns run on the picked model alone, and always for the chats that never
 * orchestrate: one on a bridge, one that runs on a paired device, and the side chat (`local`), which
 * answers by itself. `incomplete` and `gone` say a model or the pair is missing, so the composer
 * names what needs fixing in Settings instead of showing a gauge for a turn that can't run.
 */
export function useChatOrchestrator(conversationId: string | null, local = false): OrchestratorStatus {
  const endpoints = useSettings((s) => s.endpoints);
  const orchestrators = useSettings((s) => s.orchestrators);
  const id = useSettings((s) => s.activeOrchestratorId);
  const { run } = useRun(conversationId);
  const backendId = useChats((s) => (conversationId ? s.conversations[conversationId]?.backendId : undefined));
  const selectedBackend = useBackends((s) => s.selected);
  // A chat Clanker runs itself, rather than on a bridge or another device.
  const own = !local && !run && (backendId ?? selectedBackend) === 'local';
  return useMemo(() => (own ? orchestratorStatus({ endpoints, orchestrators }, id) : { kind: 'none' }), [own, endpoints, orchestrators, id]);
}

/**
 * What a composer says about the chat's Orchestrator in its model card: the two models the turns
 * pass between, and which one needs choosing again (or that the pair was deleted) when they aren't
 * both here. Nothing for a chat that runs on a single model.
 */
export function orchestratorLabel(status: OrchestratorStatus): { planner?: string; executor?: string; note?: string } | undefined {
  if (status.kind === 'none') return undefined;
  if (status.kind === 'gone') return { note: 'Its Orchestrator was deleted. Pick a pair or a single model below.' };
  return {
    planner: status.pair.planner.model,
    executor: status.pair.executor.model,
    note: status.kind === 'incomplete' ? `Needs a new ${status.missing.join(' and ')} model. Pick one in Settings.` : undefined,
  };
}

/**
 * The sheet behind the chat title. On a new chat it also picks the backend (this device, a paired
 * one, or a bridge), from chips above the models; once a chat has started its backend is fixed. A remote chat can still switch to another of
 * its backend's models, and the sheet lists that chat's remote files under them.
 */
// Keep the sheet's exit animation, but don't subscribe to models or read a chat until first opened.
export function ModelPicker(props: Props) {
  const [opened, setOpened] = useState(props.visible);
  if (!opened && props.visible) setOpened(true);
  return opened ? <ModelSheet {...props} /> : null;
}

function ModelSheet({ visible, onClose, conversationId, local }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const side = useSheetInset();
  const { height } = useWindowDimensions();
  const friendly = useSettings((s) => s.friendlyModelNames);
  const byAccount = useSubscriptionUsage((s) => s.byAccount);
  const usageLoading = useSubscriptionUsage((s) => s.loading);
  const remotes = useBackends((s) => s.remotes);
  const devices = useDevices((s) => s.devices);
  const reach = useReach();
  const conversation = useChats(
    useShallow((s) => {
      const c = conversationId ? s.conversations[conversationId] : undefined;
      return c ? { backendId: c.backendId ?? 'local', model: c.model, started: c.messages.length > 0 } : undefined;
    })
  );
  const [query, setQuery] = useState('');
  // Whether it rests full screen. It only sets how much of the list sits off the bottom, so it
  // changes once the sheet settles rather than on every frame of a drag.
  const [expanded, setExpanded] = useState(false);
  const [footerHeight, setFooterHeight] = useState(0);
  // Stays mounted through the exit animation; the search clears as it opens rather than as it
  // closes, so the list doesn't change under the sliding sheet.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) {
    setMounted(true);
    setQuery('');
    setExpanded(false);
  }

  useEffect(() => {
    if (!visible) return;
    for (const e of useSettings.getState().endpoints) {
      if (isSubscriptionType(e.type)) void useSubscriptionUsage.getState().refresh(e);
    }
    for (const d of useDevices.getState().devices) {
      if (canRunOn(d) && useReach.getState()[d.id]?.online) void refreshHostModels(d.id).catch(() => {});
    }
  }, [visible]);

  // The sheet is always full height and only ever moves: resizing it relaid it out every frame.
  // `extent` is how much of it shows. It rests at `mid` or `full`, and dragging below `mid`
  // slides it away.
  const mid = height * SHEET_HEIGHT;
  const full = height - insets.top;
  const extent = useSharedValue(mid);
  const dragStart = useSharedValue(mid);
  const dragClosed = useSharedValue(false);

  // Opening and closing; the backdrop fades while the sheet slides.
  const progress = useSharedValue(0);
  useEffect(() => {
    if (visible) {
      extent.set(mid);
      dragClosed.set(false);
      progress.set(0);
      progress.set(withTiming(1, ENTER));
    } else if (mounted && !dragClosed.get()) {
      // A drag-to-close is already sliding it away and unmounts it when done.
      progress.set(
        withTiming(0, EXIT, (finished) => {
          'worklet';
          if (finished) scheduleOnRN(setMounted, false);
        })
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);
  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value * Math.min(1, extent.value / mid) }));
  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: full - extent.value * progress.value }] }));
  // The bottom bar stays put above `mid`; below it, it goes with the sheet as if that were `mid` tall.
  const footerStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: Math.max(0, mid - extent.value * progress.value) }],
  }));

  const settle = (target: number) => {
    'worklet';
    extent.set(
      withTiming(target, ENTER, (finished) => {
        'worklet';
        if (finished) scheduleOnRN(setExpanded, target === full);
      })
    );
  };

  // Settles where the drag was heading, counting the flick's speed, at the nearest of closed,
  // `mid` and `full`.
  const pan = Gesture.Pan()
    .onBegin(() => {
      dragStart.set(extent.get());
    })
    .onUpdate((e) => {
      extent.set(Math.min(full, Math.max(0, dragStart.get() - e.translationY)));
    })
    .onEnd((e) => {
      const projected = extent.get() - e.velocityY * 0.15;
      const target = [0, mid, full].reduce((a, b) => (Math.abs(b - projected) < Math.abs(a - projected) ? b : a));
      if (target !== 0) return settle(target);
      // Carries straight on from the finger, starting at the flick's speed, rather than waiting a
      // render for the closing animation.
      dragClosed.set(true);
      const speed = Math.max(e.velocityY, 600);
      const duration = Math.min(320, Math.max(120, ((2 * extent.get()) / speed) * 1000));
      extent.set(
        withTiming(0, { duration, easing: Easing.out(Easing.quad) }, (finished) => {
          'worklet';
          if (!finished) return;
          progress.set(0);
          scheduleOnRN(setMounted, false);
        })
      );
      scheduleOnRN(onClose);
    });
  const resize = () => {
    'worklet';
    settle(extent.get() > mid + 1 ? mid : full);
  };
  const tap = Gesture.Tap().onEnd(resize);

  const { backendId, backend, run, remote, canSwitch, remoteStarted, remoteLocked, sections, totalModels, note } = useModelSections(conversationId, query, local);
  const places: { id: string; name: string; brand?: BrandId; icon: 'smartphone' | 'monitor' | 'server'; on: boolean; off?: boolean; pick: () => void }[] = [
    {
      id: 'local',
      name: devices.length ? 'This device' : 'Clanker',
      icon: isDesktop() ? 'monitor' : 'smartphone',
      on: !run && backendId === 'local',
      pick: () => useBackends.getState().select('local'),
    },
    ...devices.filter(canRunOn).map((d) => ({
      id: d.id,
      name: d.name,
      icon: deviceIcon(d),
      on: run?.id === d.id,
      off: !reach[d.id]?.online,
      pick: () => useBackends.getState().selectDevice(d.id),
    })),
    ...remotes.map((b) => ({
      id: b.id,
      name: b.name,
      brand: friendly ? brandOfBackendKind(b.kind) : undefined,
      icon: 'server' as const,
      on: !run && b.id === backendId,
      pick: () => useBackends.getState().select(b.id),
    })),
  ];

  // What of the list sits behind the bottom bar or off the bottom of the screen, so its last rows
  // can still scroll into view.
  const hiddenBottom = footerHeight + (expanded ? 0 : full - mid);

  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <GestureHandlerRootView style={styles.fill}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }, backdropStyle]}>
          <Pressable style={styles.fill} onPress={visible ? onClose : undefined} accessibilityLabel="Close models" />
        </Animated.View>
        <Animated.View
          pointerEvents={visible ? 'auto' : 'none'}
          style={[
            styles.sheet,
            { left: side, right: side, height: full, backgroundColor: colors.background, borderColor: colors.border },
            sheetStyle,
          ]}
        >
          {/* The handle: drag to resize or close, tap to switch between the two sizes. */}
          <GestureDetector gesture={Gesture.Exclusive(pan, tap)}>
            <View
              style={styles.handle}
              accessible
              accessibilityRole="button"
              accessibilityLabel={remoteLocked ? 'This chat' : 'Models'}
              accessibilityHint="Drag to resize or close"
              accessibilityActions={[{ name: 'activate', label: 'Resize' }, { name: 'escape', label: 'Close' }]}
              onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'escape' ? onClose() : resize())}
            >
              <View style={[styles.grabber, { backgroundColor: colors.border }]} />
              <Text style={[styles.title, { color: colors.text }]}>{remoteLocked ? 'This chat' : 'Models'}</Text>
            </View>
          </GestureDetector>

          {canSwitch && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.backends} style={styles.backendsRow}>
              {places.map(
                (b) => {
                  const { on } = b;
                  return (
                    <Pressable
                      key={b.id}
                      onPress={() => {
                        setQuery('');
                        b.pick();
                      }}
                      disabled={b.off && !on}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: on, disabled: b.off && !on }}
                      accessibilityLabel={`Backend: ${b.name}${b.off ? ', can’t be reached' : ''}`}
                      style={({ pressed }) => [
                        styles.backend,
                        { borderColor: on ? colors.text : colors.border, backgroundColor: on ? colors.surface : 'transparent' },
                        b.off && { opacity: 0.45 },
                        pressed && { opacity: 0.6 },
                      ]}
                    >
                      {b.brand ? <BrandIcon brand={b.brand} size={17} /> : <Feather name={b.icon} size={15} color={on ? colors.text : colors.textSecondary} />}
                      {/* One weight for both states: bolding the chosen chip widened it and nudged the rest along. */}
                      <Text numberOfLines={1} style={{ color: on ? colors.text : colors.textSecondary, fontSize: 14, fontWeight: '500' }}>
                        {b.name}
                      </Text>
                    </Pressable>
                  );
                }
              )}
            </ScrollView>
          )}

          {remoteLocked ? (
            <ScrollView style={styles.list} contentContainerStyle={{ paddingBottom: hiddenBottom }}>
            <View style={styles.sectionRow}>
              {friendly && backend && <BrandIcon brand={brandOfBackendKind(backend.kind)} size={14} />}
              <Text style={[styles.section, { color: colors.textTertiary }]}>
                {backend ? (friendly ? backend.name : `${backend.name} · ${BACKEND_LABELS[backend.kind]}`) : 'Remote backend'}
              </Text>
            </View>
            <View style={styles.row}>
              {friendly && conversation?.model ? (
                <View style={styles.modelWithBrand}>
                  {brandOfModel(conversation.model) && <BrandIcon brand={brandOfModel(conversation.model)!} size={18} />}
                  <Text numberOfLines={1} style={[styles.model, { color: colors.text }]}>
                    {friendlyModelName(conversation.model)}
                  </Text>
                </View>
              ) : (
                <Text numberOfLines={1} style={[styles.model, { color: colors.text }]}>
                  {conversation?.model}
                </Text>
              )}
              <Feather name="lock" size={16} color={colors.textTertiary} />
            </View>
              <Text style={[styles.note, { color: colors.textTertiary }]}>
                This bridge keeps a chat on the model it started with. Update the bridge on the host to switch models
                within a chat, or start a new chat to use another.
              </Text>
              <Text style={[styles.section, styles.sectionPad, { color: colors.textTertiary }]}>Files on the remote device</Text>
              {conversationId && <RemoteFiles chatId={conversationId} />}
            </ScrollView>
          ) : (
            <>
              {totalModels > 8 && (
                <View style={[styles.search, { backgroundColor: colors.surface }]}>
                  <Feather name="search" size={16} color={colors.textTertiary} />
                  <TextInput
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search models"
                    placeholderTextColor={colors.textTertiary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.searchInput, { color: colors.text }]}
                  />
                </View>
              )}

              <SectionList
                sections={sections}
                keyExtractor={(item) => item.key}
                keyboardShouldPersistTaps="handled"
                stickySectionHeadersEnabled={false}
                style={styles.list}
                contentContainerStyle={{ paddingBottom: hiddenBottom }}
                renderSectionHeader={({ section }) => {
                  const sub = section.subscriptionEndpoint;
                  const subAccounts = sub ? accountsOf(sub) : [];
                  const primary = sub ? primaryDisplayAccount(sub, byAccount) : undefined;
                  const subUsage = primary?.usage;
                  const subLoading = sub
                    ? subAccounts.some((a) => !!usageLoading[accountUsageKey(sub.id, a.id)])
                    : false;
                  const isManual = sub?.accountMode === 'manual';
                  const activeAccId = sub?.activeAccountId ?? subAccounts[0]?.id;

                  const plan = sub ? (subUsage?.plan ?? sub.subscriptionPlan) : undefined;

                  return (
                    <View>
                      <View style={styles.sectionRow}>
                        {section.brand && <BrandIcon brand={section.brand} size={14} />}
                        <Text numberOfLines={1} style={[styles.section, styles.sectionTitle, { color: colors.textTertiary }]}>
                          {section.title}
                        </Text>
                        {!!plan && (
                          <View style={[styles.planBadge, { backgroundColor: colors.surface }]}>
                            <Text style={[styles.planText, { color: colors.textSecondary }]}>{plan}</Text>
                          </View>
                        )}
                        {sub && (
                          <Pressable
                            onPress={() => void useSubscriptionUsage.getState().refresh(sub, { force: true })}
                            disabled={subLoading}
                            hitSlop={10}
                            accessibilityLabel={`Refresh ${sub.name} usage`}
                            style={({ pressed }) => [styles.sectionRefresh, pressed && { opacity: 0.5 }]}
                          >
                            {subLoading ? (
                              <ActivityIndicator size="small" color={colors.textTertiary} />
                            ) : (
                              <Feather name="refresh-cw" size={13} color={colors.textTertiary} />
                            )}
                          </Pressable>
                        )}
                      </View>
                      {sub && subAccounts.length > 1 && (
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={styles.accountChips}
                          style={styles.accountChipsRow}
                        >
                          <Pressable
                            onPress={() => useSettings.getState().upsertEndpoint({ ...sub, accountMode: 'auto' })}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: !isManual }}
                            accessibilityLabel="Auto: use the account with the most usage left"
                            style={({ pressed }) => [
                              styles.accountChip,
                              { backgroundColor: !isManual ? colors.segmentThumb : colors.surface, borderColor: !isManual ? colors.text : 'transparent' },
                              pressed && { opacity: 0.6 },
                            ]}
                          >
                            <Feather name="shuffle" size={11} color={!isManual ? colors.text : colors.textSecondary} />
                            <Text style={[styles.accountChipText, { color: !isManual ? colors.text : colors.textSecondary }]}>Auto</Text>
                          </Pressable>
                          {subAccounts.map((acc) => {
                            const pct = sessionWindow(byAccount[accountUsageKey(sub.id, acc.id)])?.remainingPercent;
                            const selected = isManual && activeAccId === acc.id;
                            const shortName = (acc.email ?? acc.label).split('@')[0];
                            return (
                              <Pressable
                                key={acc.id}
                                onPress={() =>
                                  useSettings.getState().upsertEndpoint({ ...sub, accountMode: 'manual', activeAccountId: acc.id })
                                }
                                accessibilityRole="radio"
                                accessibilityState={{ checked: selected }}
                                accessibilityLabel={`${shortName}${typeof pct === 'number' ? `, ${pct}% left` : ''}`}
                                style={({ pressed }) => [
                                  styles.accountChip,
                                  { backgroundColor: selected ? colors.segmentThumb : colors.surface, borderColor: selected ? colors.text : 'transparent' },
                                  pressed && { opacity: 0.6 },
                                ]}
                              >
                                <Text numberOfLines={1} style={[styles.accountChipText, { color: selected ? colors.text : colors.textSecondary }]}>
                                  {shortName}
                                </Text>
                                {typeof pct === 'number' && (
                                  <Text style={[styles.accountChipPct, { color: pct <= 25 ? usageToneColor(pct, colors) : colors.textTertiary }]}>
                                    {pct}%
                                  </Text>
                                )}
                              </Pressable>
                            );
                          })}
                        </ScrollView>
                      )}
                      {sub && <QuotaLines usage={subUsage} loading={subLoading} />}
                    </View>
                  );
                }}
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => {
                      item.onPress();
                      onClose();
                    }}
                    style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }]}
                  >
                    {item.detail && <Feather name="repeat" color={colors.link} size={17} />}
                    {item.detail ? (
                      <View style={{ flex: 1 }}>
                        <Text numberOfLines={1} style={{ color: colors.text, fontSize: 16 }}>{item.display}</Text>
                        <Text numberOfLines={1} style={{ color: colors.textSecondary, fontSize: 12 }}>{item.detail}</Text>
                      </View>
                    ) : item.brand ? (
                      <View style={styles.modelWithBrand}>
                        <BrandIcon brand={item.brand} size={18} />
                        <Text numberOfLines={1} style={[styles.model, { color: colors.text }]}>
                          {item.display}
                        </Text>
                      </View>
                    ) : (
                      <Text numberOfLines={1} style={[styles.model, { color: colors.text }]}>
                        {item.display}
                      </Text>
                    )}
                    {item.selected && <Feather name="check" size={18} color={colors.text} />}
                  </Pressable>
                )}
                ListEmptyComponent={
                  <Text style={[styles.empty, { color: colors.textSecondary }]}>
                    {note ?? (query.trim()
                      ? 'No models match.'
                      : remote
                        ? 'This backend has no models. Check its model provider on the host, then refresh it in Settings.'
                        : 'No subscriptions or endpoints yet. Add one to start chatting.')}
                  </Text>
                }
                ListFooterComponent={
                  remoteStarted && conversationId ? (
                    <>
                      <Text style={[styles.note, { color: colors.textTertiary }]}>
                        {backend?.modelSwitching === 'any'
                          ? 'A remote chat keeps its backend; a new model applies from the next message. Start a new chat to use another backend.'
                          : 'This bridge keeps a chat on the provider it started with; a new model applies from the next message. Update the bridge on the host to switch providers.'}
                      </Text>
                      <Text style={[styles.section, styles.sectionPad, { color: colors.textTertiary }]}>Files on the remote device</Text>
                      <RemoteFiles chatId={conversationId} />
                    </>
                  ) : undefined
                }
              />
            </>
          )}

        </Animated.View>

        {/* Kept apart from the sheet so it stays in view while the sheet's lower part is off screen. */}
        <Animated.View
          pointerEvents={visible ? 'auto' : 'none'}
          onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
          style={[
            styles.footer,
            { backgroundColor: colors.background, borderTopColor: colors.border, paddingBottom: insets.bottom },
            footerStyle,
          ]}
        >
          <Pressable
            onPress={() => {
              onClose();
              router.push(run ? '/settings/devices' : remote && backend ? { pathname: '/settings/backend', params: { id: backend.id } } : '/settings/providers');
            }}
            style={({ pressed }) => [styles.manage, pressed && { opacity: 0.6 }]}
          >
            <Feather name="settings" size={18} color={colors.text} />
            <Text style={[styles.model, { color: colors.text }]}>{run ? 'Manage devices' : remote ? 'Manage backend' : 'Manage models'}</Text>
          </Pressable>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
  },
  handle: { paddingTop: 8, paddingBottom: 4 },
  grabber: { width: 36, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 8 },
  title: { fontSize: 17, fontWeight: '600', textAlign: 'center', marginBottom: 4 },
  // Neither the chips nor the search box give up height to the list below them.
  backendsRow: { flexGrow: 0, flexShrink: 0, marginBottom: 8 },
  backends: { gap: 8, paddingHorizontal: 16 },
  backend: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    maxWidth: 220,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 4,
    paddingHorizontal: 12,
    borderRadius: 12,
    flexShrink: 0,
  },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 10 },
  list: { flex: 1 },
  // Vertical padding lives on the row, not the label: uneven padding on the text would center the
  // brand mark against the padded box and lift it above the label.
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 14, paddingBottom: 4 },
  sectionTitle: { flexShrink: 1 },
  planBadge: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 },
  planText: { fontSize: 11, fontWeight: '600' },
  // Pushed to the row's end; sized so the spinner swapping in doesn't shift the row.
  sectionRefresh: { marginLeft: 'auto', width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  accountChipsRow: { flexGrow: 0, flexShrink: 0, marginTop: 4, marginBottom: 6 },
  accountChips: { gap: 6, paddingHorizontal: 20 },
  accountChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 5,
    maxWidth: 170,
  },
  accountChipText: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  accountChipPct: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  modelWithBrand: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1, minWidth: 0 },
  section: { fontSize: 13, fontWeight: '500' },
  // Standalone section labels carry the row's inset themselves.
  sectionPad: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 13,
  },
  model: { fontSize: 16, flexShrink: 1 },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 20 },
  empty: { textAlign: 'center', padding: 24, fontSize: 15 },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: StyleSheet.hairlineWidth },
  manage: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 16 },
});
