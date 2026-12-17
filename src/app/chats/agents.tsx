import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { SubagentsView } from '@/components/Subagents';
import { useTheme } from '@/lib/theme';

/**
 * A chat's subagents on a phone, from a reply's subagent row or the chat's menu: the list of them,
 * then one agent's work in full (see components/Subagents). The desktop shows the same in its
 * workbench's Subagents tab.
 */
export default function ChatAgentsScreen() {
  const { chat, agent } = useLocalSearchParams<{ chat?: string; agent?: string }>();
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {/* Opened again for another agent, it starts over on that one. */}
      <Agents key={`${chat}:${agent}`} chat={chat ?? null} initial={agent || undefined} />
    </View>
  );
}

function Agents({ chat, initial }: { chat: string | null; initial?: string }) {
  const [selected, setSelected] = useState(initial);
  return <SubagentsView conversationId={chat} selected={selected} onSelect={setSelected} />;
}
