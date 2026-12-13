import Feather from '@expo/vector-icons/Feather';
import { useRef } from 'react';
import { Pressable, StyleSheet, Text, View, type HostInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandIcon, type BrandId } from './BrandIcon';
import { WorkbenchToggle } from './desktop/workbench';
import { useTheme } from '@/lib/theme';

type Props = {
  title: string;
  /** Opens the sidebar; shown when there is no `onBack`. */
  onMenu?: () => void;
  /** Given on a project's chat: a back button to the project in place of the sidebar button. */
  onBack?: () => void;
  onTitle?: () => void;
  /** Given on a started chat: opens its menu, below the point given (the button's bottom right). */
  onMore?: (anchor: { x: number; y: number }) => void;
  /** Memory is off for this chat (or the one about to be started). */
  memoryOff?: boolean;
  /** Given on a new chat: flips memory for it, in place of the menu button. */
  onToggleMemory?: () => void;
  /** The remote backend this chat runs on, marked on the title; unset for the built-in agent. */
  backend?: string;
  /** With friendly model names on, the mark shown before the title: the backend's or the model's provider. */
  brand?: BrandId;
  /** A desktop window: a slim bar with the chat's name on the left; the model is picked in the composer. */
  desktop?: boolean;
  /** The chat's name, shown on a desktop; unset for a chat yet to start. */
  chatTitle?: string;
};

