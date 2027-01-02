import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router } from 'expo-router';
import { createContext, memo, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePlaces } from '@/lib/devices/listing';
import { useSyncing } from '@/lib/devices/sync';
import { floatingGap, useOpenSection } from '@/lib/layout';
import { FEATURE_IDS, isFeature, type FeatureId, type TabId } from '@/lib/navLayout';
import { SECTIONS, useActiveSection, useOpenTab } from '@/lib/sections';
import { useTheme } from '@/lib/theme';
import {
  hydrateChats,
  messageText,
  unloadedSummary,
  useChats,
  useChatList,
  type Conversation,
  type Message,
} from '@/store/chats';
import type { PairedDevice } from '@/store/devices';
import { useNav } from '@/store/nav';
import { useProjects, type Project } from '@/store/projects';
import { useSchedules, type Schedule } from '@/store/schedules';
import { useSettings } from '@/store/settings';
import { mainView, useUI } from '@/store/ui';
import { DragCard, dropProps, isDragging, LOOSE, useChatDrag } from './ChatDrag';
import { deviceIcon, useChatMenu } from './ChatMenu';
import { ChatRowStatus, chatRowLabel, chatRowStatus } from '@/components/ChatRowStatus';
import type { MenuAnchor } from './ContextMenu';
import { DrawerBackdrop } from './DrawerBackdrop';
import { ItemSync } from '@/components/ItemSync';
import { onRightClick, usePinMenu } from './PinMenu';
import { SectionBadge, SectionIcon } from './SectionIcon';
import { SyncIcon } from './SyncIcon';
import { openProjectChat, useProjectMenu } from './ProjectMenu';
import { nextOf, statusOf, useMinute } from './ScheduleActions';
import { SidebarBar } from './SidebarBar';

/** The iPhone's own layout, over the blurred chat: New chat, search and settings float at the bottom. */
const IOS = Platform.OS === 'ios';
const DAY = 24 * 60 * 60 * 1000;

type Item =
  | {
      kind: 'project';
      project: Project;
      expanded?: boolean;
      /** On a desktop, the chats listed under it while it's expanded, and how many it has in all. */
      chats?: Conversation[];
      count?: number;
    }
  | { kind: 'chat'; chat: Conversation }
  | { kind: 'schedule'; schedule: Schedule }
  /** The desktop Schedules section's last row: to the Schedules page. */
  | { kind: 'schedules'; count: number };
type Section = { title: string; data: Item[]; projects?: boolean; recents?: boolean; pinned?: boolean; schedules?: boolean };

const chatItem = (chat: Conversation): Item => ({ kind: 'chat', chat });

/** How many of an expanded project's chats the desktop panel lists under it. */
const PROJECT_CHATS_SHOWN = 5;

const itemKey = (item: Item) =>
  item.kind === 'project' ? `p:${item.project.id}` : item.kind === 'schedule' ? `s:${item.schedule.id}` : item.kind === 'schedules' ? 's:all' : item.chat.id;

/** Where a click landed, for a popup menu opened from a button. */
const anchorOf = (e: GestureResponderEvent): MenuAnchor => ({ x: e.nativeEvent.pageX, y: e.nativeEvent.pageY });

// Each message's text in lower case, for search: worked out once per message, not per keystroke.
const lowered = new WeakMap<Message, string>();

function lowerText(m: Message) {
  let text = lowered.get(m);
  if (text === undefined) lowered.set(m, (text = messageText(m).toLowerCase()));
  return text;
}

function openChat(id: string | null) {
  // A project's chats open over its page, with a back button to it.
  const projectId = id ? useChats.getState().conversations[id]?.projectId : undefined;
  if (id && projectId) openProjectChat(projectId, id);
  // Not `open`: the project screens being dismissed would put back the chat from before them.
  else useUI.getState().openMain(id);
}

let opening: number | undefined;
/**
 * Runs `fn` two frames from now. Reading and laying out a chat takes long enough to hold up the
 * drawer's closing if both start together; this way it's already moving. Only the last one asked
 * for runs.
 */
function afterDrawerStarts(fn: () => void) {
  if (opening !== undefined) cancelAnimationFrame(opening);
  opening = requestAnimationFrame(() => {
    opening = requestAnimationFrame(() => {
      opening = undefined;
      fn();
    });
  });
}

function groupByDate(conversations: Conversation[]): Section[] {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const buckets: { title: string; after: number }[] = [
    { title: 'Today', after: startOfToday },
    { title: 'Yesterday', after: startOfToday - DAY },
    { title: 'Previous 7 days', after: startOfToday - 7 * DAY },
    { title: 'Previous 30 days', after: startOfToday - 30 * DAY },
    { title: 'Older', after: -Infinity },
  ];
  const sections = buckets.map((b) => ({ title: b.title, data: [] as Item[] }));
  for (const c of conversations) {
    sections[buckets.findIndex((b) => c.updatedAt >= b.after)].data.push(chatItem(c));
  }
  return sections.filter((s) => s.data.length);
}

type Props = {
  /** In the desktop app's section panel, with links to other pages. */
  desktop?: boolean;
};

