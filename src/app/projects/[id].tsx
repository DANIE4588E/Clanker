import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { memo, useCallback, useContext, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { deviceIcon, useChatMenu } from '@/components/ChatMenu';
import { ChatRowStatus, chatRowLabel, chatRowStatus } from '@/components/ChatRowStatus';
import { reportSendError } from '@/components/ChatScreen';
import { ComposerDock } from '@/components/ComposerDock';
import { WorkbenchToggle } from '@/components/desktop/workbench';
import { FileList } from '@/components/FileList';
import { ItemSync } from '@/components/ItemSync';
import { Opening } from '@/components/Opening';
import { ModelPicker, useChatOrchestrator } from '@/components/ModelPicker';
import type { MenuAnchor } from '@/components/ContextMenu';
import { openProjectChat, useProjectMenu } from '@/components/ProjectMenu';
import { submitMessage } from '@/lib/chat';
import { usePlaces } from '@/lib/devices/listing';
import { useRun } from '@/lib/devices/runs';
import { useWideLayout } from '@/lib/layout';
import { brandOfModel, friendlyModelName } from '@/lib/modelNames';
import { addSources, SOURCES_DIR } from '@/lib/projects';
import type { AttachmentPart } from '@/lib/providers';
import { BarContext, useBelowScreen } from '@/components/tabFrameContext';
import { useTheme } from '@/lib/theme';
import { useContextUsage } from '@/lib/usage';
import { useChatLayer } from '@/lib/useChatLayer';
import { projectWorkspace } from '@/lib/workspace';
import { chatPreview, useChatList, type Conversation } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { chatBox, useBox, useDrafts } from '@/store/drafts';
import { useSettings } from '@/store/settings';

type Tab = 'chats' | 'sources' | 'files';

const TABS: { key: Tab; label: string }[] = [
  { key: 'chats', label: 'Chats' },
  { key: 'sources', label: 'Sources' },
  { key: 'files', label: 'Files' },
];

// Room between the end of a list and the composer floating over it.
const LIST_GAP = 16;

/**
 * A project: its chats, the sources the user added, and the files in its workspace, with a
 * composer that starts a new chat in it.
 */
export default function ProjectScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // While this page is up, the chat about to be started is one in this project.
  useChatLayer({ currentId: null, newChatProjectId: id });
  return (
    <Opening label="Opening project…">
      <ProjectContent id={id} />
    </Opening>
  );
}

