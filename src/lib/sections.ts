import { usePathname, type Href } from 'expo-router';
import { useCallback } from 'react';
import type { ComponentProps } from 'react';
import type MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { LineIconName } from '@/components/LineIcon';
import { useOpenSection, useWideLayout } from '@/lib/layout';
import type { FeatureId, TabId } from '@/lib/navLayout';
import { useAgent } from '@/store/agent';
import { useChats } from '@/store/chats';
import { mainView, useUI } from '@/store/ui';

export type SectionInfo = {
  label: string;
  /** What it's for, on a desktop's More page. */
  detail: string;
  href: Href;
  /** Its line icon in the sidebar and on the bar; none for the ones with a mark of their own. */
  icon?: LineIconName;
  /** Its coloured icon on the More page, and the colour. */
  tile?: ComponentProps<typeof MaterialCommunityIcons>['name'];
  tint: string;
};

export const SECTIONS: Record<TabId, SectionInfo> = {
  home: { label: 'Home', detail: 'Your chat', href: '/', icon: 'home', tint: '#3C6CF0' },
  agent: { label: 'Agent', detail: 'One lasting chat that keeps an eye on things', href: '/agent', tint: '#6C8CFF' },
  projects: { label: 'Projects', detail: 'Related chats, files and instructions together', href: '/projects', icon: 'folder', tile: 'folder', tint: '#F5A623' },
  schedules: { label: 'Schedules', detail: 'Tasks that run on their own at set times', href: '/schedules', icon: 'clock', tile: 'clock', tint: '#8B5CF6' },
  workflows: { label: 'Workflows', detail: 'Saved multi-step tasks and their runs', href: '/workflows', icon: 'sitemap', tile: 'sitemap', tint: '#F97345' },
  library: { label: 'Library', detail: 'Files you upload and files agents make', href: '/library', icon: 'images', tile: 'image-multiple', tint: '#2BA4EE' },
  skills: { label: 'Skills', detail: 'Instructions agents load for a kind of task', href: '/skills', icon: 'book-open', tile: 'book-open-page-variant', tint: '#E0B01E' },
  plugins: { label: 'Plugins', detail: 'Connect your apps so agents can use them', href: '/plugins', icon: 'plug', tile: 'power-plug', tint: '#14B8A6' },
  usage: { label: 'Usage', detail: 'Tokens and models over time', href: '/usage', icon: 'bar-chart-2', tile: 'chart-box', tint: '#EC5F9B' },
  more: { label: 'More', detail: 'Everything else', href: '/more', tint: '#8E8E8E' },
};

/** The stack's screens that can be tabs, by route name. */
export const TAB_ROUTES: Partial<Record<string, TabId>> = {
  '(drawer)': 'home',
  more: 'more',
  'agent/index': 'agent',
  'projects/index': 'projects',
  'schedules/index': 'schedules',
  'workflows/index': 'workflows',
  'library/index': 'library',
  'skills/index': 'skills',
  'plugins/index': 'plugins',
  usage: 'usage',
};

/** Screens that show for a moment on the way to another, or in a window of their own: no tab bar. */
const BARE_ROUTES = ['pair', 'overlay', 'oauth/[provider]', 'oauth2redirect'];
export const hasTabBar = (name: string) => !BARE_ROUTES.includes(name);

/**
 * The tab a screen's bar marks as open: its own, or for a page inside a section (a project's chat)
 * that section's. One without a tab is found through More, as Settings is.
 */
export function tabOfRoute(name: string, tabs: readonly TabId[]): TabId {
  // A chat's files and subagents.
  if (name === '(drawer)' || name.startsWith('chats/')) return 'home';
  const section = name.split('/')[0];
  return tabs.find((id) => id === section) ?? 'more';
}

const BY_PATH = Object.fromEntries(Object.entries(SECTIONS).map(([id, s]) => [s.href as string, id as TabId])) as Partial<Record<string, TabId>>;
export const sectionAt = (path: string): TabId | undefined => BY_PATH[path];

/**
 * Whether a screen is opened as a tab: right over the chat, as a tab press puts it. Deeper in, over
 * the More page or Settings, it's a page to go back from. One built ahead of time (see TabPreload)
 * waits after the open ones, to be opened as a tab.
 */
export function isTabRoot(routes: readonly { key: string; isPreloaded?: boolean }[], key: string | undefined) {
  const at = routes.findIndex((r) => r.key === key);
  return at <= 1 || !!routes[at].isPreloaded;
}

const isAgentChat = (id: string | null) => !!id && !!useChats.getState().conversations[id]?.agent;

/** The agent's own chat, once it has one: its tab opens that, on the chat's screen, rather than its page. */
export function agentThread(): string | undefined {
  const id = Object.values(useAgent.getState().agents)[0]?.state.threadId;
  return id && useChats.getState().conversations[id] ? id : undefined;
}

/** The tab whose screen a tab opens: Home's for the agent's chat, otherwise its own. */
export const pageOfTab = (id: TabId): TabId => (id === 'agent' && agentThread() ? 'home' : id);

/** Whether the main chat screen has one of the agent's chats on it, in front or not. */
export function useAgentOnMain(): boolean {
  const main = useUI((s) => mainView(s).currentId);
  return useChats((s) => !!main && !!s.conversations[main]?.agent);
}

/** The section on screen. The agent's chat shows on the main chat screen, but it's the Agent's. */
export function useActiveSection(): TabId | undefined {
  const id = sectionAt(usePathname());
  const agents = useAgentOnMain();
  return id === 'home' && agents ? 'agent' : id;
}

/** The chat that was on Home before the agent's took the screen, for the way back. */
let homeChat: string | null = null;

/** Shows a chat on the main chat screen, once the pages over it are being dismissed. */
export function showOnMain(id: string) {
  const shown = mainView(useUI.getState()).currentId;
  if (isAgentChat(id) && !isAgentChat(shown)) homeChat = shown;
  useUI.getState().openMain(id);
}

/** Opens a section as its tab or sidebar row does: right over the chat, in place of any other. */
export function useOpenTab() {
  const openSection = useOpenSection();
  const wide = useWideLayout();
  return useCallback(
    (id: TabId) => {
      const shown = mainView(useUI.getState()).currentId;
      if (id === 'home') {
        openSection('/', { resetChat: true });
        if (!isAgentChat(shown)) return;
        useUI.getState().openMain(homeChat && useChats.getState().conversations[homeChat] ? homeChat : null);
        // Going back to a new chat isn't starting one: the keyboard stays down.
        useUI.setState({ focusNewChat: false });
        return;
      }
      if (id === 'agent') {
        // The agent's chat, or its page while there's none.
        const thread = agentThread();
        if (thread) {
          openSection('/', { resetChat: true });
          showOnMain(thread);
          return;
        }
      }
      // A desktop's chat stays open under its sections, a project's one too.
      openSection(SECTIONS[id].href, { resetChat: !wide });
    },
    [openSection, wide]
  );
}

export type { FeatureId, TabId };
