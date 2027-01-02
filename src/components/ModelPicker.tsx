import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, SectionList, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { useShallow } from 'zustand/react/shallow';
import { isSubscriptionType, PROVIDER_LABELS, type Endpoint } from '@/lib/providers';
import { BrandIcon, type BrandId } from './BrandIcon';
import { AccountChips } from './AccountChips';
import { ModelDialog } from './desktop/ModelDialog';
import { useChoiceKeys } from './useChoiceKeys';
import { QuotaLines } from './SubscriptionUsageCard';
import { brandOfBackendKind, brandOfEndpoint, brandOfModel, friendlyModelName } from '@/lib/modelNames';
import { favoriteModelKey, favoritePairKey, withFavorites } from '@/lib/favoriteModels';
import { useWideLayout } from '@/lib/layout';
import { entering, leaving } from '@/lib/motion';
import { useTheme } from '@/lib/theme';
import { useSectionUsage } from '@/lib/useSectionUsage';
import { groupByProvider, groupLabel, isModelHidden, modelGroup, modelInGroup, modelProvider } from '@/lib/remote/types';
import { refreshHostModels, refreshHostUsage } from '@/lib/devices/hosted';
import { useReach } from '@/lib/devices/reach';
import { canRunOn, useRun } from '@/lib/devices/runs';
import { useBackends } from '@/store/backends';
import { messageCount, useChats } from '@/store/chats';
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

const ENTER = entering(260);
const EXIT = leaving(180);
/** The share of the screen it opens at, the same whichever backend's models it shows. */
const SHEET_HEIGHT = 0.6;

export type Choice = {
  key: string;
  model: string;
  display: string;
  detail?: string;
  brand?: BrandId;
  selected: boolean;
  onPress: () => void;
  /** Puts it where another row of its section is. Unset where the order isn't the user's to change. */
  moveTo?: (target: Choice) => void;
  /** What it's kept under as a favorite. Unset for a row that can't be one. */
  favoriteKey?: string;
  favorite?: boolean;
  /** Its provider, where its name alone doesn't tell it from another row. */
  from?: string;
};

export type ModelSection = {
  key: string;
  title: string;
  brand?: BrandId;
  subscriptionEndpoint?: Endpoint;
  /** A subscription on the paired device the chat runs on, which tells what's left of it. */
  hostSubscription?: { deviceId: string; endpoint: Endpoint };
  data: Choice[];
  /** Puts the provider where another one is, by its section's key. */
  moveTo?: (target: string) => void;
};

