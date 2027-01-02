import { Switch } from 'react-native';
import { useTheme } from '@/lib/theme';
import type { ToggleSize } from './Toggle';

/** The system's switch. It only draws, as the row around it takes the touch (see Toggle.tsx). */
export function Toggle({ value }: { value: boolean; pressed?: boolean; size?: ToggleSize }) {
  const { colors } = useTheme();
  return <Switch value={value} pointerEvents="none" accessible={false} trackColor={{ true: colors.accent }} />;
}
