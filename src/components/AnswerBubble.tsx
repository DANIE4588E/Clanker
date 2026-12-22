import * as Clipboard from 'expo-clipboard';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from '@/lib/haptics';
import type { ToolPart } from '@/lib/providers';
import { useTheme } from '@/lib/theme';
import { NO_ANSWER, questionsOf, type Given } from '@/lib/tools/questions';
import { areasSelect, SelectionArea, useTextSelection } from './SelectionArea';

/**
 * An answered ask_user call, looking like a message the user sent: each question, muted, with their
 * answer under it. A message typed in the composer answers all the questions at once.
 */
export const AnswerBubble = memo(function AnswerBubble({ part, given }: { part: ToolPart; given: Given }) {
  const { colors } = useTheme();
  const textSelects = useTextSelection();
  const selectable = textSelects && !areasSelect;
  const questions = questionsOf(part.input).map((q) => q.question);
  const pairs =
    'words' in given
      ? [{ question: questions.join('\n'), answer: given.words }]
      : given.answers.map((answer, i) => ({ question: questions[i], answer }));

  const copy = async () => {
    await Clipboard.setStringAsync(pairs.map((p) => p.answer).join('\n'));
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };

  return (
    <View style={styles.row}>
      {/* Held, the text selects where it can; where nothing selects, holding copies the answer, as in a message. */}
      <Pressable onLongPress={textSelects && areasSelect ? undefined : copy} style={[styles.bubble, { backgroundColor: colors.userBubble }]}>
        <SelectionArea style={styles.pairs}>
          {pairs.map(({ question, answer }, i) => (
            <View key={i} style={styles.pair}>
              {!!question && (
                <Text selectable={selectable} style={[styles.question, { color: colors.textSecondary }]}>
                  {question}
                </Text>
              )}
              <Text selectable={selectable} style={[styles.answer, { color: answer === NO_ANSWER ? colors.textTertiary : colors.text }]}>
                {answer === NO_ANSWER ? 'No answer' : answer}
              </Text>
            </View>
          ))}
        </SelectionArea>
      </Pressable>
    </View>
  );
});

// The bubble matches the user's messages (MessageBubble).
const styles = StyleSheet.create({
  row: { alignItems: 'flex-end', marginVertical: 10 },
  bubble: { maxWidth: '82%', borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10 },
  pairs: { gap: 12 },
  pair: { gap: 3 },
  question: { fontSize: 14, lineHeight: 20 },
  answer: { fontSize: 16, lineHeight: 23 },
});