/** Somewhere a new chat can run: this device, a paired one, or a bridge. */
export type Place = { id: string; name: string; brand?: BrandId; icon: 'smartphone' | 'monitor' | 'server'; on: boolean; off?: boolean; pick: () => void };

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
      return c ? { backendId: c.backendId ?? 'local', model: c.model, started: messageCount(c) > 0 } : undefined;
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

  const listed = useMemo((): ModelSection[] => {
    const q = query.trim().toLowerCase();
    // With friendly names, rows show the brand mark and a tidied name; the raw id still matches search.
    const shown = (m: string, brand?: BrandId) => (friendly ? { display: friendlyModelName(m) || m, brand } : { display: m, brand: undefined as BrandId | undefined });
    // Only this app's own lists are its to order, and a search leaves gaps that a move could mean
    // several things across.
    const orderable = !remote && !runId && !q;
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
                favoriteKey: favoriteModelKey(backend.id, m),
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
                favoriteKey: favoritePairKey(pair.id),
                // Both members' ids, so searching for either model finds the pair that runs on it.
                model: `${pair.planner.model} ${pair.executor.model}`,
                detail: [pair.planner.model, pair.executor.model].map(m => (friendly && friendlyModelName(m)) || m).join(' → '),
                display: missingOrchestratorSides(endpoints, pair).length ? `${pair.name} · needs setup` : pair.name,
                brand: undefined,
                selected: activeOrchestratorId === pair.id,
                onPress: () => useSettings.getState().setActiveOrchestrator(pair.id),
                moveTo: orderable ? (target) => useSettings.getState().moveOrchestrator(pair.id, target.key) : undefined,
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
        // Another device's accounts are its own business; it only tells what's left.
        subscriptionEndpoint: !runId && isSubscriptionType(e.type) ? e : undefined,
        hostSubscription: runId && isSubscriptionType(e.type) ? { deviceId: runId, endpoint: e } : undefined,
        moveTo: orderable ? (target: string) => useSettings.getState().moveEndpoint(e.id, target) : undefined,
        data: e.models
          .filter((m) => !q || m.toLowerCase().includes(q) || e.name.toLowerCase().includes(q) || (friendly && friendlyModelName(m).toLowerCase().includes(q)))
          .map(
            (m): Choice => ({
              key: `${e.id}-${m}`,
              favoriteKey: favoriteModelKey(e.id, m),
              model: m,
              // A route like `openrouter/qwen/...` names its own brand; a plain id takes the endpoint's.
              ...shown(m, brandOfModel(m) ?? brandOfEndpoint(e)),
              selected: (local || !!runId || !activeOrchestratorId) && active?.endpointId === e.id && active.model === m,
              onPress: () =>
                local
                  ? useSettings.getState().setSideModel({ endpointId: e.id, model: m })
                  : (runId ? pick.current : useSettings.getState().setActive)({ endpointId: e.id, model: m }),
              moveTo: orderable ? (target) => useSettings.getState().moveModel(e.id, m, target.model) : undefined,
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
  const favorites = useSettings((s) => s.favoriteModels);
  const sections = useMemo(
    () => withFavorites(listed, favorites, !!query.trim(), (key, target) => useSettings.getState().moveFavoriteModel(key, target)),
    [listed, favorites, query]
  );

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
const NO_SECTIONS: ModelSection[] = [];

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
export function ModelPicker(props: Props) {
  const wide = useWideLayout();
  // Keep the sheet's exit animation, but don't subscribe to models or read a chat until first opened.
  const [opened, setOpened] = useState(props.visible);
  if (!opened && props.visible) setOpened(true);
  if (wide) return props.visible ? <ModelWindow {...props} /> : null;
  return opened ? <ModelSheet {...props} /> : null;
}

/** What the sheet and the desktop's dialog both show. Usage and paired devices' models are read again each time it opens. */
function usePicker({ visible, onClose, conversationId, local }: Props, query: string) {
  const { colors } = useTheme();
  const friendly = useSettings((s) => s.friendlyModelNames);
  const remotes = useBackends((s) => s.remotes);
  const devices = useDevices((s) => s.devices);
  const reach = useReach();
  const chatModel = useChats((s) => (conversationId ? s.conversations[conversationId]?.model : undefined));

  useEffect(() => {
    if (!visible) return;
    for (const e of useSettings.getState().endpoints) {
      if (isSubscriptionType(e.type)) void useSubscriptionUsage.getState().refresh(e);
    }
    for (const d of useDevices.getState().devices) {
      if (canRunOn(d) && useReach.getState()[d.id]?.online) void refreshHostModels(d.id).catch(() => {});
    }
  }, [visible]);

  const model = useModelSections(conversationId, query, local);
  const { backendId, backend, run, remote, canSwitch, remoteStarted, remoteLocked, note } = model;
  const hostId = run && reach[run.id]?.online ? run.id : undefined;
  useEffect(() => {
    if (visible && hostId) void refreshHostUsage(hostId).catch(() => {});
  }, [visible, hostId]);
  const places: Place[] = [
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
  const empty =
    note ??
    (query.trim()
      ? 'No models match.'
      : remote
        ? 'This backend has no models. Check its model provider on the host, then refresh it in Settings.'
        : 'No subscriptions or endpoints yet. Add one to start chatting.');

  const files = conversationId ? (
    <>
      <Text style={[styles.section, styles.sectionPad, { color: colors.textTertiary }]}>Files on the remote device</Text>
      <RemoteFiles chatId={conversationId} />
    </>
  ) : null;

  /** Instead of the models, for a chat that can't change its own. */
  const locked: ReactNode = remoteLocked ? (
    <>
      <View style={styles.sectionRow}>
        {friendly && backend && <BrandIcon brand={brandOfBackendKind(backend.kind)} size={14} />}
        <Text style={[styles.section, { color: colors.textTertiary }]}>
          {backend ? (friendly ? backend.name : `${backend.name} · ${BACKEND_LABELS[backend.kind]}`) : 'Remote backend'}
        </Text>
      </View>
      <View style={styles.row}>
        {friendly && chatModel ? (
          <View style={styles.modelWithBrand}>
            {brandOfModel(chatModel) && <BrandIcon brand={brandOfModel(chatModel)!} size={18} />}
            <Text numberOfLines={1} style={[styles.model, { color: colors.text }]}>
              {friendlyModelName(chatModel)}
            </Text>
          </View>
        ) : (
          <Text numberOfLines={1} style={[styles.model, { color: colors.text }]}>
            {chatModel}
          </Text>
        )}
        <Feather name="lock" size={16} color={colors.textTertiary} />
      </View>
        <Text style={[styles.note, { color: colors.textTertiary }]}>
          This bridge keeps a chat on the model it started with. Update the bridge on the host to switch models
          within a chat, or start a new chat to use another.
        </Text>
      {files}
    </>
  ) : undefined;

  /** Under the models, for a chat that has started on a bridge. */
  const footer: ReactNode =
    remoteStarted && files ? (
      <>
        <Text style={[styles.note, { color: colors.textTertiary }]}>
          {backend?.modelSwitching === 'any'
            ? 'A remote chat keeps its backend; a new model applies from the next message. Start a new chat to use another backend.'
            : 'This bridge keeps a chat on the provider it started with; a new model applies from the next message. Update the bridge on the host to switch providers.'}
        </Text>
        {files}
      </>
    ) : undefined;

  const manage = {
    label: run ? 'Manage devices' : remote ? 'Manage backend' : 'Manage models',
    onPress: () => {
      onClose();
      router.push(run ? '/settings/devices' : remote && backend ? { pathname: '/settings/backend', params: { id: backend.id } } : '/settings/providers');
    },
  };

  return { ...model, title: remoteLocked ? 'This chat' : 'Models', places: canSwitch ? places : undefined, empty, locked, footer, manage };
}

/** The models on a desktop: a dialog in the middle of the window, with where to run beside them. */
function ModelWindow(props: Props) {
  const [query, setQuery] = useState('');
  const { title, places, sections, totalModels, empty, locked, footer, manage } = usePicker(props, query);
  return (
    <ModelDialog
      title={title}
      places={places}
      sections={sections}
      query={query}
      onQuery={totalModels > 8 ? setQuery : undefined}
      empty={empty}
      locked={locked}
      footer={footer}
      manage={manage}
      onClose={props.onClose}
    />
  );
}

function ModelSheet(props: Props) {
  const { visible, onClose } = props;
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const [query, setQuery] = useState('');
  // Whether it rests full screen. It only sets how much of the list sits off the bottom, so it
  // changes once the sheet settles rather than on every frame of a drag.
  // Whether the rows show arrows that move them, in place of picking one.
  const [reordering, setReordering] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [footerHeight, setFooterHeight] = useState(0);
  // Stays mounted through the exit animation; the search clears as it opens rather than as it
  // closes, so the list doesn't change under the sliding sheet.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) {
    setMounted(true);
    setQuery('');
    setReordering(false);
    setExpanded(false);
  }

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

  const { title, places, sections, totalModels, empty, locked, footer, manage } = usePicker(props, query);
  const movable = sections.filter((s) => s.moveTo);
  const canReorder = movable.length > 1 || sections.some((s) => s.data.length > 1 && s.data[0].moveTo);

  // What of the list sits behind the bottom bar or off the bottom of the screen, so its last rows
  // can still scroll into view.
  const hiddenBottom = footerHeight + (expanded ? 0 : full - mid);

  // A narrow desktop window shows this sheet too, where the arrows and Enter pick from it.
  const items = useMemo(() => sections.flatMap((s) => s.data), [sections]);
  const starts = new Map(sections.map((s, i) => [s.key, sections.slice(0, i).reduce((n, o) => n + o.data.length, 0)]));
  const list = useRef<SectionList<Choice, ModelSection>>(null);
  const listBox = useRef<ComponentRef<typeof View>>(null);
  const choose = (item: Choice) => {
    item.onPress();
    onClose();
  };
  const { marked, rowProps } = useChoiceKeys({
    active: visible && mounted && !locked && !reordering,
    items,
    onPick: choose,
    query,
    scroller: list as RefObject<{ getScrollableNode?: () => unknown } | null>,
    container: listBox,
    hiddenBottom,
  });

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
            { height: full, backgroundColor: colors.background, borderColor: colors.border },
            sheetStyle,
          ]}
        >
          {/* The handle: drag to resize or close, tap to switch between the two sizes. */}
          <GestureDetector gesture={Gesture.Exclusive(pan, tap)}>
            <View
              style={styles.handle}
              accessible
              accessibilityRole="button"
              accessibilityLabel={title}
              accessibilityHint="Drag to resize or close"
              accessibilityActions={[{ name: 'activate', label: 'Resize' }, { name: 'escape', label: 'Close' }]}
              onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'escape' ? onClose() : resize())}
            >
              <View style={[styles.grabber, { backgroundColor: colors.border }]} />
              <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
            </View>
          </GestureDetector>

          {places && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.backends} style={styles.backendsRow}>
              {places.map(
                (b) => {
                  const { on } = b;
                  return (
                    <Pressable
                      key={b.id}
                      onPress={() => {
                        setQuery('');
                        setReordering(false);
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

          {locked ? (
            <ScrollView style={styles.list} contentContainerStyle={{ paddingBottom: hiddenBottom }}>
              {locked}
            </ScrollView>
          ) : (
            <View ref={listBox} style={styles.fill}>
              {totalModels > 8 && !reordering && (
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

              <SectionList<Choice, ModelSection>
                ref={list}
                sections={sections}
                extraData={marked}
                // The keys can only move to rows that are there, so a desktop draws them all.
                initialNumToRender={Platform.OS === 'web' ? items.length + sections.length * 2 : undefined}
                keyExtractor={(item) => item.key}
                keyboardShouldPersistTaps="handled"
                stickySectionHeadersEnabled={false}
                style={styles.list}
                contentContainerStyle={{ paddingBottom: hiddenBottom }}
                renderSectionHeader={({ section }) => (
                  <SheetHeading section={section} movable={movable} reordering={reordering} />
                )}
                renderItem={({ item, index, section }) => (
                  <View {...rowProps((starts.get(section.key) ?? 0) + index)} style={styles.rowLine}>
                    <Pressable
                      onPress={() => choose(item)}
                      disabled={reordering}
                      style={({ pressed }) => [styles.row, styles.fill, reordering ? styles.rowReordering : item.favoriteKey && styles.rowStarred, (pressed || marked === (starts.get(section.key) ?? 0) + index) && { backgroundColor: colors.surface }]}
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
                      {reordering
                        ? item.moveTo && (
                            <MoveArrows name={item.display} index={index} count={section.data.length} onMove={(to) => item.moveTo?.(section.data[to])} />
                          )
                        : (
                            <View style={styles.rowEnd}>
                              {!!item.from && (
                                <Text numberOfLines={1} style={[styles.from, { color: colors.textTertiary }]}>
                                  {item.from}
                                </Text>
                              )}
                              {item.selected && <Feather name="check" size={18} color={colors.text} />}
                            </View>
                          )}
                    </Pressable>
                    {item.favoriteKey && !reordering && (
                      <Pressable
                        onPress={() => useSettings.getState().setFavoriteModel(item.favoriteKey!, !item.favorite)}
                        accessibilityRole="button"
                        accessibilityLabel={item.favorite ? `Remove ${item.display} from Favorites` : `Add ${item.display} to Favorites`}
                        style={({ pressed }) => [styles.star, pressed && { opacity: 0.5 }]}
                      >
                        <MaterialCommunityIcons name={item.favorite ? 'star' : 'star-outline'} size={20} color={item.favorite ? colors.text : colors.textTertiary} />
                      </Pressable>
                    )}
                  </View>
                )}
                ListEmptyComponent={
                  <Text style={[styles.empty, { color: colors.textSecondary }]}>
                    {empty}
                  </Text>
                }
                ListFooterComponent={<>{footer}</>}
              />
            </View>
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
          <Pressable onPress={manage.onPress} accessibilityRole="button" style={({ pressed }) => [styles.manage, pressed && { opacity: 0.6 }]}>
            <Feather name="settings" size={18} color={colors.text} />
            <Text style={[styles.model, { color: colors.text }]}>{manage.label}</Text>
          </Pressable>
          {(canReorder || reordering) && (
            <Pressable
              onPress={() => {
                setQuery('');
                setReordering(!reordering);
              }}
              accessibilityRole="button"
              style={({ pressed }) => [styles.reorder, pressed && { opacity: 0.6 }]}
            >
              <Text style={[styles.model, { color: reordering ? colors.link : colors.textSecondary }]}>{reordering ? 'Done' : 'Reorder'}</Text>
            </Pressable>
          )}
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** A provider's name in the sheet and, for a subscription, its plan and what's left of it. */
function SheetHeading({ section, movable, reordering }: { section: ModelSection; movable: ModelSection[]; reordering: boolean }) {
  const { colors } = useTheme();
  const sub = section.subscriptionEndpoint;
  const quota = useSectionUsage(section);
  return (
    <View>
      <View style={styles.sectionRow}>
        {section.brand && <BrandIcon brand={section.brand} size={14} />}
        <Text numberOfLines={1} style={[styles.section, styles.sectionTitle, { color: colors.textTertiary }]}>
          {section.title}
        </Text>
        {!!quota?.plan && (
          <View style={[styles.planBadge, { backgroundColor: colors.surface }]}>
            <Text style={[styles.planText, { color: colors.textSecondary }]}>{quota.plan}</Text>
          </View>
        )}
        {quota && !reordering && (
          <Pressable
            onPress={quota.refresh}
            disabled={quota.loading}
            hitSlop={10}
            accessibilityLabel={`Refresh ${quota.name} usage`}
            style={({ pressed }) => [styles.sectionRefresh, pressed && { opacity: 0.5 }]}
          >
            {quota.loading ? (
              <ActivityIndicator size="small" color={colors.textTertiary} />
            ) : (
              <Feather name="refresh-cw" size={13} color={colors.textTertiary} />
            )}
          </Pressable>
        )}
        {reordering && section.moveTo && (
          <MoveArrows
            name={section.title}
            index={movable.indexOf(section)}
            count={movable.length}
            onMove={(to) => section.moveTo?.(movable[to].key)}
          />
        )}
      </View>
      {sub && <AccountChips endpoint={sub} />}
      {quota && <QuotaLines usage={quota.usage} loading={quota.loading} />}
    </View>
  );
}

/** Up and down buttons for a row or a provider while the sheet is being reordered. */
function MoveArrows({ name, index, count, onMove }: { name: string; index: number; count: number; onMove: (to: number) => void }) {
  const { colors } = useTheme();
  return (
    <View style={styles.arrows}>
      {([['up', index - 1], ['down', index + 1]] as const).map(([way, to]) => {
        const off = to < 0 || to >= count;
        return (
          <Pressable
            key={way}
            onPress={() => onMove(to)}
            disabled={off}
            accessibilityRole="button"
            accessibilityState={{ disabled: off }}
            accessibilityLabel={`Move ${name} ${way}`}
            style={({ pressed }) => [styles.arrow, off && { opacity: 0.3 }, pressed && { backgroundColor: colors.surface }]}
          >
            <Feather name={`arrow-${way}`} size={18} color={colors.textSecondary} />
          </Pressable>
        );
      })}
    </View>
  );
}

const SHEET_RADIUS = Platform.OS === 'ios' ? 36 : 24;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: SHEET_RADIUS,
    borderTopRightRadius: SHEET_RADIUS,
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
  rowEnd: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 'auto', flexShrink: 0 },
  from: { fontSize: 13, maxWidth: 110 },
  rowLine: { flexDirection: 'row' },
  rowStarred: { paddingRight: 4 },
  star: { width: 52, alignItems: 'center', justifyContent: 'center' },
  rowReordering: { paddingVertical: 2, minHeight: 48 },
  arrows: { flexDirection: 'row', marginLeft: 'auto', marginRight: -10 },
  arrow: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  model: { fontSize: 16, flexShrink: 1 },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 20 },
  empty: { textAlign: 'center', padding: 24, fontSize: 15 },
  footer: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  reorder: { justifyContent: 'center', paddingHorizontal: 20 },
  manage: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 16 },
});
