import { Button, Divider, Host, Image, Menu } from '@expo/ui/swift-ui';
import { accessibilityLabel, buttonStyle, contentShape, frame, menuIndicator, shapes } from '@expo/ui/swift-ui/modifiers';
import type { SFSymbol } from 'expo-symbols';
import { Fragment } from 'react';
import type { MenuIcon, MenuItem } from '@/components/ContextMenu';
import { useTheme } from '@/lib/theme';
import { SYMBOLS } from '@/platform/ios/symbols';

const MCI_SYMBOLS: Record<string, SFSymbol> = {
  'pin-outline': 'pin',
  'pin-off-outline': 'pin.slash',
  sync: 'arrow.triangle.2.circlepath',
  'sync-off': 'pause.circle',
};

const symbolOf = (icon: MenuIcon): SFSymbol | undefined =>
  'feather' in icon ? SYMBOLS[icon.feather] : 'mci' in icon ? MCI_SYMBOLS[icon.mci] : undefined;

/** A round button opening the system's menu, which grows out of the glass it sits on. */
export function NativeMenuButton({ label, symbol, size, items }: { label: string; symbol: SFSymbol; size: number; items: MenuItem[] }) {
  const { colors, scheme } = useTheme();
  return (
    <Host colorScheme={scheme} style={{ width: size, height: size }}>
      <Menu
        label={<Image systemName={symbol} size={18} color={colors.text} modifiers={[frame({ width: size, height: size }), contentShape(shapes.circle())]} />}
        modifiers={[buttonStyle('plain'), menuIndicator('hidden'), accessibilityLabel(label)]}
      >
        {items.map((item) => (
          <Fragment key={item.label}>
            {item.separated && <Divider />}
            <Button
              label={item.label}
              systemImage={item.selected ? 'checkmark' : symbolOf(item.icon)}
              role={item.destructive ? 'destructive' : undefined}
              onPress={item.onPress}
            />
          </Fragment>
        ))}
      </Menu>
    </Host>
  );
}
