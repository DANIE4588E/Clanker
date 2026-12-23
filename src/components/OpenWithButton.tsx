import Feather from '@expo/vector-icons/Feather';
import { File } from 'expo-file-system';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, Image, Pressable, StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { openFileExternally } from '@/lib/openFile';
import { appsFor, chooseApp, knownApps, onOpenWithChange, openIn, openWithVersion, preferredApp, revealFile, typeOf, type OpenApp } from '@/lib/openWith';
import { useTheme } from '@/lib/theme';
import { isDesktop } from '@/platform/desktop';
import { ContextMenu, type MenuAnchor, type MenuItem } from './ContextMenu';

const failed = (e: unknown) => Alert.alert('Could not open file', e instanceof Error ? e.message : String(e));

/**
 * A button for opening a file in another app, at the right of a file's card. On a desktop it's split,
 * as in Explorer: the app last used for the file's type (at first, the system's default) and,
 * beside it, a menu of the apps that can open it, Windows' own chooser, and the file in Explorer.
 * On a phone it hands the file to the system, which opens its default app or asks which to use.
 */
export function OpenWithButton({ uri, name, bring }: { uri: string | undefined; name: string; /** Gets the file from another device first, and says where it is. */ bring?: () => Promise<string> }) {
  if (bring) return <PhoneOpenWith uri={bring} name={name} />;
  if (!uri) return null;
  return isDesktop() ? <DesktopOpenWith uri={uri} name={name} /> : <PhoneOpenWith uri={uri} name={name} />;
}

function PhoneOpenWith({ uri, name }: { uri: string | (() => Promise<string>); name: string }) {
  const { colors } = useTheme();
  const open = async () => openFileExternally(new File(typeof uri === 'string' ? uri : await uri()), name);
  return (
    <Pressable
      onPress={() => void open().catch(failed)}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={`Open ${name} in another app`}
      style={({ pressed }) => [styles.round, { borderColor: colors.border }, pressed && { backgroundColor: colors.surfaceHover }]}
    >
      <Feather name="external-link" size={17} color={colors.textSecondary} />
    </Pressable>
  );
}

function DesktopOpenWith({ uri, name }: { uri: string; name: string }) {
  const { colors } = useTheme();
  const type = typeOf(name);
  useSyncExternalStore(onOpenWithChange, openWithVersion);
  const apps = knownApps(uri);
  const app = preferredApp(type, apps);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; items: MenuItem[] } | null>(null);

  // The list is per type and shared, so a reply full of pages asks once.
  useEffect(() => {
    void appsFor(uri);
  }, [uri]);

  const openMenu = async (e: GestureResponderEvent) => {
    const anchor = { x: e.nativeEvent.pageX - 200, y: e.nativeEvent.pageY + 14 };
    const list = await appsFor(uri);
    const current = preferredApp(type, list);
    const row = (a: OpenApp): MenuItem => ({
      label: a.default ? `${a.name} (default)` : a.name,
      icon: a.icon ? { image: a.icon } : { feather: 'box' },
      selected: list.length > 1 && a.id === current?.id,
      onPress: () => void openIn(uri, a).catch(failed),
    });
    setMenu({
      anchor,
      items: [
        ...list.map(row),
        ...(list.length ? [] : [{ label: 'Default app', icon: { feather: 'external-link' }, onPress: () => void openIn(uri).catch(failed) } satisfies MenuItem]),
        { label: 'Choose another app…', icon: { feather: 'grid' }, separated: true, onPress: () => void chooseApp(uri).catch(failed) },
        { label: 'Show file location', icon: { feather: 'folder' }, onPress: () => void revealFile(uri).catch(failed) },
      ],
    });
  };

  const label = app ? `Open in ${app.name}` : 'Open with default app';
  return (
    <View style={[styles.split, { borderColor: colors.border }]}>
      <Pressable
        onPress={() => void openIn(uri, app).catch(failed)}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${name}`}
        {...({ title: label } as object)}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.half, styles.main, (pressed || hovered) && { backgroundColor: colors.surfaceHover }]}
      >
        {app?.icon ? <Image source={{ uri: app.icon }} style={styles.icon} resizeMode="contain" /> : <Feather name="external-link" size={16} color={colors.textSecondary} />}
      </Pressable>
      <View style={[styles.divider, { backgroundColor: colors.border }]} />
      <Pressable
        onPress={(e) => void openMenu(e)}
        accessibilityRole="button"
        accessibilityLabel={`Open ${name} with…`}
        {...({ title: 'Open with…' } as object)}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
          styles.half,
          styles.chevron,
          (pressed || hovered || !!menu) && { backgroundColor: colors.surfaceHover },
        ]}
      >
        <Feather name="chevron-down" size={15} color={colors.textSecondary} />
      </Pressable>
      <ContextMenu anchor={menu?.anchor ?? null} items={menu?.items ?? []} onClose={() => setMenu(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  split: { flexDirection: 'row', alignItems: 'stretch', height: 34, borderRadius: 10, borderWidth: 1, overflow: 'hidden' },
  half: { alignItems: 'center', justifyContent: 'center' },
  main: { width: 38 },
  chevron: { width: 28 },
  divider: { width: 1 },
  icon: { width: 18, height: 18 },
});
