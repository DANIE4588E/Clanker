import { useWideLayout } from '@/lib/layout';
import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance, type TextInputInstance } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import { useShallow } from 'zustand/react/shallow';
import { Composer } from '@/components/Composer';
import { COMPOSER_FADE } from '@/components/ComposerDock';
import { EdgeFade } from '@/components/EdgeFade';
import { MessageBubble } from '@/components/MessageBubble';
import { SideChatSelection } from '@/components/SelectionArea';
import { ModelPicker } from '@/components/ModelPicker';
import { brandOfModel, friendlyModelName } from '@/lib/modelNames';
import type { AttachmentPart } from '@/lib/providers';
import { defaultEffort, describeEffort } from '@/lib/providers/effort';
import { withQuotes } from '@/lib/quotes';
import { isRemoteChat } from '@/lib/remote/chat';
import { answerSideNow, askSide, clearSide, retrySide, stopSide } from '@/lib/sideChat';
import { useTheme } from '@/lib/theme';
import { useContextUsage } from '@/lib/usage';
import { useSubscriptionQuota } from '@/lib/useSubscriptionQuota';
import { messageCount, useChats } from '@/store/chats';
import { resolveEffort, sideModelRef, useSettings } from '@/store/settings';
import { sideChatOf, useSideChatId, useSideChats } from '@/store/sideChats';
import { IconButton } from './FilesTab';
import { TOOLBAR } from './shared';

/** Marks an element for the desktop selection menu (components/desktop/SelectionMenu). */
const askScope = (scope: 'chat' | 'side') => ({ dataSet: { askScope: scope } }) as object;
const askMessage = (id: string) => ({ dataSet: { askMessage: id } }) as object;

