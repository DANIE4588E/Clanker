import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { type SharedValue } from 'react-native-reanimated';
import { stopStreaming } from '@/lib/chat';
import * as Haptics from '@/lib/haptics';
import { useTheme } from '@/lib/theme';
import { useSwarms, swarmForChat } from '@/store/swarms';
import { useComposerMargins } from './Composer';
import { SwarmBoardPopup, useSwarmBoard } from './SwarmPanel';
import { overview } from './swarmView';

/** The one line a running swarm keeps above the composer, with the way to its board. */
export function SwarmCard({ conversationId, progress }: { conversationId: string; progress: SharedValue<number> }) {
  const { colors: c } = useTheme();
  const run = useSwarms((s) => swarmForChat(s, conversationId));
  const board = useSwarmBoard(conversationId);
  const [popup, setPopup] = useState(false);
  const margins = useComposerMargins(progress, 12);
  if (!run) return null;
  const { active, status, tone, count } = overview(run, c);
  const open = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // The board docks beside the chat where the window has room (see SwarmPanel); elsewhere it is a
    // popup. Tapping the line hides a board that is already docked. The desktop workbench keeps its
    // own Swarm board tab for a split view.
    if (board.docked) board.hide();
    else setPopup(true);
  };
  const label = board.docked ? 'Hide board' : 'Open board';
  return (
    <Animated.View style={[s.strip, { backgroundColor: c.surface, borderColor: c.border }, margins]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${status}, ${count}`} style={s.summary} onPress={open}>
        <View style={[s.dot, { backgroundColor: tone }]} />
        <View style={s.info}>
          <Text style={[s.title, { color: c.text }]}>Megaswarm</Text>
          <Text style={[s.small, { color: tone }]}>{status}</Text>
          {!!count && <Text style={[s.small, { color: c.textSecondary }]}>{count}</Text>}
        </View>
        <Text style={[s.small, { color: c.accentText, fontWeight: '500' }]}>{label}</Text>
      </Pressable>
      {active && <Pressable accessibilityRole="button" accessibilityLabel="Stop swarm" hitSlop={5} style={s.stop} onPress={() => stopStreaming(conversationId)}>
        <Text style={[s.small, { color: c.danger }]}>Stop</Text>
      </Pressable>}
      {popup && <SwarmBoardPopup chatId={conversationId} onClose={() => setPopup(false)} />}
    </Animated.View>
  );
}

const s = StyleSheet.create({
  strip: { flexDirection: 'row', alignItems: 'center', marginBottom: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12 },
  summary: { flex: 1, flexDirection: 'row', alignItems: 'center', minHeight: 42, paddingVertical: 7, gap: 8 },
  info: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 2, alignItems: 'center', flexShrink: 1, minWidth: 0 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  title: { fontSize: 13.5, fontWeight: '600' },
  small: { fontSize: 13 },
  stop: { paddingLeft: 12, paddingVertical: 10 },
});