export function ChatHeader({ title, onMenu, onBack, onTitle, onMore, memoryOff, onToggleMemory, backend, brand, desktop, chatTitle }: Props) {
  const { colors } = useTheme();
  const moreRef = useRef<HostInstance>(null);
  const openMore = () =>
    moreRef.current?.measureInWindow((x, y, width, height) => onMore?.({ x: x + width, y: y + height + 4 }));
  const insets = useSafeAreaInsets();
  if (desktop) {
    return (
      <View pointerEvents="box-none" style={styles.desktopHeader}>
        {onBack && <BarButton icon="arrow-left" label="Back to project" onPress={onBack} />}
        <Text numberOfLines={1} style={[styles.desktopTitle, { color: colors.text }]}>
          {chatTitle ?? ''}
        </Text>
        {memoryOff && !onToggleMemory && (
          <View style={styles.desktopTag} accessibilityLabel="Temporary chat">
            <Feather name="eye-off" size={14} color={colors.textTertiary} />
            <Text style={[styles.desktopTagText, { color: colors.textTertiary }]}>Temporary</Text>
          </View>
        )}
        {onMore ? (
          <View ref={moreRef} collapsable={false}>
            <BarButton icon="more-horizontal" label="Chat menu" onPress={openMore} />
          </View>
        ) : onToggleMemory ? (
          <Pressable
            onPress={onToggleMemory}
            accessibilityRole="switch"
            accessibilityLabel="Temporary chat, without memory"
            accessibilityState={{ checked: !!memoryOff }}
            {...({ title: memoryOff ? 'Turn memory back on' : 'Temporary chat' } as object)}
            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
              styles.desktopPill,
              memoryOff
                ? { backgroundColor: colors.sendBg }
                : (pressed || hovered) && { backgroundColor: colors.surfaceHover },
            ]}
          >
            <Feather name="eye-off" size={16} color={memoryOff ? colors.sendFg : colors.textSecondary} />
            <Text style={[styles.desktopTagText, { color: memoryOff ? colors.sendFg : colors.textSecondary }]}>
              Temporary
            </Text>
          </Pressable>
        ) : null}
        <WorkbenchToggle />
      </View>
    );
  }
  const circle = [styles.circle, { backgroundColor: colors.chrome, borderColor: colors.chromeBorder }];

  return (
    // Transparent and floating over the message list; the chat screen paints a fade behind it.
    // Touches between the buttons fall through so the list still scrolls from there.
    <View pointerEvents="box-none" style={[styles.header, { paddingTop: insets.top + 6 }]}>
      {onBack ? (
        <Pressable
          onPress={onBack}
          hitSlop={6}
          style={({ pressed }) => [circle, pressed && { opacity: 0.6 }]}
          accessibilityLabel="Back to project"
        >
          <Feather name="arrow-left" size={22} color={colors.text} />
        </Pressable>
      ) : !onMenu ? (
        // The sidebar is always shown beside the chat (desktop): keep the title centred.
        <View style={[styles.circle, { opacity: 0 }]} />
      ) : (
        <Pressable
          onPress={onMenu}
          hitSlop={6}
          style={({ pressed }) => [circle, pressed && { opacity: 0.6 }]}
          accessibilityLabel="Open sidebar"
        >
          {/* ChatGPT's two-bar menu glyph */}
          <View style={{ width: 20 }}>
            <View style={[styles.bar, { width: 20, backgroundColor: colors.text }]} />
            <View style={[styles.bar, { width: 13, backgroundColor: colors.text, marginTop: 5 }]} />
          </View>
        </Pressable>
      )}

      {/* The model pill: one pill with the mark and name; tapping it opens the model sheet. */}
      <View pointerEvents="box-none" style={styles.center}>
        <Pressable
          onPress={onTitle}
          disabled={!onTitle}
          accessibilityLabel={`${backend ? `${title} on ${backend}` : title}${onTitle ? ', choose model' : ''}`}
          style={({ pressed }) => [
            styles.pill,
            { backgroundColor: colors.segmentThumb },
            pressed && { opacity: 0.7 },
          ]}
        >
          {memoryOff && <Feather name="eye-off" size={15} color={colors.textSecondary} />}
          {brand ? (
            <BrandIcon brand={brand} size={19} />
          ) : (
            !!backend && <Feather name="server" size={15} color={colors.textSecondary} />
          )}
          <Text numberOfLines={1} style={[styles.titleText, { color: colors.text }]}>
            {title}
          </Text>
        </Pressable>
      </View>

      {!onMore && onToggleMemory ? (
        // Like ChatGPT's temporary chat button: a new chat can leave memory out.
        <Pressable
          onPress={onToggleMemory}
          hitSlop={6}
          style={({ pressed }) => [circle, memoryOff && { backgroundColor: colors.sendBg }, pressed && { opacity: 0.6 }]}
          accessibilityRole="switch"
          accessibilityLabel="Temporary chat, without memory"
          accessibilityState={{ checked: !!memoryOff }}
        >
          <Feather name={memoryOff ? 'eye-off' : 'eye'} size={19} color={memoryOff ? colors.sendFg : colors.text} />
        </Pressable>
      ) : (
        <Pressable
          ref={moreRef}
          onPress={openMore}
          disabled={!onMore}
          hitSlop={6}
          style={({ pressed }) => [circle, !onMore && { opacity: 0 }, pressed && { opacity: 0.6 }]}
          accessibilityLabel="Chat menu"
          accessibilityRole="button"
        >
          <Feather name="more-vertical" size={21} color={colors.text} />
        </Pressable>
      )}
    </View>
  );
}

/** A plain round icon button for the desktop bar, shaded on hover. */
function BarButton({ icon, label, onPress }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...({ title: label } as object)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        styles.desktopButton,
        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
      ]}
    >
      <Feather name={icon} size={19} color={colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  desktopHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 56, paddingHorizontal: 16 },
  desktopTitle: { flex: 1, fontSize: 15, fontWeight: '500', paddingHorizontal: 4 },
  desktopButton: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  desktopTag: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  desktopTagText: { fontSize: 14, fontWeight: '500' },
  desktopPill: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 34, borderRadius: 17, paddingHorizontal: 12 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingBottom: 8, gap: 10 },
  circle: {
    width: 46,
    height: 46,
    borderRadius: 23,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: { height: 2, borderRadius: 1 },
  center: { flex: 1, alignItems: 'center' },
  pill: {
    height: 46,
    borderRadius: 23,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    maxWidth: '100%',
  },
  // Shrinkable so that when the backend/memory icons make the pill too wide, the name truncates
  // with an ellipsis early instead of overflowing past the pill's padding to its edge.
  titleText: { fontSize: 16, fontWeight: '500', flexShrink: 1 },
});