export function Sidebar({ desktop = false }: Props) {
  const openSection = useOpenSection();
  const { colors } = useTheme();
  const safeInsets = useSafeAreaInsets();
  const insets = desktop ? { top: 0, bottom: 0 } : safeInsets;
  const closeDrawer = useCallback(() => {
    if (!desktop) useUI.getState().setDrawerOpen(false);
  }, [desktop]);
  const conversations = useChatList();
  const projects = useProjects((s) => s.projects);
  const showArchived = useSettings((s) => s.showArchived);
  const { hostOf, awayOf, listed: hasSomething } = usePlaces();
  const projectsFolded = useUI((s) => s.projectsFolded);
  const recentsFolded = useUI((s) => s.recentsFolded);
  const schedulesFolded = useUI((s) => s.schedulesFolded);
  const schedules = useSchedules((s) => s.schedules);
  const expandedProjects = useUI((s) => s.expandedProjects);
  const { show: showProjectMenu, menu: projectMenu } = useProjectMenu({
    // On a desktop a project's new chat opens over the chat, not over whatever page is open.
    onNewChat: desktop ? () => openSection('/', { resetChat: true }) : closeDrawer,
    onNavigate: closeDrawer,
  });
  const { show: showChatMenu, menu: chatMenu } = useChatMenu();
  // On a desktop, chats drag into projects and out of them.
  const { drag, begin: beginDrag } = useChatDrag();
  const draggedId = drag?.chat.id;
  const dropProjectId = drag?.target?.projectId;
  const { width: screenWidth } = useWindowDimensions();
  const ios = IOS && !desktop;
  const iosWidth = Math.min(screenWidth * 0.84, 380);
  const [query, setQuery] = useState('');
  // The More page's search box opens the sidebar and types here, once it has slid in.
  const searchInput = useRef<ComponentRef<typeof TextInput>>(null);
  const searchAsked = useUI((s) => s.searchAsked);
  const answered = useRef(searchAsked);
  useEffect(() => {
    if (desktop || answered.current === searchAsked) return;
    answered.current = searchAsked;
    const t = setTimeout(() => searchInput.current?.focus(), 300);
    return () => clearTimeout(t);
  }, [desktop, searchAsked]);
  // Looking through every chat trails the typing rather than holding up each keystroke.
  const searched = useDeferredValue(query);
  const searching = !!searched.trim();
  // Search results show even with Recents folded away.
  const recentsShut = recentsFolded && !searching;
  // Searching reads the chats not loaded yet in the background; matches in them come in as they're read.
  const [chatsRead, setChatsRead] = useState(0);
  useEffect(() => {
    if (!searching) return;
    return hydrateChats({ onProgress: () => setChatsRead((n) => n + 1) });
  }, [searching]);

  const sections = useMemo((): Section[] => {
    const q = searched.trim().toLowerCase();
    const matches = (c: Conversation) =>
      !q || c.title.toLowerCase().includes(q) || (!unloadedSummary(c) && c.messages.some((m) => lowerText(m).includes(q)));
    const shown = Object.values(conversations)
      // The always-on agent's chats have a row of their own above, and its runs are listed on its page.
      .filter((c) => !c.agent && hasSomething(c) && (showArchived || !c.archivedAt))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const chats = q ? shown.filter(matches) : shown;
    const projectMatches = (p: Project) => !q || p.name.toLowerCase().includes(q);

    // Pinned projects and chats come first, in the order they were pinned, wherever the chats live
    // (pinned chats are listed again below, with the rest).
    // A desktop lists every project in its own section instead, pinned ones at the top.
    const pinned: { at: number; item: Item }[] = [
      ...(desktop ? [] : Object.values(projects))
        .filter((p) => p.pinnedAt && projectMatches(p))
        .map((p) => ({ at: p.pinnedAt!, item: { kind: 'project' as const, project: p } })),
      ...chats.filter((c) => c.pinnedAt && !c.archivedAt).map((c) => ({ at: c.pinnedAt!, item: chatItem(c) })),
    ].sort((a, b) => a.at - b.at);

    let projectSection: Section[] = [];
    if (desktop) {
      // Each project's chats, newest first; its activity is its latest chat, or its own last edit.
      const inProject = new Map<string, Conversation[]>();
      for (const c of shown) {
        if (!c.projectId) continue;
        const group = inProject.get(c.projectId);
        if (group) group.push(c);
        else inProject.set(c.projectId, [c]);
      }
      const activity = (p: Project) => Math.max(p.updatedAt, inProject.get(p.id)?.[0]?.updatedAt ?? 0);
      const list = Object.values(projects)
        .filter(projectMatches)
        .sort((a, b) => (a.pinnedAt ?? Infinity) - (b.pinnedAt ?? Infinity) || activity(b) - activity(a));
      // Listed while folded too, hidden, so the section can slide shut and open again.
      const data: Item[] = [];
      for (const p of list) {
        // Its chats go with it whether it's expanded or not, so they can slide shut as well as open.
        const its = inProject.get(p.id) ?? [];
        data.push({
          kind: 'project',
          project: p,
          expanded: !!expandedProjects[p.id],
          chats: its.slice(0, PROJECT_CHATS_SHOWN),
          count: its.length,
        });
      }
      // While searching, only when a project's name matches.
      if (!q || list.length) projectSection = [{ title: 'Projects', data, projects: true }];
    }

    // Include matching schedules in desktop search, soonest first.
    let scheduleSection: Section[] = [];
    if (desktop && q) {
      const all = Object.values(schedules);
      const list = all
        .filter((s) => s.title.toLowerCase().includes(q))
        .sort((a, b) => (nextOf(a) ?? Infinity) - (nextOf(b) ?? Infinity) || a.title.localeCompare(b.title));
      const data: Item[] = [...list.map((schedule): Item => ({ kind: 'schedule', schedule })), { kind: 'schedules', count: all.length }];
      if (list.length) scheduleSection = [{ title: 'Schedules', data, schedules: true }];
    }

    // Pinned chats are listed with the rest too. On a desktop a project's chats are listed under it,
    // and here only when searched for; on a phone, which lists no projects' chats, they're here as well.
    const listed = (c: Conversation) => !desktop || !c.projectId || !!q;
    const recent = chats.filter((c) => !c.archivedAt && listed(c));
    return [
      ...(pinned.length ? [{ title: 'Pinned', data: pinned.map((p) => p.item), pinned: true }] : []),
      ...projectSection,
      ...scheduleSection,
      // A desktop lists them newest first under one heading, which folds away; a phone groups them by date.
      ...(desktop
        ? recent.length
          ? [{ title: 'Recents', data: recent.map(chatItem), recents: true }]
          : []
        : groupByDate(recent)),
      ...(showArchived
        ? [{ title: 'Archived', data: chats.filter((c) => c.archivedAt && listed(c)).map(chatItem) }]
        : []
      ).filter((s) => s.data.length),
    ];
    // Again as chats are read (chatsRead): their messages can match now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations, projects, schedules, searched, showArchived, chatsRead, desktop, expandedProjects, hasSomething]);
  const hasChats = sections.some((s) => !s.projects && !s.schedules);

  const select = useCallback(
    (id: string | null) => {
      closeDrawer();
      const show = () => {
        // The chat may be under a page opened from the sidebar or the tab bar: back to it first.
        openSection('/', { resetChat: true });
        openChat(id);
      };
      if (!desktop) return afterDrawerStarts(show);
      show();
    },
    [closeDrawer, desktop, openSection]
  );

  const goTo = useCallback(
    (
      href:
        | '/schedules'
        | '/schedules/edit'
        | { pathname: '/schedules/[id]'; params: { id: string } }
        | { pathname: '/projects/[id]'; params: { id: string } }
        | '/projects/edit'
        | '/settings'
        | '/settings/devices'
    ) => {
      closeDrawer();
      if (desktop) openSection(href);
      else router.push(href);
    },
    [closeDrawer, desktop, openSection]
  );

  const { show: showPinMenu, menu: pinMenu } = usePinMenu();

  const openProject = useCallback(
    (p: Project) => {
      // Opening a project on a desktop also lists its chats under it.
      if (desktop) useUI.getState().setProjectExpanded(p.id, true);
      goTo({ pathname: '/projects/[id]', params: { id: p.id } });
    },
    [desktop, goTo]
  );

  // A desktop project row's new-chat button: over the chat, not whatever page is open, as from its menu.
  const newProjectChat = useCallback((p: Project) => {
    openSection('/', { resetChat: true });
    useUI.getState().setProjectExpanded(p.id, true);
    openProjectChat(p.id, null);
  }, [openSection]);

  const renderItem = useCallback(
    ({ item, section }: { item: Item; section: Section }) => {
      const chatRow = (c: Conversation, nested: boolean) => (
        <ListedChat
          key={c.id}
          chat={c}
          // Under its project already, it needn't say which project it's in.
          projectName={nested || !c.projectId ? undefined : projects[c.projectId]?.name}
          desktop={desktop}
          nested={nested}
          away={!!awayOf(c.projectId)}
          // A chat listed under a project takes drops into that project; pinned ones take none.
          drop={nested ? c.projectId : section.pinned ? '' : undefined}
          dragged={c.id === draggedId}
          onPress={select}
          onMenu={showChatMenu}
          onDragStart={desktop ? beginDrag : undefined}
        />
      );
      if (item.kind === 'schedule') {
        return (
          <Collapse open={!schedulesFolded}>
            <ScheduleRow schedule={item.schedule} onPress={(s) => goTo({ pathname: '/schedules/[id]', params: { id: s.id } })} />
          </Collapse>
        );
      }
      if (item.kind === 'schedules') {
        return (
          <Collapse open={!schedulesFolded}>
            <PanelButton
              icon={item.count ? 'list' : 'plus'}
              label={item.count ? 'All schedules' : 'Schedule a task'}
              muted
              onPress={() => goTo(item.count ? '/schedules' : '/schedules/edit')}
            />
          </Collapse>
        );
      }
      if (item.kind === 'project') {
        if (desktop) {
          const p = item.project;
          const count = item.count ?? 0;
          return (
            <Collapse open={!projectsFolded}>
              <ProjectRow
                project={p}
                expanded={!!item.expanded}
                host={hostOf(p.id)}
                away={!!awayOf(p.id)}
                dropping={dropProjectId === p.id}
                onPress={openProject}
                onNewChat={newProjectChat}
                onMenu={showProjectMenu}
              />
              <Collapse open={!!item.expanded}>
                {item.chats?.map((c) => chatRow(c, true))}
                {count > PROJECT_CHATS_SHOWN && (
                  <PanelButton
                    icon="more-horizontal"
                    label={`See all ${count} chats`}
                    nested
                    muted
                    drop={p.id}
                    onPress={() => goTo({ pathname: '/projects/[id]', params: { id: p.id } })}
                  />
                )}
              </Collapse>
            </Collapse>
          );
        }
        const p = item.project;
        return (
          <Pressable
            onPress={() => openProject(p)}
            onLongPress={(e) => showProjectMenu(p, anchorOf(e))}
            style={({ pressed }) => [styles.item, styles.row, !!awayOf(p.id) && styles.away, pressed && { backgroundColor: colors.surfaceHover }]}
          >
            <Feather name="folder" size={18} color={colors.textSecondary} />
            <Text numberOfLines={1} style={[styles.itemText, styles.grow, { color: colors.text }]}>
              {p.name}
            </Text>
          </Pressable>
        );
      }
      const row = chatRow(item.chat, false);
      return section.recents ? <Collapse open={!recentsShut}>{row}</Collapse> : row;
    },
    [colors, projects, select, goTo, openProject, newProjectChat, showChatMenu, showProjectMenu, desktop, draggedId, dropProjectId, beginDrag, projectsFolded, schedulesFolded, recentsShut, hostOf, awayOf]
  );

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) =>
      section.projects ? (
        <FoldHeader
          title="Projects"
          folded={projectsFolded}
          onToggle={() => useUI.getState().toggleProjectsFolded()}
          newLabel="New project"
          newIcon="plus"
          onNew={() => goTo('/projects/edit')}
        />
      ) : section.schedules ? (
        <FoldHeader
          title="Schedules"
          folded={schedulesFolded}
          onToggle={() => useUI.getState().toggleSchedulesFolded()}
          newLabel="New schedule"
          newIcon="plus"
          onNew={() => goTo('/schedules/edit')}
        />
      ) : section.recents ? (
        <FoldHeader
          title="Recents"
          folded={recentsShut}
          onToggle={() => useUI.getState().toggleRecentsFolded()}
          newLabel="New chat"
          newIcon="edit"
          onNew={() => select(null)}
          // Like the chats under it, it takes a dragged chat out of its project.
          drop={LOOSE}
        />
      ) : (
        <Text {...(desktop && section.pinned ? dropProps('') : null)} style={[styles.section, { color: colors.textTertiary }, ios && [styles.iosSection, { color: colors.text }]]}>
          {section.title}
        </Text>
      ),
    [colors, projectsFolded, schedulesFolded, recentsShut, goTo, select, desktop, ios]
  );

  return (
    <CurrentChat desktop={desktop}>
      <View style={[styles.container, { backgroundColor: ios ? 'transparent' : colors.sidebar, paddingTop: insets.top + 8 }]}>
        {ios && <DrawerBackdrop side="left" panelWidth={iosWidth} closeLabel="Close sidebar" onClose={closeDrawer} />}
        <View style={ios ? { flex: 1, width: iosWidth } : styles.grow}>
        {desktop && (
          <View style={styles.desktopTop}>
            <Pressable accessibilityRole="button" accessibilityLabel="Collapse sidebar (Ctrl+Shift+S)"
              onPress={useUI.getState().toggleSidebar}
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.desktopIcon, (pressed || hovered) && { backgroundColor: colors.surfaceHover }]}>
              <Feather name="sidebar" size={19} color={colors.textSecondary} />
            </Pressable>
            <Text style={[styles.desktopTitle, styles.grow, { color: colors.text }]}>Chats</Text>
            <Syncing onPress={() => goTo('/settings/devices')} />
            <Pressable
              onPress={() => select(null)}
              hitSlop={8}
              style={({ pressed }) => [styles.desktopIcon, pressed && { backgroundColor: colors.surfaceHover }]}
              accessibilityLabel="New chat"
            >
              <Feather name="edit" size={18} color={colors.text} />
            </Pressable>
          </View>
        )}
        {ios ? (
          <View style={styles.iosTop}>
            <Text accessibilityRole="header" style={[styles.iosTitle, styles.grow, { color: colors.text }]}>Clanker</Text>
            <Syncing onPress={() => goTo('/settings/devices')} />
          </View>
        ) : (
          <View style={styles.top}>
            <View style={[styles.search, { backgroundColor: colors.surface }, desktop && styles.searchDesktop]}>
              <Feather name="search" size={16} color={colors.textTertiary} />
              <TextInput
                ref={searchInput}
                value={query}
                onChangeText={setQuery}
                placeholder="Search"
                placeholderTextColor={colors.textTertiary}
                style={[styles.searchInput, { color: colors.text }, desktop && styles.searchInputDesktop]}
              />
            </View>
            {!desktop && <Syncing onPress={() => goTo('/settings/devices')} />}
            {!desktop && (
              <Pressable onPress={() => select(null)} hitSlop={8} style={styles.newChatIcon} accessibilityLabel="New chat">
                <Feather name="edit" size={20} color={colors.text} />
              </Pressable>
            )}
          </View>
        )}

        {/* Anywhere in the list a project doesn't claim, a dragged chat drops out of its project. */}
        <View style={styles.grow} {...(desktop ? dropProps(LOOSE) : null)}>
          <SectionList
            ListHeaderComponent={<SectionRows desktop={desktop} closeDrawer={closeDrawer} onMenu={showPinMenu} />}
            sections={sections}
            keyExtractor={itemKey}
            stickySectionHeadersEnabled={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={ios ? 'on-drag' : undefined}
            contentContainerStyle={{ paddingBottom: ios ? floatingGap(insets.bottom) + 72 : 12 }}
            renderSectionHeader={renderSectionHeader}
            renderItem={renderItem}
            // Not an empty list's placeholder: the desktop's Projects section is there with no chats yet.
            ListFooterComponent={
              hasChats ? undefined : (
                <Text style={[styles.empty, { color: colors.textTertiary }]}>
                  {query ? 'No chats found' : 'Your chats will appear here'}
                </Text>
              )
            }
          />
        </View>

        {/* On an iPhone these float over the foot of the list, within the thumb's reach. */}
        {ios ? (
          <SidebarBar width={iosWidth} query={query} onQuery={setQuery} searchAsked={searchAsked} onNew={() => select(null)} onSettings={() => goTo('/settings')} />
        ) : (
          <Pressable
            onPress={() => goTo('/settings')}
            style={({ pressed }) => [
              styles.footer,
              { borderTopColor: colors.border, paddingBottom: insets.bottom + 12 },
              pressed && { opacity: 0.6 },
            ]}
          >
            <View style={[styles.avatar, { backgroundColor: colors.surfaceHover }]}>
              <Feather name="settings" size={16} color={colors.text} />
            </View>
            <Text style={[styles.itemText, { color: colors.text, fontWeight: '500' }]}>Settings</Text>
          </Pressable>
        )}
        </View>

        {projectMenu}
        {pinMenu}
        {chatMenu}
        {drag && <DragCard drag={drag} />}
      </View>
    </CurrentChat>
  );
}

