import { createContext, useContext } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BAR_HEIGHT, type Arrangement, type FeatureId, type TabId } from '@/lib/navLayout';
import type { MenuAnchor } from './ContextMenu';

/** What a screen knows about the tab bar under it. Apart from TabFrame, which draws it, as what the bar draws asks too. */
export type Frame = {
  /** What the bar and the More page hold right now, a drag in progress included. */
  at: Arrangement;
  dragging: TabId | null;
  /** The same without the drag. What's drawn keeps this order while one is held (see `drawn`). */
  saved: Arrangement;
  /** The More page says where its tiles are: the first row's top as scrolled, and what of them is in view. */
  setGrid: (grid: { top: number; from: number; to: number }) => void;
  showMenu: (id: FeatureId, anchor: MenuAnchor) => void;
  /** Whether a press is the end of a drag or a hold, not a tap. */
  held: () => boolean;
};

export const FrameContext = createContext<Frame | null>(null);
export const useTabFrame = () => useContext(FrameContext);

/**
 * Only whether the bar shows, apart from the rest of the frame: a whole chat asks for its insets, and
 * mustn't be drawn again for every place a dragged tab passes.
 */
export const BarContext = createContext(false);

/** Whether the screen was opened as a tab, with the sidebar's button in its header, rather than a page to go back from. */
export const TabRootContext = createContext(false);

/**
 * Whether the screen is the one in front, told once the screen that took over is up. Following it
 * straight away (useIsFocused) drew a whole chat again in the same breath as each tab switch, which
 * is what the switch then waited for. Outside any screen it's true.
 */
export const SettledFocusContext = createContext(true);
export const useSettledFocus = () => useContext(SettledFocusContext);

/** The system bar's space under a screen, which the tab bar takes when it's there. */
export function useBottomInset() {
  const insets = useSafeAreaInsets();
  return useContext(BarContext) ? 0 : insets.bottom;
}

/** Everything between a screen's foot and the window's, for something that follows the keyboard. */
export function useBelowScreen() {
  const insets = useSafeAreaInsets();
  return insets.bottom + (useContext(BarContext) ? BAR_HEIGHT : 0);
}
