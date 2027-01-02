import Feather from '@expo/vector-icons/Feather';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useShallow } from 'zustand/react/shallow';
import { BrandIcon } from '@/components/BrandIcon';
import { GlassGroup } from '@/components/Glass';
import { NativeMenuButton } from '@/components/ios/NativeMenu';
import { useTheme } from '@/lib/theme';
import { useChats, type Conversation } from '@/store/chats';
import { useWorkbench } from '@/store/workbench';
import type { ChatHeaderProps } from './ChatHeader';
import type { MenuItem } from './ContextMenu';

const SIZE = 44;

/** The chat's bar on an iPhone: Liquid Glass controls floating over the messages (see ChatHeader.tsx). */
export function ChatHeader({ title, onMenu, onBack, onTitle, chatId, chatMenu, memoryOff, onToggleMemory, backend, brand }: ChatHeaderProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const leave = onBack ?? onMenu;
  return (
    <View pointerEvents="box-none" style={[styles.header, { paddingTop: insets.top + 4 }]}>
      {leave && (
        <GlassGroup style={styles.circle}>
          <Pressable onPress={leave} hitSlop={6} style={styles.button} accessibilityRole="button" accessibilityLabel={onBack ? 'Back to project' : 'Open sidebar'}>
            {onBack ? (
              <Feather name="chevron-left" size={22} color={colors.text} />
            ) : (
              <View style={{ width: 19 }}>
                <View style={[styles.bar, { width: 19, backgroundColor: colors.text }]} />
                <View style={[styles.bar, { width: 12, backgroundColor: colors.text, marginTop: 5 }]} />
              </View>
            )}
          </Pressable>
        </GlassGroup>
      )}

      <View pointerEvents="box-none" style={styles.center}>
        <GlassGroup style={styles.pillGlass}>
          <Pressable
            onPress={onTitle}
            disabled={!onTitle}
            accessibilityRole="button"
            accessibilityLabel={`${backend ? `${title} on ${backend}` : title}${onTitle ? ', choose model' : ''}`}
            style={styles.pill}
          >
            {memoryOff && <Feather name="eye-off" size={16} color={colors.textSecondary} />}
            {brand ? <BrandIcon brand={brand} size={18} /> : !!backend && <Feather name="server" size={16} color={colors.textSecondary} />}
            <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
              {title}
            </Text>
            {onTitle && <Feather name="chevron-down" size={12} color={colors.textSecondary} />}
          </Pressable>
        </GlassGroup>
      </View>

      <GlassGroup style={styles.group}>
        {chatId && chatMenu ? (
          <ChatMenuButton chatId={chatId} actions={chatMenu} />
        ) : (
          onToggleMemory && (
            <Pressable
              onPress={onToggleMemory}
              hitSlop={4}
              accessibilityRole="switch"
              accessibilityLabel="Temporary chat, without memory"
              accessibilityState={{ checked: !!memoryOff }}
              style={[styles.groupButton, memoryOff && { backgroundColor: colors.sendBg }]}
            >
              <Feather name={memoryOff ? 'eye-off' : 'eye'} size={20} color={memoryOff ? colors.sendFg : colors.text} />
            </Pressable>
          )
        )}
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            useWorkbench.getState().setOpen(true);
          }}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel="Open workbench"
          style={styles.groupButton}
        >
          <Feather name="sidebar" size={20} color={colors.text} style={styles.mirrored} />
        </Pressable>
      </GlassGroup>
    </View>
  );
}

/** The chat's menu. The system builds its rows ahead of the tap, so they follow what they show of the chat. */
function ChatMenuButton({ chatId, actions }: { chatId: string; actions: (chat: Conversation) => MenuItem[] }) {
  useChats(
    useShallow((s) => {
      const c = s.conversations[chatId];
      return [c?.title, c?.pinnedAt, c?.archivedAt, c?.projectId, c?.backendId, c?.sync?.off, c?.messages.length];
    })
  );
  const chat = useChats.getState().conversations[chatId];
  return <NativeMenuButton label="Chat menu" symbol="ellipsis" size={38} items={chat ? actions(chat) : []} />;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8, gap: 10 },
  circle: { width: SIZE, height: SIZE, borderRadius: SIZE / 2 },
  button: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  bar: { height: 2, borderRadius: 1 },
  center: { flex: 1, alignItems: 'flex-start' },
  pillGlass: { height: SIZE, borderRadius: SIZE / 2, maxWidth: '100%' },
  pill: { height: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16 },
  title: { fontSize: 17, fontWeight: '600', flexShrink: 1 },
  group: { height: SIZE, borderRadius: SIZE / 2, paddingHorizontal: 3, flexDirection: 'row', alignItems: 'center', gap: 2 },
  groupButton: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  mirrored: { transform: [{ scaleX: -1 }] },
});