/**
 * The chat on screen, for its row alone. The sidebar is mounted under every page, and a long chat
 * list drawn again for each switch of tabs or chats is most of what the switch then waits for.
 */
const CurrentChatContext = createContext<string | null>(null);

function CurrentChat({ desktop, children }: { desktop: boolean; children: ReactNode }) {
  const active = useActiveSection();
  // A phone's sidebar is the main screen's; a desktop's sits beside whatever is open.
  const openId = useUI((s) => (desktop ? s : mainView(s)).currentId);
  // A phone's opens from every tab, and only on Home is that chat the one on screen.
  return <CurrentChatContext.Provider value={desktop || active === 'home' ? openId : null}>{children}</CurrentChatContext.Provider>;
}

function ListedChat(props: Omit<ChatRowProps, 'current'>) {
  return <ChatRow {...props} current={useContext(CurrentChatContext) === props.chat.id} />;
}

/** The sections' rows above the chats. */
function SectionRows({ desktop, closeDrawer, onMenu }: { desktop: boolean; closeDrawer: () => void; onMenu: (id: FeatureId, anchor: MenuAnchor) => void }) {
  const { colors } = useTheme();
  const openTab = useOpenTab();
  const active = useActiveSection();
  const pinned = useNav((s) => s.sidebar);
  // A desktop lists the projects themselves further down. Whatever has no row here is under More.
  const rows: TabId[] = [...(desktop ? [] : (['home'] as const)), ...pinned.filter((id) => !desktop || id !== 'projects'), 'more'];
  const tucked = FEATURE_IDS.filter((id) => !pinned.includes(id));
  return (
    <>
      {rows.map((id) => {
        const feature = isFeature(id) ? id : null;
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityState={{ selected: id === active }}
            onPress={() => {
              closeDrawer();
              if (desktop) openTab(id);
              else if (id !== active) afterDrawerStarts(() => openTab(id));
            }}
            onLongPress={feature && !desktop ? (e) => onMenu(feature, anchorOf(e)) : undefined}
            {...(feature ? onRightClick((anchor) => onMenu(feature, anchor)) : null)}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              styles.item,
              styles.row,
              desktop && styles.itemDesktop,
              IOS && !desktop && styles.iosPage,
              id === active && { backgroundColor: colors.surface },
              (pressed || hovered) && { backgroundColor: colors.surfaceHover },
            ]}
          >
            <SectionIcon id={id} size={desktop ? 16 : IOS ? 23 : 18} color={desktop ? colors.textSecondary : colors.text} />
            <Text style={[styles.itemText, { color: colors.text, fontWeight: '500' }, desktop && { fontSize: 14 }, IOS && !desktop && styles.iosPageText]}>{SECTIONS[id].label}</Text>
            <SectionBadge id={id} hidden={tucked} />
          </Pressable>
        );
      })}
    </>
  );
}