/**
 * The workbench's Side chat: questions about the chat on screen, answered by its model from the
 * chat as it stands, without adding to it (see lib/sideChat). Each chat has its own thread, which
 * shows as the chat does, thoughts and steps included.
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

  // Only the newest answer can be asked for again: the side chat keeps no versions.
  const retry = useCallback(() => chatId && retrySide(chatId), [chatId]);
  const answerNow = useCallback(() => chatId && answerSideNow(chatId), [chatId]);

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
        <View {...askScope('side')}>
          <SideChatSelection value>
            {messages.map((m, i) => (
              <View key={m.id} {...askMessage(m.id)}>
                <MessageBubble
                  conversationId={chatId}
                  message={m}
                  isLast={i === messages.length - 1}
                  onRegenerate={i === messages.length - 1 ? retry : undefined}
                  busy={busy}
                  side
                  onAnswerNow={answerNow}
                />
              </View>
            ))}
          </SideChatSelection>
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
      {chatId && started && <ReasoningRow chatId={chatId} />}
      {body}
      {chatId && started && <SideComposer chatId={chatId} busy={busy} visible={visible} onSend={() => (atEnd.current = true)} />}
    </View>
  );
}

/** The reasoning effort for this side thread alone; the chat's own effort stays as it is. */
function ReasoningRow({ chatId }: { chatId: string }) {
  const { colors } = useTheme();
  const active = useSettings(useShallow((s) => sideModelRef(s)));
  const effort = useSettings(useShallow((s) => resolveEffort(s, sideModelRef(s))));
  const picked = useSideChats((s) => sideChatOf(s, chatId).effort);
  if (!effort || !active) return null;
  const level = picked && effort.levels.includes(picked) ? picked : effort.level;
  return (
    <View style={[styles.reasonRow, { borderBottomColor: colors.border }]}>
      <Text style={[styles.reasonLabel, { color: colors.textTertiary }]}>Effort</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.reasonChips}>
        {effort.levels.map((l) => {
          const on = l === level;
          return (
            <Pressable
              key={l}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              onPress={() => useSideChats.getState().setEffort(chatId, l)}
              style={[styles.reasonChip, { backgroundColor: on ? colors.accent : colors.surface, borderColor: on ? colors.accent : colors.border }]}
            >
              <Text style={{ color: on ? colors.accentFg : colors.textSecondary, fontSize: 12, fontWeight: '600' }}>{describeEffort(l)[0]}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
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

/** What the box holds for a chat, until it's sent. */
type Draft = { text: string; attachments: AttachmentPart[] };
const NO_DRAFT: Draft = { text: '', attachments: [] };

/** The chat's own composer, asking the side chat: the same box, models and gauges. */
function SideComposer({ chatId, busy, visible, onSend }: { chatId: string; busy: boolean; visible: boolean; onSend: () => void }) {
  const quotes = useSideChats((s) => sideChatOf(s, chatId).quotes);
  // Each chat's thread keeps its own unsent question.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const wide = useWideLayout();
  const draft = drafts[chatId] ?? NO_DRAFT;
  const change = (fn: (d: Draft) => Partial<Draft>) =>
    setDrafts((all) => {
      const d = all[chatId] ?? NO_DRAFT;
      return { ...all, [chatId]: { ...d, ...fn(d) } };
    });
  const input = useRef<TextInputInstance>(null);
  const progress = useSharedValue(1);

  const remote = isRemoteChat(chatId);
  // The side chat's own model when one is picked, else the chat's (see lib/sideChat).
  const active = useSettings(useShallow((s) => sideModelRef(s)));
  const friendly = useSettings((s) => s.friendlyModelNames);
  const effort = useSettings(useShallow((s) => resolveEffort(s, sideModelRef(s))));
  const pickedEffort = useSideChats((s) => sideChatOf(s, chatId).effort);
  const effortLevel = effort ? (pickedEffort && effort.levels.includes(pickedEffort) ? pickedEffort : effort.level) : undefined;
  const showUsage = useSettings((s) => s.contextUsage);
  // A remote chat's is its backend's, which doesn't answer here.
  const usage = useContextUsage(chatId, showUsage && !remote);
  const quota = useSubscriptionQuota(true);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Text picked from the chat with "Ask in side chat" (see SelectionMenu) opens the box to ask about it.
  const count = quotes.length;
  const lastCount = useRef(count);
  useEffect(() => {
    if (count > lastCount.current && visible) input.current?.focus();
    lastCount.current = count;
  }, [count, visible]);

  return (
    <View style={styles.composer} pointerEvents="box-none">
      <EdgeFade solid="bottom" style={StyleSheet.absoluteFill} />
      <Composer
        side
        desktop={wide}
        text={draft.text}
        onChangeText={(text) => change(() => ({ text }))}
        quotes={quotes}
        onRemoveQuote={(index) => useSideChats.getState().setQuotes(chatId, quotes.filter((_, i) => i !== index))}
        attachments={draft.attachments}
        onChangeAttachments={(next) => change((d) => ({ attachments: typeof next === 'function' ? next(d.attachments) : next }))}
        placeholder="Ask about this chat"
        inputRef={input}
        streaming={busy}
        onSend={(text, attachments) => {
          askSide(chatId, withQuotes(quotes, text), attachments);
          useSideChats.getState().setQuotes(chatId, []);
          change(() => ({ text: '' }));
          onSend();
        }}
        onStop={() => stopSide(chatId)}
        keyboardVisible
        hidden={!visible}
        effort={
          effort && active && effortLevel
            ? { ...effort, level: effortLevel, defaultLevel: defaultEffort(effort.levels), onChange: (level) => useSideChats.getState().setEffort(chatId, level) }
            : undefined
        }
        model={{
          title: (active && (friendly ? friendlyModelName(active.model) : '')) || active?.model || 'Choose model',
          brand: friendly && active ? brandOfModel(active.model) : undefined,
          onPress: () => setPickerOpen(true),
        }}
        context={usage}
        quota={quota}
        progress={progress}
        conversationId={chatId}
        remote={remote}
      />
      <ModelPicker visible={pickerOpen} onClose={() => setPickerOpen(false)} conversationId={chatId} local />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, height: TOOLBAR, paddingLeft: 12, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  reasonRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth },
  reasonLabel: { fontSize: 11.5, fontWeight: '600', letterSpacing: 0.3, textTransform: 'uppercase' },
  reasonChips: { gap: 6, alignItems: 'center' },
  reasonChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  about: { flex: 1, fontSize: 12.5 },
  thread: { paddingTop: 12, paddingBottom: 12 + COMPOSER_FADE },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 6 },
  emptyIcon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  emptyTitle: { fontSize: 14.5, fontWeight: '600' },
  emptyDetail: { fontSize: 13, textAlign: 'center', maxWidth: 260, lineHeight: 18 },
  // Over the foot of the thread, which fades out under it as the chat does under its own.
  composer: { marginTop: -COMPOSER_FADE, paddingTop: COMPOSER_FADE, paddingBottom: 20 },
});
