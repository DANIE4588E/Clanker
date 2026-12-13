import Feather from '@expo/vector-icons/Feather';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSuggestions } from '@/lib/suggestions';
import { useTheme } from '@/lib/theme';

const SUGGESTION_COLORS = ['#4C8DF6', '#EA4335', '#34A853', '#F4B400'];

type Props = {
  /** Where the composer's box starts, from the top of the chat column. */
  top: number;
  /** The composer's full height, its chips included: suggestions start below it. */
  dockHeight: number;
  project?: string;
  /** The remote backend a new remote chat runs on. */
  remote?: string;
  memoryOff: boolean;
  onSuggestion: (prompt: string) => void;
};

/**
 * A new chat in a desktop window: a heading just above the composer, which sits partway down
 * the column (ComposerDock's heroTop), and suggestions under it.
 */
export function DesktopHome({ top, dockHeight, project, remote, memoryOff, onSuggestion }: Props) {
  const { colors } = useTheme();
  const { suggestions, loading } = useSuggestions(project, memoryOff);

  const [heading, note] = project
    ? [project, memoryOff ? "A temporary chat in this project: it won't use or save memories." : "New chat in this project. It shares the project's files, sources and instructions."]
    : remote
      ? [remote, 'Tools, files and memory live on that device. The chat stays on it after the first message.']
      : memoryOff
        ? ['Temporary chat', "This chat won't use or save memories, and other chats can't look it up."]
        : ['What should we work on?', undefined];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={[styles.heading, { height: top }]} pointerEvents="none">
        <Text style={[styles.title, { color: colors.text }]}>{heading}</Text>
        {!!note && <Text style={[styles.note, { color: colors.textTertiary }]}>{note}</Text>}
      </View>
      {dockHeight > 0 && (
        <View style={[styles.suggestions, { top: top + dockHeight + 16 }]}>
          {loading && <Text style={[styles.status, { color: colors.textTertiary }]}>Generating suggestions…</Text>}
          {suggestions.map((s, index) => (
            <Pressable
              key={s.summary}
              onPress={() => onSuggestion(s.prompt)}
              accessibilityRole="button"
              accessibilityLabel={s.summary}
              accessibilityHint="Adds the full prompt to your message for editing"
              style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                styles.row,
                (pressed || hovered) && { backgroundColor: colors.surface },
              ]}
            >
              <Feather name={s.icon} size={18} color={SUGGESTION_COLORS[index]} />
              <Text numberOfLines={1} style={[styles.rowText, { color: colors.textSecondary }]}>
                {s.summary}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { position: 'absolute', left: 0, right: 0, top: 0, justifyContent: 'flex-end', alignItems: 'center', paddingHorizontal: 32, paddingBottom: 28, gap: 8 },
  title: { fontSize: 30, fontWeight: '500', textAlign: 'center' },
  note: { fontSize: 15, lineHeight: 21, textAlign: 'center', maxWidth: 520 },
  suggestions: { position: 'absolute', left: 24, right: 24 },
  status: { fontSize: 14, paddingHorizontal: 12, paddingVertical: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 },
  rowText: { fontSize: 15, flexShrink: 1 },
});
