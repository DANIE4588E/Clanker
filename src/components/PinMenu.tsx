import { useCallback, useState } from 'react';
import { Alert, Platform } from 'react-native';
import { useWideLayout } from '@/lib/layout';
import { MAX_TABS, type FeatureId } from '@/lib/navLayout';
import { useNav } from '@/store/nav';
import { ContextMenu, type MenuAnchor, type MenuItem } from './ContextMenu';

export const sayBarFull = () =>
  Alert.alert('The tab bar is full', `It holds ${MAX_TABS} tabs, Home and More included. Unpin one first.`);

/** What can be done with where a section sits. A desktop has no tab bar, so there it's the sidebar alone. */
export function pinItems(id: FeatureId, wide: boolean): MenuItem[] {
  const { tabs, sidebar, pinTab, unpinTab, setInSidebar } = useNav.getState();
  const inTabs = tabs.includes(id);
  const inSidebar = sidebar.includes(id);
  const tab = () => {
    if (inTabs) unpinTab(id);
    else if (!pinTab(id)) sayBarFull();
  };
  const side = () => setInSidebar(id, !inSidebar);
  const sideItem: MenuItem = {
    label: inSidebar ? 'Unpin from side bar' : 'Pin to side bar',
    icon: { mci: inSidebar ? 'pin-off-outline' : 'dock-left' },
    onPress: side,
  };
  if (wide) return [{ ...sideItem, icon: { mci: inSidebar ? 'pin-off-outline' : 'pin-outline' } }];
  const items: MenuItem[] = [
    { label: inTabs ? 'Unpin from tab bar' : 'Pin to tab bar', icon: { mci: inTabs ? 'pin-off-outline' : 'dock-bottom' }, onPress: tab },
    sideItem,
  ];
  if (inTabs === inSidebar) {
    items.push({
      label: inTabs ? 'Unpin from both' : 'Pin to both',
      icon: { mci: inTabs ? 'pin-off-outline' : 'pin-outline' },
      onPress: () => {
        side();
        tab();
      },
    });
  }
  return items;
}

/** The popup with `pinItems`, for a long-press or a right-click. */
export function usePinMenu() {
  const wide = useWideLayout();
  const [open, setOpen] = useState<{ anchor: MenuAnchor; items: MenuItem[] } | null>(null);
  const show = useCallback((id: FeatureId, anchor: MenuAnchor) => setOpen({ anchor, items: pinItems(id, wide) }), [wide]);
  const menu = <ContextMenu anchor={open?.anchor ?? null} items={open?.items ?? []} onClose={() => setOpen(null)} />;
  return { show, menu };
}

/** Opens a menu on a right-click, in a window. Spread it on a View or Pressable. */
export const onRightClick = (fn: (anchor: MenuAnchor) => void) =>
  Platform.OS === 'web'
    ? ({
        onContextMenu: (e: MouseEvent) => {
          e.preventDefault();
          fn({ x: e.clientX, y: e.clientY });
        },
      } as object)
    : null;
