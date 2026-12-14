import Feather from '@expo/vector-icons/Feather';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance, type TextInputInstance, type TextStyle } from 'react-native';
import { Markdown } from '@/components/Markdown';
import { useSelectable } from '@/components/SelectionArea';
import { splitQuotes, withQuotes } from '@/lib/quotes';
import { askSide, clearSide, retrySide, stopSide, visibleText } from '@/lib/sideChat';
import { useTheme } from '@/lib/theme';
import { messageCount, useChats } from '@/store/chats';
import { sideChatOf, useSideChatId, useSideChats, type SideMessage } from '@/store/sideChats';
import { IconButton } from './FilesTab';
import { TOOLBAR } from './shared';

/** Marks an element for the desktop selection menu (components/desktop/SelectionMenu). */
const askScope = (scope: 'chat' | 'side') => ({ dataSet: { askScope: scope } }) as object;
const askMessage = (id: string) => ({ dataSet: { askMessage: id } }) as object;

/**
 * The workbench's Side chat: questions about the chat on screen, answered by its model from the
 * chat as it stands, without adding to it (see lib/sideChat). Each chat has its own thread.
 */
export function SideChatTab({ visible }: { visible: boolean }) {
  const { colors } = useTheme();
  const chatId = useSideChatId();
  const title = useChats((s) => (chatId ? s.conversations[chatId]?.title : undefined));
  const started = useChats((s) => {
    const c = chatId ? s.conversations[chatId] : undefined;
    return !!c && messageCount(c) > 0;
  });
  const messages = useSideChats((s) => sideChatOf(s, chatId).messages);
  const busy = messages[messages.length - 1]?.status === 'streaming';

  const scroll = useRef<ScrollViewInstance>(null);
  // Follows the answer as it grows, unless scrolled up to read.
  const atEnd = useRef(true);

  let body;
  if (!chatId || !started) {
    body = (
      <Empty
        icon="message-circle"
        title="Side chat"
        detail={chatId ? 'Once this chat has started, ask about it here.' : 'Open a chat to ask about it here.'}
      />
    );
  } else if (!messages.length) {
    body = <Empty icon="message-circle" title="Ask about this chat" detail="Questions and answers here stay out of the chat." />;
  } else {
    body = (
      <ScrollView
        ref={scroll}
        style={styles.flex}
        contentContainerStyle={styles.thread}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          atEnd.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 40;
        }}
        scrollEventThrottle={32}
        onContentSizeChange={() => {
          if (atEnd.current) scroll.current?.scrollToEnd({ animated: false });
        }}
      >
        <View style={styles.messages} {...askScope('side')}>
          {messages.map((m, i) => (
            <Bubble key={m.id} chatId={chatId} message={m} last={i === messages.length - 1} />
          ))}
        </View>
      </ScrollView>
    );
  }

  return (
    <View style={styles.flex}>
      <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        <Text numberOfLines={1} style={[styles.about, { color: colors.textSecondary }]}>
          {chatId && title ? `About “${title}”` : 'Side chat'}
        </Text>
        <IconButton
          icon="rotate-ccw"
          label="New side chat"
          size={14}
          disabled={!chatId || !messages.length}
          onPress={() => chatId && clearSide(chatId)}
        />
      </View>
      {body}
      {chatId && started && <SideComposer chatId={chatId} busy={busy} visible={visible} onSend={() => (atEnd.current = true)} />}
    </View>
  );
}

function Empty({ icon, title, detail }: { icon: keyof typeof Feather.glyphMap; title: string; detail: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.surface }]}>
        <Feather name={icon} size={18} color={colors.textSecondary} />
      </View>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>{title}</Text>
      <Text style={[styles.emptyDetail, { color: colors.textTertiary }]}>{detail}</Text>
    </View>
  );
}

function Bubble({ chatId, message, last }: { chatId: string; message: SideMessage; last: boolean }) {
  const { colors } = useTheme();
  const selectable = useSelectable();
  if (message.role === 'user') {
    const { quotes, text } = splitQuotes(message.text);
    return (
      <View style={styles.userRow} {...askMessage(message.id)}>
        {quotes.map((q, i) => (
          <View key={i} style={[styles.quote, { backgroundColor: colors.surface }]}>
            <Feather name="corner-down-right" size={13} color={colors.textSecondary} style={styles.quoteIcon} />
            <Text numberOfLines={3} style={[styles.quoteText, { color: colors.textSecondary }]}>
              {q.replace(/\s+/g, ' ')}
            </Text>
          </View>
        ))}
        {!!text.trim() && (
          <View style={[styles.userBubble, { backgroundColor: colors.userBubble }]}>
            <Text selectable={selectable} style={[styles.userText, { color: colors.text }]}>
              {text}
            </Text>
          </View>
        )}
      </View>
    );
  }
  const streaming = message.status === 'streaming';
  const shown = visibleText(message.text);
  const ended = message.status === 'error' || !!message.interrupted;
  return (
    <View style={styles.reply} {...askMessage(message.id)}>
      {!!shown && <Markdown value={shown} live={streaming} />}
      {streaming && !shown && <Text style={[styles.note, { color: colors.textTertiary }]}>Reading the chat…</Text>}
      {message.status === 'error' && (
        <Text style={[styles.note, { color: colors.danger }]}>{message.error ?? 'Something went wrong.'}</Text>
      )}
      {!!message.interrupted && <Text style={[styles.note, { color: colors.textTertiary }]}>{message.interrupted}</Text>}
      {ended && last && (
        <Pressable
          onPress={() => retrySide(chatId)}
          accessibilityRole="button"
          style={({ hovered }: { hovered?: boolean }) => [styles.retry, hovered && { backgroundColor: colors.surfaceHover }]}
        >
          <Feather name="refresh-cw" size={12} color={colors.textSecondary} />
          <Text style={[styles.retryText, { color: colors.textSecondary }]}>Try again</Text>
        </Pressable>
      )}
    </View>
  );
}

