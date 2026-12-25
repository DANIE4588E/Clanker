import { Platform } from 'react-native';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { jsonFileStorage } from '@/lib/storage';
import {
  barFull,
  cleanOrder,
  cleanSidebar,
  cleanTabs,
  DEFAULT_SIDEBAR,
  DEFAULT_TABS,
  FEATURE_IDS,
  move,
  arrangementOf,
  reorder,
  type Arrangement,
  type FeatureId,
  type TabId,
} from '@/lib/navLayout';

interface NavState {
  /** A phone's tab bar, left to right. */
  tabs: TabId[];
  /** The sections with a row in the sidebar, in order. The rest are only on the More page. */
  sidebar: FeatureId[];
  /** Every section in the More page's order, the ones pinned elsewhere included. */
  order: FeatureId[];
  /** Keeps what dragging on a phone came to. */
  arrange: (to: Arrangement) => void;
  /** Puts one before More on the bar, where a new one is least in the way. False when it's full. */
  pinTab: (id: FeatureId) => boolean;
  unpinTab: (id: FeatureId) => void;
  setInSidebar: (id: FeatureId, on: boolean) => void;
}

/**
 * How this device's sidebar and tab bar are laid out. Each device keeps its own, as with the
 * sidebar's width: a phone's bar says nothing about a desktop's sidebar, so it isn't synced.
 * A page in a browser keeps it in the page's storage (store/ui does too), a phone in a file.
 */
export const useNav = create<NavState>()(
  persist(
    (set, get) => ({
      tabs: DEFAULT_TABS,
      sidebar: DEFAULT_SIDEBAR,
      order: [...FEATURE_IDS],
      arrange: ({ tabs, more }) => set((s) => ({ tabs, order: reorder(s.order, more) })),
      pinTab: (id) => {
        const { tabs, order } = get();
        if (barFull(tabs, id)) return false;
        if (tabs.includes(id)) return true;
        const more = tabs.indexOf('more');
        get().arrange(move(arrangementOf(tabs, order), id, { zone: 'tabs', index: more === tabs.length - 1 ? more : tabs.length }));
        return true;
      },
      unpinTab: (id) => set((s) => ({ tabs: s.tabs.filter((t) => t !== id) })),
      setInSidebar: (id, on) =>
        set((s) => ({ sidebar: on ? [...s.sidebar.filter((x) => x !== id), id] : s.sidebar.filter((x) => x !== id) })),
    }),
    {
      name: 'nav',
      storage: Platform.OS === 'web' ? createJSONStorage(() => localStorage) : jsonFileStorage,
      partialize: ({ tabs, sidebar, order }) => ({ tabs, sidebar, order }),
      merge: (saved, now) => {
        const from = (saved ?? {}) as Partial<Record<'tabs' | 'sidebar' | 'order', unknown>>;
        return { ...now, tabs: cleanTabs(from.tabs), sidebar: cleanSidebar(from.sidebar), order: cleanOrder(from.order) };
      },
    }
  )
);
