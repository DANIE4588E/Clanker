import type { ReactNode } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';

export type GlassFillProps = {
  radius: number;
  /** Turned off, the glass melts away rather than fading (glass can't be made see-through). */
  visible?: boolean;
};

export type GlassGroupProps = {
  style?: StyleProp<ViewStyle>;
  /** Tints the glass, for a main action or a switch that's on. */
  tint?: string;
  children: ReactNode;
};

/** Whether surfaces are drawn as Liquid Glass: iOS 26 and later (Glass.ios.tsx). Never elsewhere. */
export const liquidGlass: boolean = false;

/** Liquid Glass behind a surface's content, filling it. Draws nothing where there is no glass. */
export function GlassFill(_: GlassFillProps): ReactNode {
  return null;
}

/** A piece of glass holding controls. Only the iPhone's own components use it. */
export function GlassGroup({ children }: GlassGroupProps): ReactNode {
  return children;
}
