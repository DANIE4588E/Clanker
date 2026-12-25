import { router, useNavigationContainerRef, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { appStack, useWideLayout } from '@/lib/layout';
import { agentThread, SECTIONS, sectionAt, TAB_ROUTES } from '@/lib/sections';
import { useNav } from '@/store/nav';

/** How long a page has been up before the others are built, one at a time and only while idle. */
const SETTLE_MS = 450;

/**
 * Builds the tab bar's other pages ahead of time, unseen, so opening one only has to show it. A page
 * left for another tab is gone (the native stack can't hide one it has shown), so it's built again
 * once things are quiet. The router renders these as transitions, which a tap interrupts.
 *
 * Not in a browser: with pages built ahead, opening one there now and then went back in the browser's
 * history instead, and out of the app. A phone has no such history.
 */
export function TabPreload() {
  const navigation = useNavigationContainerRef();
  const wide = useWideLayout();
  const tabs = useNav((s) => s.tabs);
  const section = sectionAt(usePathname());
  const on = Platform.OS !== 'web' && !wide && !!section && tabs.includes(section);

  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let idle: number | undefined;
    // Each is asked for once per page shown, should one not come up.
    const asked = new Set<string>();
    const next = () => {
      const routes = appStack(navigation.getRootState())?.routes ?? [];
      const id = tabs.find(
        // The chat's screen is always there, and has the agent's chat too.
        (t) => t !== 'home' && !(t === 'agent' && agentThread()) && !asked.has(t) && !routes.some((r) => TAB_ROUTES[r.name] === t)
      );
      if (!id) return;
      asked.add(id);
      router.prefetch(SECTIONS[id].href);
      wait();
    };
    const wait = () => {
      timer = setTimeout(() => {
        idle = requestIdleCallback(next, { timeout: 3000 });
      }, SETTLE_MS);
    };
    wait();
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) cancelIdleCallback(idle);
    };
  }, [on, section, tabs, navigation]);

  return null;
}
