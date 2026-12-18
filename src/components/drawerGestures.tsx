import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { DrawerGestureContext } from 'react-native-drawer-layout';
import type { GestureType } from 'react-native-gesture-handler';

/**
 * The workbench drawer's swipe, for screens under the sidebar drawer, which shadows the drawer
 * context with its own. (Typed as the new gesture API's, but the drawer builds it with the legacy one.)
 */
const WorkbenchGesture = createContext<GestureType | undefined>(undefined);

/** Put inside the workbench drawer, around the screens: passes its swipe on past the sidebar's. */
export function ShareWorkbenchGesture({ children }: { children: ReactNode }) {
  const gesture = useContext(DrawerGestureContext) as unknown as GestureType | undefined;
  return <WorkbenchGesture.Provider value={gesture}>{children}</WorkbenchGesture.Provider>;
}

/**
 * Every drawer swipe that could take a sideways drag from here: the sidebar's and the
 * workbench's. Something that wants the drag for itself (a sideways scroller) blocks them all.
 */
export function useDrawerGestures(): GestureType[] {
  const nearest = useContext(DrawerGestureContext) as unknown as GestureType | undefined;
  const workbench = useContext(WorkbenchGesture);
  return useMemo(
    () => [nearest, workbench].filter((g, i, all): g is GestureType => !!g && all.indexOf(g) === i),
    [nearest, workbench],
  );
}
