import BaseFeather from '@expo/vector-icons/Feather';
import { SymbolView } from 'expo-symbols';
import type { ComponentProps } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { SYMBOLS } from './symbols';

type Props = ComponentProps<typeof BaseFeather>;

/**
 * Stands in for `@expo/vector-icons/Feather` on iOS (see metro.config.js), drawing the matching SF
 * Symbol so every screen uses the system's own icons. An icon without a match stays as Feather's.
 */
export default function Feather({ name, size = 24, color, style, accessibilityLabel }: Props) {
  const symbol = SYMBOLS[name];
  if (!symbol) return <BaseFeather name={name} size={size} color={color} style={style} accessibilityLabel={accessibilityLabel} />;
  // The system leaves room around a symbol, more than Feather does: drawn at `size` it comes out
  // about a quarter smaller. It's drawn larger, and takes up the same room as before.
  const drawn = size * 1.18;
  return (
    <SymbolView
      name={symbol}
      size={drawn}
      weight="medium"
      tintColor={color}
      accessibilityLabel={accessibilityLabel}
      style={[{ margin: (size - drawn) / 2 }, style as StyleProp<ViewStyle>]}
    />
  );
}

Feather.glyphMap = BaseFeather.glyphMap;
