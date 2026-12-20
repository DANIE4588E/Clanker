import Feather from '@expo/vector-icons/Feather';
import { Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { CHAT_COLUMN_MAX, SWARM_DOCK_MIN_WIDTH, SWARM_PANEL_WIDTH } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';
import { swarmForChat, useSwarms } from '@/store/swarms';
import { useUI } from '@/store/ui';
import { SwarmBoard } from './SwarmBoard';

/**
 * How a chat's board shows. A wide enough web window can dock it beside the chat; anything else
 * shows it as a popup. `ui.swarmDock` is what the board's own buttons set for one chat, so it wins
 * over the Settings › Agent choice, which is the standing answer for every chat.
 */
export function useSwarmBoard(chatId: string | null) {
  const run = useSwarms((s) => swarmForChat(s, chatId));
  const placement = useSettings((s) => s.swarmBoardPlacement);
  const pref = useUI((s) => (chatId ? s.swarmDock[chatId] : undefined));
  const setPref = useUI((s) => s.setSwarmDock);
  const { width: window } = useWindowDimensions();
  const canDock = Platform.OS === 'web' && window >= SWARM_DOCK_MIN_WIDTH;
  const mode = pref ?? (placement === 'side' ? 'on' : 'off');
  const docked = !!run && canDock && mode === 'on';
  // The dock takes what the chat column leaves over, and never the whole window.
  const width = Math.max(360, Math.min(SWARM_PANEL_WIDTH, window - CHAT_COLUMN_MAX - 80));
  return { run, canDock, docked, width, show: () => chatId && setPref(chatId, 'on'), hide: () => chatId && setPref(chatId, 'off') };
}

/** The board docked to the right edge of the chat screen, in the strip the screen keeps for it. */
export function SwarmPanelDock({ chatId, top }: { chatId: string | null; top: number }) {
  const { colors } = useTheme();
  const board = useSwarmBoard(chatId);
  if (!board.docked || !chatId) return null;
  return (
    <View style={[styles.dock, { top, width: board.width, backgroundColor: colors.background, borderLeftColor: colors.border }]}>
      <View style={[styles.head, { borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.text }]}>Swarm board</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Hide the board" onPress={board.hide} style={styles.icon}>
          <Feather name="x" size={17} color={colors.text} />
        </Pressable>
      </View>
      <SwarmBoard chatId={chatId} />
    </View>
  );
}

/** The same board as a dialog: what narrow windows and phones get. */
export function SwarmBoardPopup({ chatId, onClose }: { chatId: string | null; onClose: () => void }) {
  const { colors } = useTheme();
  const board = useSwarmBoard(chatId);
  if (!chatId) return null;
  const dock = () => {
    board.show();
    onClose();
  };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.shade, { backgroundColor: colors.overlay }]}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.panel, { backgroundColor: colors.popover, borderColor: colors.popoverBorder }]}>
          <View style={[styles.head, { borderBottomColor: colors.border }]}>
            <Text style={[styles.title, { color: colors.text }]}>Swarm board</Text>
            {board.canDock ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Keep the board beside the chat" onPress={dock} style={styles.icon}>
                <Feather name="sidebar" size={15} color={colors.textSecondary} />
              </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel="Close the board" onPress={onClose} style={styles.icon}>
              <Feather name="x" size={17} color={colors.text} />
            </Pressable>
          </View>
          <SwarmBoard chatId={chatId} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  dock: { position: 'absolute', right: 0, bottom: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  shade: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 26 },
  panel: { width: '100%', maxWidth: 620, maxHeight: '92%', overflow: 'hidden', borderRadius: Platform.OS === 'web' ? 14 : 24, borderWidth: StyleSheet.hairlineWidth, boxShadow: '0 16px 60px #0003' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 14, paddingRight: 6, minHeight: 46, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, fontSize: 15, fontWeight: '600', letterSpacing: -0.1 },
  icon: { minWidth: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
});
