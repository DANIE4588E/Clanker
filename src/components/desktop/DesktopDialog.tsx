import Feather from '@expo/vector-icons/Feather';
import { useEffect, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type ColorValue } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { EdgeFade } from '@/components/EdgeFade';
import { PAGE_DIALOG_HEIGHT, PAGE_DIALOG_WIDTH, useWideLayout } from '@/lib/layout';
import { popupRadius, useTheme } from '@/lib/theme';

type PopupProps = {
  onClose: () => void;
  /** What the dimmed backdrop, which closes it, is announced as. */
  closeLabel?: string;
  width?: number;
  height?: number;
  children: ReactNode;
};

/**
 * Space kept clear along the card's bottom edge. What scrolls inside stops short of the rounded
 * corners, so neither its last row nor its scrollbar's arrow is cut by the curve.
 */
const FOOT = 10;

/**
 * What a phone shows full screen, as a desktop shows it: a card in the middle of the dimmed area it
 * covers, as large as it allows up to `width` × `height`. Its children fill the card.
 */
export function DesktopPopup({ onClose, closeLabel = 'Close', width = PAGE_DIALOG_WIDTH, height = PAGE_DIALOG_HEIGHT, children }: PopupProps) {
  const { colors } = useTheme();
  return (
    <View style={styles.area}>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]} onPress={onClose} accessibilityLabel={closeLabel} />
      <View
        role="dialog"
        style={[styles.card, { maxWidth: width, maxHeight: height, backgroundColor: colors.background, borderColor: colors.popoverBorder }]}
      >
        {children}
      </View>
    </View>
  );
}

/**
 * For the content of a Modal that fills a phone's screen: on a desktop it goes in a DesktopPopup
 * instead (the Modal should then be `transparent`); elsewhere it shows as it is.
 */
export function DesktopCard(props: PopupProps) {
  const wide = useWideLayout();
  return wide ? <DesktopPopup {...props} /> : props.children;
}

type RouteOptions = {
  title?: string;
  headerShown?: boolean;
  headerRight?: (props: { tintColor?: ColorValue; canGoBack: boolean }) => ReactNode;
};

/**
 * A page that slides up over the app on a phone (see DIALOG_ROUTES), framed as a dialog on a
 * desktop: a title bar with the page's title on the left, then its own header buttons and a close
 * button on the right, both kept clear of the card's corners; then the page.
 * Escape closes it, unless a popup of its own is open over it.
 */
export function RouteDialog({
  options,
  onClose,
  height,
  children,
}: {
  options: RouteOptions;
  onClose: () => void;
  /** The most the card takes, for a short page; the usual page dialog's height otherwise. */
  height?: number;
  children: ReactNode;
}) {
  const { colors } = useTheme();

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onKey = (e: KeyboardEvent) => {
      // A dialog or menu open over this page closes first, on its own.
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      onClose();
    };
    // Captured on the way down: react-native-web's text inputs stop key events from bubbling.
    window.addEventListener('keyup', onKey, true);
    return () => window.removeEventListener('keyup', onKey, true);
  }, [onClose]);

  const right = options.headerRight?.({ tintColor: colors.text, canGoBack: true });

  return (
    <Animated.View entering={FadeIn.duration(140)} style={StyleSheet.absoluteFill}>
      <DesktopPopup onClose={onClose} height={height}>
        {options.headerShown !== false && (
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <Text numberOfLines={1} role="heading" style={[styles.title, { color: colors.text }]}>
              {options.title ?? ''}
            </Text>
            {right != null && <View style={styles.actions}>{right}</View>}
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close"
              {...({ title: 'Close (Esc)' } as object)}
              style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
                styles.close,
                (hovered || pressed) && { backgroundColor: colors.surfaceHover },
              ]}
            >
              <Feather name="x" size={18} color={colors.textSecondary} />
            </Pressable>
          </View>
        )}
        <View style={styles.page}>
          {children}
          {/* Content scrolling out of view softens away instead of meeting a hard edge. The
              scrollbar's lane stays clear, so its arrow keeps its contrast. */}
          <EdgeFade solid="bottom" style={styles.fade} />
        </View>
      </DesktopPopup>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  area: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: '100%',
    height: '100%',
    borderRadius: popupRadius.dialog,
    borderWidth: 1,
    paddingBottom: FOOT,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 40,
    shadowOffset: { width: 0, height: 18 },
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 52,
    // The close button's own padding takes it the rest of the way in from the corner.
    paddingLeft: 20,
    paddingRight: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { flex: 1, minWidth: 0, fontSize: 16, fontWeight: '600' },
  actions: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  close: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  page: { flex: 1 },
  fade: { position: 'absolute', left: 0, right: 14, bottom: 0, height: 16 },
});
