import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { stopStreaming } from '@/lib/chat';
import * as Haptics from '@/lib/haptics';
import { useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';
import { useSwarms, swarmForChat } from '@/store/swarms';
import { useWorkbench } from '@/store/workbench';
import { useComposerMargins } from './Composer';
import { SwarmBoard } from './SwarmBoard';
import { overview } from './swarmView';

export function SwarmCard({ conversationId, progress }: { conversationId: string; progress: SharedValue<number> }) {
  const { colors: c } = useTheme();
  const run = useSwarms((s) => swarmForChat(s, conversationId));
  const wide = useWideLayout();
  const [popup, setPopup] = useState<string | null>(null);
  const margins = useComposerMargins(progress, 12);
  if (!run) return null;
  const { active, status, tone, count } = overview(run, c);
  const open = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (wide && useSettings.getState().swarmBoardPlacement === 'side') useWorkbench.getState().openTab({ kind: 'swarm' });
    else setPopup(conversationId);
  };
  const close = () => setPopup(null);
  return (
    <Animated.View style={[s.strip, { backgroundColor: c.background, borderColor: c.border }, margins]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Open swarm board, ${status}, ${count}`} style={s.summary} onPress={open}>
        <View style={s.info}>
          <Text style={[s.title, { color: c.text }]}>Megaswarm</Text>
          <Text style={[s.small, { color: tone }]}>{status}</Text>
          {!!count && <Text style={[s.small, { color: c.textSecondary }]}>{count}</Text>}
        </View>
        <Text style={[s.small, { color: c.accentText }]}>Open board</Text>
        <Feather name="chevron-right" size={14} color={c.accentText} />
      </Pressable>
      {active && <Pressable accessibilityRole="button" accessibilityLabel="Stop swarm" hitSlop={5} style={s.stop} onPress={() => stopStreaming(conversationId)}>
        <Text style={[s.small, { color: c.danger }]}>Stop</Text>
      </Pressable>}
      {popup === conversationId && <Modal transparent animationType="fade" onRequestClose={close}>
        <View style={[s.shade, { backgroundColor: c.overlay }]}>
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
          <View style={[s.panel, { backgroundColor: c.popover, borderColor: c.popoverBorder }]}>
            <View style={s.head}>
              <Text style={{ fontSize: 16, fontWeight: '600', color: c.text }}>Swarm board</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Close swarm board" hitSlop={10} onPress={close}>
                <Feather name="x" size={18} color={c.textSecondary} />
              </Pressable>
            </View>
            <SwarmBoard chatId={conversationId} />
          </View>
        </View>
      </Modal>}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 12 },
  summary: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 42, paddingVertical: 7, gap: 3 },
  info: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 2, alignItems: 'center' },
  title: { fontSize: 14, fontWeight: '600' },
  small: { fontSize: 13 },
  stop: { paddingLeft: 12, paddingVertical: 10 },
  shade: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 26 },
  panel: { width: '100%', maxWidth: 510, maxHeight: '96%', overflow: 'hidden', borderRadius: 15, borderWidth: 1 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingTop: 20, paddingBottom: 6 },
});
