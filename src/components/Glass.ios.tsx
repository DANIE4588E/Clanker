import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/lib/theme';
import type { GlassFillProps, GlassGroupProps } from './Glass';

export const liquidGlass = isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

export function GlassFill({ radius, visible = true }: GlassFillProps) {
  const { scheme } = useTheme();
  if (!liquidGlass) return null;
  return (
    <GlassView
      pointerEvents="none"
      // The app has a theme setting of its own, which the glass follows rather than the system's.
      colorScheme={scheme}
      glassEffectStyle={{ style: visible ? 'regular' : 'none', animate: true, animationDuration: 0.25 }}
      style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
    />
  );
}

/** A piece of glass holding controls, which flexes and lights up under a finger. A plain surface before iOS 26. */
export function GlassGroup({ style, tint, children }: GlassGroupProps) {
  const { colors, scheme } = useTheme();
  if (!liquidGlass) {
    return (
      <View style={[{ backgroundColor: tint ?? colors.chrome, borderColor: colors.chromeBorder, borderWidth: StyleSheet.hairlineWidth }, style]}>
        {children}
      </View>
    );
  }
  return (
    <GlassView isInteractive colorScheme={scheme} tintColor={tint} style={style}>
      {children}
    </GlassView>
  );
}