const MAX_INPUT = 160;

/** The textarea as tall as its text, up to MAX_INPUT (react-native-web's starts at two rows and stays). */
function fitToText(node: HTMLTextAreaElement | null) {
  if (!node?.style) return;
  node.style.height = 'auto';
  node.style.height = `${Math.min(node.scrollHeight, MAX_INPUT)}px`;
}

function SideComposer({ chatId, busy, visible, onSend }: { chatId: string; busy: boolean; visible: boolean; onSend: () => void }) {
  const { colors } = useTheme();
  const quotes = useSideChats((s) => sideChatOf(s, chatId).quotes);
  // Each chat's thread keeps its own unsent question.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = drafts[chatId] ?? '';
  const input = useRef<TextInputInstance>(null);
  const canSend = !busy && (!!draft.trim() || quotes.length > 0);

  useLayoutEffect(() => fitToText(input.current as unknown as HTMLTextAreaElement | null), [draft]);

  // Text picked from the chat with "Ask in side chat" (see SelectionMenu) opens the box to ask about it.
  const count = quotes.length;
  const lastCount = useRef(count);
  useEffect(() => {
    if (count > lastCount.current && visible) input.current?.focus();
    lastCount.current = count;
  }, [count, visible]);

  const send = () => {
    if (!canSend) return;
    askSide(chatId, withQuotes(quotes, draft.trim()));
    useSideChats.getState().setQuotes(chatId, []);
    setDrafts((d) => ({ ...d, [chatId]: '' }));
    onSend();
  };

  return (
    <View style={styles.composerWrap}>
      <View style={[styles.composer, { backgroundColor: colors.composer }]}>
        {quotes.length > 0 && (
          <View style={styles.pills}>
            {quotes.map((q, i) => (
              <View key={`${i}-${q}`} style={[styles.pill, { backgroundColor: colors.surface }]}>
                <Feather name="corner-down-right" size={12} color={colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.pillText, { color: colors.text }]}>
                  {q.replace(/\s+/g, ' ')}
                </Text>
                <Pressable
                  onPress={() => useSideChats.getState().setQuotes(chatId, quotes.filter((_, j) => j !== i))}
                  hitSlop={6}
                  accessibilityLabel="Remove quote"
                >
                  <Feather name="x" size={13} color={colors.textSecondary} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
        <View style={styles.inputRow}>
          <TextInput
            ref={input}
            value={draft}
            onChangeText={(text) => setDrafts((d) => ({ ...d, [chatId]: text }))}
            placeholder="Ask about this chat"
            placeholderTextColor={colors.textTertiary}
            multiline
            rows={1}
            // Enter sends, Shift+Enter starts a new line, as in the chat's own box.
            onKeyPress={(e) => {
              const key = e.nativeEvent as unknown as KeyboardEvent;
              if (key.key !== 'Enter' || key.shiftKey || key.ctrlKey || key.altKey || key.metaKey || key.isComposing) return;
              e.preventDefault();
              send();
            }}
            style={[styles.input, { color: colors.text }, styles.noOutline]}
          />
          <Pressable
            onPress={busy ? () => stopSide(chatId) : send}
            disabled={!busy && !canSend}
            accessibilityRole="button"
            accessibilityLabel={busy ? 'Stop' : 'Ask'}
            {...({ title: busy ? 'Stop' : 'Ask (Enter)' } as object)}
            style={[styles.send, { backgroundColor: colors.sendBg }, !busy && !canSend && styles.disabled]}
          >
            <Feather name={busy ? 'square' : 'arrow-up'} size={busy ? 12 : 16} color={colors.sendFg} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, height: TOOLBAR, paddingLeft: 12, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  about: { flex: 1, fontSize: 12.5 },
  thread: { padding: 14 },
  messages: { gap: 14 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 6 },
  emptyIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  emptyTitle: { fontSize: 14.5, fontWeight: '600' },
  emptyDetail: { fontSize: 13, textAlign: 'center', maxWidth: 260, lineHeight: 18 },
  userRow: { alignItems: 'flex-end', gap: 6 },
  userBubble: { maxWidth: '88%', borderRadius: 18, paddingHorizontal: 13, paddingVertical: 8 },
  userText: { fontSize: 14.5, lineHeight: 21 },
  quote: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, maxWidth: '88%', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 6 },
  quoteIcon: { marginTop: 3 },
  quoteText: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  reply: { gap: 6 },
  note: { fontSize: 13, lineHeight: 18 },
  retry: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7 },
  retryText: { fontSize: 12.5 },
  composerWrap: { padding: 10, paddingTop: 4 },
  composer: { borderRadius: 18, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, gap: 6 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 26, maxWidth: '100%', borderRadius: 13, paddingLeft: 9, paddingRight: 8 },
  pillText: { fontSize: 12.5, flexShrink: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, fontSize: 14.5, lineHeight: 20, paddingVertical: 6, maxHeight: MAX_INPUT, textAlignVertical: 'top' },
  noOutline: { outlineWidth: 0, outlineStyle: 'none' } as unknown as TextStyle,
  send: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.35 },
});
