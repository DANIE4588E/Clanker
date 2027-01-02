import type { ReactNode } from 'react';

export type DrawerBackdropProps = {
  /** The side of the screen its drawer opens from. */
  side: 'left' | 'right';
  /** How wide the menu on it is; the rest of the screen closes the drawer when tapped. */
  panelWidth: number;
  closeLabel: string;
  onClose: () => void;
};

/**
 * Whether drawers cover the whole screen, drawing their menu over the blurred chat, which stays put
 * (an iPhone, see DrawerBackdrop.ios.tsx). Elsewhere a drawer is a solid panel that pushes it aside.
 */
export const blurredDrawers: boolean = false;

export function DrawerBackdrop(_: DrawerBackdropProps): ReactNode {
  return null;
}