type Hover = { hovered?: boolean; pressed: boolean };

/** Turns while anything is being brought in step with a paired device; leads to Settings → Devices. */
function Syncing({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  if (!useSyncing()) return null;
  return (
    <Pressable onPress={onPress} hitSlop={8} style={styles.desktopIcon} accessibilityRole="button" accessibilityLabel="Syncing. Show devices" {...({ title: 'Syncing' } as object)}>
      <SyncIcon size={16} color={colors.textSecondary} />
    </Pressable>
  );
}

/**
 * Whether the pointer is over a row, its buttons included. Spread `props` on a view around the
 * row: a Pressable's own hover ends as the pointer reaches a Pressable inside it, which would
 * hide the row's buttons before they could be clicked.
 */
function useRowHover() {
  const [hovered, setHovered] = useState(false);
  const props = { onPointerEnter: () => setHovered(true), onPointerLeave: () => setHovered(false) };
  return [hovered, props] as const;
}

/** A small button that shows on a hovered row (a desktop's pin and menu buttons). */
function RowButton({ label, onPress, children }: { label: string; onPress: (e: GestureResponderEvent) => void; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={(e) => {
        // The row behind it shouldn't open the chat too.
        e.stopPropagation?.();
        onPress(e);
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...({ title: label } as object)}
      style={({ hovered, pressed }: Hover) => [styles.rowButton, (hovered || pressed) && { backgroundColor: colors.border }]}
    >
      {children}
    </Pressable>
  );
}

/** How wide a long title's faded ends are. */
const FADE = 28;
// Masks over the title's box: a long one fades at its end, and at both ends while it scrolls.
const fadeEnd = { maskImage: `linear-gradient(to right, #000 calc(100% - ${FADE}px), transparent)` };
const fadeBoth = {
  maskImage: `linear-gradient(to right, transparent, #000 ${FADE / 2}px, #000 calc(100% - ${FADE}px), transparent)`,
};
const withPrefix = (mask: { maskImage: string }) => ({ ...mask, WebkitMaskImage: mask.maskImage }) as unknown as ViewStyle;
const FADE_END = withPrefix(fadeEnd);
const FADE_BOTH = withPrefix(fadeBoth);
/** Keeps the title on one line at its full width, for its box to clip. */
const NO_WRAP = { whiteSpace: 'nowrap' } as unknown as TextStyle;

/**
 * A chat's title on a desktop. One too long for the row fades out at its end rather than ending in
 * an ellipsis, and while `active` (the row is hovered) it scrolls along to show the rest, pauses,
 * and comes back.
 */
function ScrollingTitle({ text, active, style }: { text: string; active: boolean; style: StyleProp<TextStyle> }) {
  const boxRef = useRef<ComponentRef<typeof View>>(null);
  const textRef = useRef<ComponentRef<typeof Text>>(null);
  // Sizes go into a ref, and the title re-renders only when it starts or stops overflowing: a
  // sidebar drag resizes every row's box each frame.
  const sizes = useRef({ box: 0, width: 0 });
  const [overflows, setOverflows] = useState(false);
  const [offset] = useState(() => new Animated.Value(0));
  const scrolling = active && overflows;

  useEffect(() => {
    // On the web (the only place the desktop sidebar runs) these are DOM elements.
    const box = boxRef.current as unknown as Element | null;
    const run = textRef.current as unknown as Element | null;
    if (!box || !run) return;
    const update = () => setOverflows(Math.ceil(sizes.current.width - sizes.current.box) > 0);
    const stopBox = watchWidth(box, (w) => {
      sizes.current.box = w;
      update();
    });
    const stopRun = watchWidth(run, (w) => {
      sizes.current.width = w;
      update();
    });
    return () => {
      stopBox();
      stopRun();
    };
  }, []);

  useEffect(() => {
    if (!scrolling) {
      const back = Animated.timing(offset, { toValue: 0, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: false });
      back.start();
      return () => back.stop();
    }
    // Far enough that the last letters come clear of the fade at the end.
    const travel = Math.max(0, Math.ceil(sizes.current.width - sizes.current.box)) + FADE;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(500),
        Animated.timing(offset, { toValue: -travel, duration: travel * 25, easing: Easing.linear, useNativeDriver: false }),
        Animated.delay(1200),
        Animated.timing(offset, { toValue: 0, duration: 400, easing: Easing.inOut(Easing.quad), useNativeDriver: false }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [scrolling, offset]);

  return (
    <View ref={boxRef} style={[styles.titleBox, overflows && (scrolling ? FADE_BOTH : FADE_END)]}>
      <Animated.View style={[styles.titleRun, { transform: [{ translateX: offset }] }]}>
        <Text ref={textRef} style={[style, NO_WRAP]}>
          {text}
        </Text>
      </Animated.View>
    </View>
  );
}

/**
 * Calls `onWidth` with an element's width whenever it changes, through one observer shared by
 * every title. Unlike onLayout, which react-native-web runs as a separate timer per element that
 * measures by walking the page, this reads the size the browser already has, all in one callback.
 */
function watchWidth(node: Element, onWidth: (width: number) => void) {
  if (typeof ResizeObserver === 'undefined') return () => {};
  widthObserver ??= new ResizeObserver((entries) => {
    for (const e of entries) widthWatchers.get(e.target)?.(e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width);
  });
  widthWatchers.set(node, onWidth);
  widthObserver.observe(node);
  return () => {
    widthObserver?.unobserve(node);
    widthWatchers.delete(node);
  };
}
let widthObserver: ResizeObserver | null = null;
const widthWatchers = new WeakMap<Element, (width: number) => void>();

type ChatRowProps = {
  chat: Conversation;
  /** The project it's in, when that's worth saying. */
  projectName?: string;
  current: boolean;
  desktop: boolean;
  /** Listed under its project in the desktop's Projects section. */
  nested: boolean;
  /** On a computer that can't be reached: only there to read. */
  away: boolean;
  /** What a chat dragged onto it does (see ChatDrag), when not what the list around it says. */
  drop?: string;
  /** Being dragged elsewhere. */
  dragged: boolean;
  onPress: (id: string) => void;
  onMenu: (chat: Conversation, anchor: MenuAnchor) => void;
  /** Lets it be dragged into or out of a project (desktop). */
  onDragStart?: (chat: Conversation, down: PointerEvent) => void;
};

/** A chat in the list. On a desktop, hovering it shows buttons to pin it and open its menu. */
const ChatRow = memo(function ChatRow({
  chat: c,
  projectName,
  current,
  desktop,
  nested,
  away,
  drop,
  dragged,
  onPress,
  onMenu,
  onDragStart,
}: ChatRowProps) {
  const { colors } = useTheme();
  const [hovered, hover] = useRowHover();
  const status = chatRowStatus(c, away);
  const pinned = !!c.pinnedAt;
  return (
    <View
      {...hover}
      {...(drop !== undefined ? dropProps(drop) : null)}
      onPointerDown={onDragStart && ((e) => onDragStart(c, e.nativeEvent as unknown as PointerEvent))}
      style={dragged && styles.dragged}
    >
      <Pressable
        onPress={() => onPress(c.id)}
        onLongPress={(e) => !isDragging() && onMenu(c, anchorOf(e))}
        accessibilityLabel={chatRowLabel(status, c.title, projectName)}
        style={({ pressed }) => [
          styles.item,
          desktop && styles.itemDesktop,
          nested && styles.nested,
          styles.chatRow,
          away && styles.away,
          (current || pressed || (desktop && hovered)) && { backgroundColor: colors.surfaceHover },
        ]}
      >
        <ChatRowStatus status={status} />
        <View style={styles.grow}>
          {desktop ? (
            <ScrollingTitle
              text={c.title}
              active={hovered}
              style={[styles.itemText, styles.itemTextDesktop, nested && styles.itemTextNested, { color: colors.text }]}
            />
          ) : (
            <Text numberOfLines={1} style={[styles.itemText, { color: colors.text }]}>
              {c.title}
            </Text>
          )}
          {projectName && (
            <Text numberOfLines={1} style={[styles.itemProject, { color: colors.textTertiary }]}>
              {projectName}
            </Text>
          )}
        </View>
        <ItemSync compact chatId={c.id} off={c.sync?.off} />
        {desktop && hovered && !away && (
          <View style={styles.rowButtons}>
            <RowButton label={pinned ? 'Unpin' : 'Pin'} onPress={() => useChats.getState().setPinned(c.id, !pinned)}>
              <MaterialCommunityIcons name={pinned ? 'pin-off-outline' : 'pin-outline'} size={16} color={colors.textSecondary} />
            </RowButton>
            <RowButton label="More options" onPress={(e) => onMenu(c, anchorOf(e))}>
              <Feather name="more-horizontal" size={16} color={colors.textSecondary} />
            </RowButton>
          </View>
        )}
      </Pressable>
    </View>
  );
});

type ProjectRowProps = {
  project: Project;
  expanded: boolean;
  /** The paired computer whose folder it's in, and whether that can't be reached. */
  host?: PairedDevice;
  away: boolean;
  /** A chat being dragged would drop into it. */
  dropping: boolean;
  onPress: (project: Project) => void;
  onNewChat: (project: Project) => void;
  onMenu: (project: Project, anchor: MenuAnchor) => void;
};

/**
 * A project in the desktop's Projects section: click it to open it, its folder to list its chats
 * under it or hide them again. Hovering it shows buttons to start a chat in it, pin it and open its menu.
 */
const ProjectRow = memo(function ProjectRow({ project: p, expanded, host, away, dropping, onPress, onNewChat, onMenu }: ProjectRowProps) {
  const { colors } = useTheme();
  const [hovered, hover] = useRowHover();
  const toggle = () => useUI.getState().setProjectExpanded(p.id, !expanded);
  return (
    <View {...hover} {...dropProps(p.id)}>
      <Pressable
        onPress={() => onPress(p)}
        onLongPress={(e) => !isDragging() && onMenu(p, anchorOf(e))}
        style={({ pressed }) => [
          styles.item,
          styles.itemDesktop,
          styles.chatRow,
          away && styles.away,
          (pressed || hovered) && { backgroundColor: colors.surfaceHover },
          // Outlined from inside, so the row keeps its size under the pointer.
          dropping && { backgroundColor: colors.accent + '24', boxShadow: `inset 0 0 0 1px ${colors.accent}` },
        ]}
      >
        <Pressable
          onPress={(e) => {
            e.stopPropagation?.();
            toggle();
          }}
          accessibilityRole="button"
          accessibilityLabel={expanded ? `Hide ${p.name} chats` : `Show ${p.name} chats`}
          accessibilityState={{ expanded }}
          {...({ title: expanded ? 'Hide chats' : 'Show chats' } as object)}
          style={({ hovered: on }: Hover) => [styles.folder, on && { backgroundColor: colors.border }]}
        >
          {hovered ? (
            <View style={[styles.chevron, expanded && styles.chevronDown, !reduceMotion() && TURN]}>
              <Feather name="chevron-right" size={16} color={colors.textSecondary} />
            </View>
          ) : (
            <MaterialCommunityIcons
              name={expanded || dropping ? 'folder-open-outline' : 'folder-outline'}
              size={17}
              color={dropping ? colors.accentText : colors.textSecondary}
            />
          )}
        </Pressable>
        <Text numberOfLines={1} style={[styles.itemText, styles.itemTextDesktop, styles.grow, { color: colors.text }]}>
          {p.name}
        </Text>
        <ItemSync compact projectId={p.id} />
        {host && (
          <View {...({ title: away ? `On ${host.name}, which can’t be reached` : `On ${host.name}` } as object)}>
            <Feather name={deviceIcon(host)} size={13} color={colors.textTertiary} accessibilityLabel={`On ${host.name}`} />
          </View>
        )}
        {hovered && !away ? (
          <View style={styles.rowButtons}>
            <RowButton label="New chat in project" onPress={() => onNewChat(p)}>
              <Feather name="edit" size={15} color={colors.textSecondary} />
            </RowButton>
            <RowButton label={p.pinnedAt ? 'Unpin' : 'Pin'} onPress={() => useProjects.getState().setPinned(p.id, !p.pinnedAt)}>
              <MaterialCommunityIcons name={p.pinnedAt ? 'pin-off-outline' : 'pin-outline'} size={16} color={colors.textSecondary} />
            </RowButton>
            <RowButton label="Project options" onPress={(e) => onMenu(p, anchorOf(e))}>
              <Feather name="more-horizontal" size={16} color={colors.textSecondary} />
            </RowButton>
          </View>
        ) : (
          p.pinnedAt && <MaterialCommunityIcons name="pin-outline" size={14} color={colors.textTertiary} accessibilityLabel="Pinned" />
        )}
      </Pressable>
    </View>
  );
});

/** How long a project's chats take to slide open or shut, and how they ease. */
const EXPAND_MS = 220;
const EXPAND_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
const TURN = {
  transitionProperty: 'transform',
  transitionDuration: `${EXPAND_MS}ms`,
  transitionTimingFunction: EXPAND_EASE,
} as unknown as ViewStyle;
/** Whether the system asks for less motion, in which case they open and shut at once. */
const reduceMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Rows that slide open and shut (a desktop project's chats, or the projects under their heading).
 * Their height eases from where it is to its full height or to nothing, and is left to fit them
 * again once the slide has played, so rows opening inside it aren't cut off. Mounted already open
 * (the app starting, or the list bringing a row back into view), they just show, without sliding.
 */
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const box = useRef<ComponentRef<typeof View>>(null);
  const slide = useRef<Animation | null>(null);
  // Where the last slide headed: open or shut.
  const heading = useRef(open);
  // Kept while sliding shut, until the slide has played.
  const [shown, setShown] = useState(open);
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    // Only a web view slides them (see below); elsewhere they just go.
    if (open || reduceMotion() || Platform.OS !== 'web') setShown(open);
  }
  useLayoutEffect(() => {
    if (heading.current === open) return;
    heading.current = open;
    // A desktop's web view: react-native-web renders a View as an element.
    const el = box.current as unknown as HTMLElement | null;
    if (!el?.animate || reduceMotion()) return;
    // From wherever the last slide had got to, if it's still going.
    const from = slide.current ? el.getBoundingClientRect().height : open ? 0 : el.offsetHeight;
    slide.current?.cancel();
    const to = open ? el.offsetHeight : 0;
    const anim = el.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: EXPAND_MS,
      easing: EXPAND_EASE,
      // Shut stays shut until the rows are gone.
      fill: open ? 'none' : 'forwards',
    });
    slide.current = anim;
    anim.onfinish = () => {
      slide.current = null;
      if (!open) setShown(false);
    };
    return () => {
      anim.onfinish = null;
    };
  }, [open]);
  useEffect(() => () => slide.current?.cancel(), []);
  if (!shown) return null;
  return (
    <View ref={box} aria-hidden={!open} {...({ inert: open ? undefined : true } as object)} style={styles.collapse}>
      {children}
    </View>
  );
}

/**
 * A desktop section's heading (Projects, Recents): click it to fold the section away; its button
 * makes a new project or chat.
 */
function FoldHeader({
  title,
  folded,
  onToggle,
  newLabel,
  newIcon,
  onNew,
  drop = '',
}: {
  title: string;
  folded: boolean;
  onToggle: () => void;
  newLabel: string;
  newIcon: keyof typeof Feather.glyphMap;
  onNew: () => void;
  /** What a chat dragged onto it does (see ChatDrag): nothing, unless said. */
  drop?: string;
}) {
  const { colors } = useTheme();
  const [hovered, hover] = useRowHover();
  return (
    // The plus sits beside the heading's button, not in it: on the web both are <button>s, which
    // can't nest.
    <View {...hover} {...dropProps(drop)} style={styles.foldHeader}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityLabel={`${folded ? 'Show' : 'Hide'} ${title.toLowerCase()}`}
        accessibilityState={{ expanded: !folded }}
        style={styles.projectsToggle}
      >
        <Text style={[styles.sectionText, { color: hovered ? colors.textSecondary : colors.textTertiary }]}>{title}</Text>
        {(hovered || folded) && (
          <View style={[styles.chevron, !folded && styles.chevronDown, !reduceMotion() && TURN]}>
            <Feather name="chevron-right" size={14} color={colors.textTertiary} />
          </View>
        )}
      </Pressable>
      {hovered && (
        <RowButton label={newLabel} onPress={onNew}>
          <Feather name={newIcon} size={newIcon === 'plus' ? 16 : 15} color={colors.textSecondary} />
        </RowButton>
      )}
    </View>
  );
}

/** A schedule in the desktop panel: its name, and when it runs next (or that it's running). */
const ScheduleRow = memo(function ScheduleRow({ schedule: s, onPress }: { schedule: Schedule; onPress: (s: Schedule) => void }) {
  const { colors } = useTheme();
  useMinute();
  const running = s.lastRun?.status === 'running';
  const failed = s.lastRun?.status === 'error';
  const status = statusOf(s);
  return (
    <Pressable
      onPress={() => onPress(s)}
      accessibilityRole="button"
      accessibilityLabel={`${s.title}, ${status}`}
      style={({ pressed, hovered }: Hover) => [
        styles.item,
        styles.itemDesktop,
        styles.chatRow,
        !s.enabled && styles.away,
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <View style={styles.folder}>
        {running ? <ActivityIndicator size="small" color={colors.textSecondary} /> : <Feather name="clock" size={16} color={colors.text} />}
      </View>
      <Text numberOfLines={1} style={[styles.itemTextDesktop, styles.grow, { color: colors.text }]}>
        {s.title}
      </Text>
      <Text numberOfLines={1} style={[styles.scheduleStatus, { color: failed && !running ? colors.danger : colors.textTertiary }]}>
        {running ? 'Running' : s.enabled ? status.replace(/^Next /, '') : 'Paused'}
      </Text>
    </Pressable>
  );
});

/** A plain action row in the desktop panel: a project's See all. */
function PanelButton({
  icon,
  label,
  onPress,
  nested,
  muted,
  drop,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  onPress: () => void;
  nested?: boolean;
  muted?: boolean;
  /** What a chat dragged onto it does (see ChatDrag). */
  drop?: string;
}) {
  const { colors } = useTheme();
  const color = muted ? colors.textSecondary : colors.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      {...(drop !== undefined ? dropProps(drop) : null)}
      style={({ pressed, hovered }: Hover) => [
        styles.item,
        styles.itemDesktop,
        styles.chatRow,
        nested && styles.nested,
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <View style={styles.folder}>
        <Feather name={icon} size={16} color={color} />
      </View>
      <Text numberOfLines={1} style={[styles.itemTextDesktop, nested && styles.itemTextNested, styles.grow, { color }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  iosTop: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 20, paddingRight: 14, marginBottom: 10 },
  iosTitle: { fontSize: 28, fontWeight: '700', letterSpacing: -0.3 },
  iosPage: { gap: 18, paddingVertical: 12, minHeight: 48 },
  iosPageText: { fontSize: 19, fontWeight: '500' },
  iosSection: { fontSize: 15, paddingTop: 26, paddingBottom: 8 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, marginBottom: 8 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 12 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 9 },
  newChatIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  desktopTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, paddingHorizontal: 10, paddingVertical: 10, minHeight: 52 },
  desktopTitle: { fontSize: 20, fontWeight: '600' },
  desktopIcon: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  searchDesktop: { borderRadius: 10 },
  searchInputDesktop: { fontSize: 14, paddingVertical: 7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  chatRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  section: { fontSize: 13, fontWeight: '600', paddingHorizontal: 20, paddingTop: 18, paddingBottom: 6 },
  sectionText: { fontSize: 13, fontWeight: '600' },
  foldHeader: { flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 16, paddingTop: 14, paddingBottom: 2, minHeight: 44 },
  // Takes the heading's width, so clicking anywhere along it folds the section.
  projectsToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'stretch' },
  rowButtons: { flexDirection: 'row', alignItems: 'center', gap: 2, marginVertical: -4, marginRight: -6 },
  rowButton: { width: 26, height: 26, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  chevron: { transform: [{ rotate: '0deg' }] },
  chevronDown: { transform: [{ rotate: '90deg' }] },
  collapse: { overflow: 'hidden' },
  folder: { width: 22, height: 22, borderRadius: 6, alignItems: 'center', justifyContent: 'center', marginLeft: -3 },
  // Under its project, lined up with the project's name.
  nested: { paddingLeft: 41 },
  itemTextNested: { fontSize: 14 },
  titleBox: { overflow: 'hidden' },
  // Its own width, the whole title's, rather than the box's.
  titleRun: { alignSelf: 'flex-start' },
  // 1px less padding than before, given back as margin: rows sit just as far apart, but two
  // highlighted ones (the open chat and a hovered one) keep a 2px gap instead of merging.
  itemDesktop: { paddingVertical: 7 },
  itemTextDesktop: { fontSize: 15 },
  item: { marginHorizontal: 8, marginVertical: 1, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 },
  itemText: { fontSize: 16 },
  itemProject: { fontSize: 13, marginTop: 2 },
  scheduleStatus: { fontSize: 12, flexShrink: 0, maxWidth: 120 },
  grow: { flex: 1 },
  dragged: { opacity: 0.45 },
  away: { opacity: 0.45 },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 14 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  avatar: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
});