function ProjectContent({ id }: { id: string }) {
  const { colors } = useTheme();
  const project = useProjects((s) => s.projects[id]);
  const conversations = useChatList(id);
  const tools = useSettings((s) => s.tools);
  const [tab, setTab] = useState<Tab>('chats');
  const [added, setAdded] = useState(0);
  const { show, menu } = useProjectMenu({ onProjectPage: true, onDeleted: () => router.back() });
  const { show: showChatMenu, menu: chatMenu } = useChatMenu();
  const showArchived = useSettings((s) => s.showArchived);
  const workspace = useMemo(() => projectWorkspace(id), [id]);
  const showUsage = useSettings((s) => s.contextUsage);
  const usage = useContextUsage(null, showUsage);
  // The same box as a new chat in this project on the chat screen.
  const box = chatBox(null, id);
  const { text: draft, setText: setDraft, attachments, setAttachments } = useBox(box);
  const [composerBase, setComposerBase] = useState(0);
  const composerProgress = useSharedValue(0);
  // The keyboard's height, negative while it's up.
  const { height: keyboardHeight } = useReanimatedKeyboardAnimation();
  // It covers the tab bar too, whose height isn't the box's to clear.
  const below = useBelowScreen();
  const bar = useContext(BarContext);
  const under = bar ? below : 0;
  const keyboardPad = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -keyboardHeight.value - under) }), [under]);
  // On a desktop the model is picked in the composer, as on the chat screen.
  const wide = useWideLayout();
  const { run, online, hosted, active } = useRun(null);
  const { listed } = usePlaces();
  const friendly = useSettings((s) => s.friendlyModelNames);
  const [pickerOpen, setPickerOpen] = useState(false);
  const rawModel = active?.model ?? run?.name ?? 'Clanker';
  // A chat started from here runs on the Orchestrator picked on the page, when there is one: the
  // composer says the pair's name rather than one model's.
  const orchestrator = useChatOrchestrator(null);
  const pair = orchestrator.kind === 'ready' || orchestrator.kind === 'incomplete' ? orchestrator.pair : null;
  const modelTitle = pair ? pair.name : friendly && active ? friendlyModelName(rawModel) || rawModel : rawModel;
  const modelBrand = pair ? undefined : friendly && active ? brandOfModel(active.model) : undefined;

  // Starts the chat here and shows it streaming, over this page.
  const send = useCallback(
    (text: string, attachments: AttachmentPart[]) => {
      try {
        const chatId = submitMessage(null, text, attachments);
        useDrafts.getState().update(box, (b) => ({ ...b, text: '' }));
        openProjectChat(id, chatId, true);
      } catch (e) {
        // The box was emptied on send.
        setAttachments((prev) => [...attachments, ...prev]);
        reportSendError(e);
      }
    },
    [box, id, setAttachments]
  );

  // Pinned chats first and archived ones (when shown at all) last, the latest first within each.
  const chats = useMemo(() => {
    const rank = (c: { pinnedAt?: number; archivedAt?: number }) => (c.archivedAt ? 2 : c.pinnedAt ? 0 : 1);
    return Object.values(conversations)
      .filter((c) => c.projectId === id && listed(c) && (showArchived || !c.archivedAt))
      .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  }, [conversations, id, showArchived, listed]);

  // Kept in a folder on another computer: its files are there, and only its chats show here.
  const away = hosted && !online;
  // The same objects from one render to the next: the page renders with every letter typed in the
  // composer, and new ones had the header and every row of the list drawn again with it.
  const options = useMemo(
    () => ({
      title: project?.name,
      headerRight: () => (
        <View style={styles.headerRight}>
          <WorkbenchToggle />
          <Pressable
            onPress={(e) => project && show(project, { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
            hitSlop={10}
            accessibilityLabel="Project options"
          >
            <Feather name="more-vertical" size={22} color={colors.text} />
          </Pressable>
        </View>
      ),
    }),
    [project, show, colors]
  );
  const listStyle = useMemo(() => ({ paddingBottom: composerBase + LIST_GAP }), [composerBase]);
  const renderChat = useCallback(
    ({ item }: { item: Conversation }) => <ProjectChatRow chat={item} away={away} onMenu={showChatMenu} />,
    [away, showChatMenu]
  );

  if (!project) return <View style={{ flex: 1, backgroundColor: colors.background }} />;

  const pickSources = async () => {
    try {
      const { added: paths, failed } = await addSources(project.id);
      if (paths.length) setAdded((n) => n + 1);
      if (failed.length) Alert.alert(`Couldn't add ${failed.length === 1 ? 'a file' : 'some files'}`, failed.join('\n'));
    } catch (e) {
      Alert.alert('Could not add sources', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <Stack.Screen options={options} />

      {/* With KeyboardProvider mounted the window doesn't resize for the keyboard; this box pads
          for it, and the composer floats at its bottom as on the chat screen. The box runs to the
          tab bar (or the bottom of the screen), so what the keyboard covers above that is the padding. The avoiding view
          measured its place on screen instead to allow for the header, and in release builds it
          came up short, leaving the composer partly under the keyboard. */}
      <Animated.View style={[styles.container, keyboardPad]}>
        <View style={styles.container}>
          {hosted && run && (
            <View style={styles.host}>
              <Feather name={deviceIcon(run.device ?? {})} size={15} color={colors.textTertiary} />
              <Text style={[styles.hostText, { color: colors.textTertiary }]}>
                {online
                  ? `In a folder on ${run.name}. Chats run there, with its files.`
                  : `In a folder on ${run.name}, which can’t be reached right now. You can read the chats you’ve opened here before.`}
              </Text>
            </View>
          )}
          <ItemSync projectId={id} />
          <View style={[styles.tabs, hosted && styles.gone]} accessibilityRole="tablist">
            {TABS.map((t) => (
              <Pressable
                key={t.key}
                onPress={() => setTab(t.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === t.key }}
                style={[styles.tab, tab === t.key && { backgroundColor: colors.surface }]}
              >
                <Text style={[styles.tabText, { color: tab === t.key ? colors.text : colors.textTertiary }]}>{t.label}</Text>
              </Pressable>
            ))}
          </View>

          {(hosted || tab === 'chats') && (
            <FlatList
              data={chats}
              maxToRenderPerBatch={6}
              windowSize={7}
              keyExtractor={(c) => c.id}
              contentContainerStyle={listStyle}
              renderItem={renderChat}
              ListEmptyComponent={
                <View style={styles.empty}>
                  <Feather name="message-circle" size={28} color={colors.textTertiary} />
                  <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
                    Chats you start in this project appear here. They share its workspace, sources and instructions.
                  </Text>
                </View>
              }
            />
          )}

          {!hosted && tab === 'sources' && (
            <FileList
              workspace={workspace}
              under={SOURCES_DIR}
              refreshKey={added}
              contentContainerStyle={listStyle}
              empty="Add documents, spreadsheets, slides and other files for this project's chats to draw on."
              header={
                <Pressable
                  onPress={pickSources}
                  style={({ pressed }) => [styles.add, pressed && { opacity: 0.6 }]}
                  accessibilityRole="button"
                >
                  <View style={[styles.addIcon, { backgroundColor: colors.surface }]}>
                    <Feather name="plus" size={22} color={colors.text} />
                  </View>
                  <Text style={[styles.addText, { color: colors.text }]}>Add sources</Text>
                </Pressable>
              }
              footer={
                !tools ? (
                  <Text style={[styles.note, { color: colors.textTertiary }]}>
                    Chats read sources with the file tools. Turn on Files &amp; code in Settings so they can.
                  </Text>
                ) : undefined
              }
            />
          )}

          {!hosted && tab === 'files' && (
            <FileList
              workspace={workspace}
              exclude={SOURCES_DIR}
              contentContainerStyle={listStyle}
              empty="Files you attach in this project's chats and files the models create appear here."
              allowClear
            />
          )}

          <ComposerDock
            draft={draft}
            onChangeDraft={setDraft}
            attachments={attachments}
            onChangeAttachments={setAttachments}
            streaming={false}
            onSend={send}
            onStop={() => {}}
            usage={usage}
            progress={composerProgress}
            onBaseHeight={setComposerBase}
            model={wide ? { title: modelTitle, brand: modelBrand, backend: run?.name, onPress: () => setPickerOpen(true) } : undefined}
            onOpenModels={() => setPickerOpen(true)}
          />
        </View>
      </Animated.View>

      {menu}
      {chatMenu}
      <ModelPicker visible={pickerOpen} onClose={() => setPickerOpen(false)} conversationId={null} />
    </View>
  );
}

const ProjectChatRow = memo(function ProjectChatRow({
  chat,
  away,
  onMenu,
}: {
  chat: Conversation;
  away: boolean;
  onMenu: (chat: Conversation, anchor: MenuAnchor) => void;
}) {
  const { colors } = useTheme();
  const preview = chatPreview(chat);
  const status = chatRowStatus(chat, away);
  return (
    <Pressable
      accessibilityLabel={chatRowLabel(status, chat.title, preview)}
      onPress={() => openProjectChat(chat.projectId!, chat.id, true)}
      onLongPress={(e) => onMenu(chat, { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY })}
      style={({ pressed }) => [styles.chat, away && styles.away, pressed && { backgroundColor: colors.surfaceHover }]}
    >
      <View style={styles.chatHead}>
        <ChatRowStatus status={status} />
        <Text numberOfLines={1} style={[styles.chatTitle, { color: colors.text }]}>
          {chat.title}
        </Text>
        <ItemSync compact chatId={chat.id} off={chat.sync?.off} />
        {!!chat.pinnedAt && <MaterialCommunityIcons name="pin" size={16} color={colors.textTertiary} />}
        {!!chat.archivedAt && <Feather name="archive" size={15} color={colors.textTertiary} />}
      </View>
      {!!preview && (
        <Text numberOfLines={1} style={[styles.chatPreview, { color: colors.textSecondary }]}>
          {preview}
        </Text>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  host: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingTop: 4, paddingBottom: 10 },
  hostText: { flex: 1, fontSize: 14, lineHeight: 19 },
  gone: { display: 'none' },
  away: { opacity: 0.45 },
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 12 },
  tab: { paddingHorizontal: 18, paddingVertical: 9, borderRadius: 999 },
  tabText: { fontSize: 16, fontWeight: '500' },
  chat: { paddingHorizontal: 20, paddingVertical: 12, gap: 2 },
  chatHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  chatTitle: { fontSize: 17, flexShrink: 1 },
  chatPreview: { fontSize: 15 },
  empty: { alignItems: 'center', gap: 12, paddingVertical: 48, paddingHorizontal: 32 },
  emptyText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  add: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 4, marginBottom: 16 },
  addIcon: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  addText: { fontSize: 17 },
  note: { fontSize: 13, lineHeight: 18, marginTop: 16, marginHorizontal: 12 },
});
