import { Host, Picker, Text } from '@expo/ui/swift-ui';
import { pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import * as Haptics from '@/lib/haptics';
import { useTheme } from '@/lib/theme';
import type { SegmentedControlProps } from './SegmentedControl';

/** The system's segmented control, whose thumb is Liquid Glass on iOS 26. */
export function SegmentedControl<T extends string>({ options, value, onChange }: SegmentedControlProps<T>) {
  const { scheme } = useTheme();
  return (
    <Host colorScheme={scheme} style={{ width: '100%', height: 36 }}>
      <Picker<T>
        selection={value}
        onSelectionChange={(next) => {
          if (next === value) return;
          Haptics.selectionAsync();
          onChange(next);
        }}
        modifiers={[pickerStyle('segmented')]}
      >
        {options.map((o) => (
          <Text key={o.value} modifiers={[tag(o.value)]}>
            {o.label}
          </Text>
        ))}
      </Picker>
    </Host>
  );
}
