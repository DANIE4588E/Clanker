import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type HostInstance, type ScrollViewInstance, type ViewStyle } from 'react-native';
import { ContextMenu, type MenuAnchor, type MenuItem } from '@/components/ContextMenu';
import { HorizontalScroll } from '@/components/HorizontalScroll';
import { useOpenChat } from '@/components/openChat';
import { useWebImagePaste } from '@/components/useWebImagePaste';
import { attachmentUri, deleteAttachment, importBlobs, pickImages } from '@/lib/attachments';
import { boardKeyFor, boardProject } from '@/lib/board';
import { startHostTask } from '@/lib/devices/hosted';
import { startTask } from '@/lib/chat';
import { projectHost } from '@/lib/devices/owner';
import type { ImagePart } from '@/lib/providers';
import { useTheme } from '@/lib/theme';
import { columnTasks, COLUMNS, DEFAULT_MAX_RUNNING, EMPTY_BOARD, useBoards, type Column, type Task } from '@/store/boards';
import { isWorking, useChats } from '@/store/chats';
import { selfDeviceId } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { useWorkbench } from '@/store/workbench';
import { useWideLayout } from '@/lib/layout';
import { friendlyModelName } from '@/lib/modelNames';
import { resolveTaskModel, useSettings, type ModelRef } from '@/store/settings';

/**
 * The workbench's Board tab: the task board (Kanban) of what's on screen. A project's chats and its
 * page share the project's board; a chat outside one has its own (see lib/board). Cards are dragged
 * between columns, edited in place, and Ready ones started in a chat of their own.
 */

const COLUMN_WIDTH = 232;

/** The board of what's on screen, by the workbench's key: null for a chat not started yet outside a project. */
function useScreenBoard(): { key: string; label: string; projectId?: string } | null {
  const wbKey = useWorkbench((s) => s.key);
  const chatId = wbKey.startsWith('chat:') ? wbKey.slice('chat:'.length) : null;
  const projectFromKey = wbKey.match(/(?:^|:)project:(.+)$/)?.[1];
  const key = useChats((s) => {
    const c = chatId ? s.conversations[chatId] : undefined;
    if (c) return boardKeyFor(c);
    return projectFromKey ? `project:${projectFromKey}` : null;
  });
  const projectId = key ? boardProject(key) : undefined;
  const projectName = useProjects((s) => (projectId ? s.projects[projectId]?.name : undefined));
  const chatTitle = useChats((s) => (key?.startsWith('chat:') ? s.conversations[key.slice(5)]?.title : undefined));
  return useMemo(
    () => (key ? { key, label: projectName ?? chatTitle ?? 'This chat', ...(projectId ? { projectId } : {}) } : null),
    [key, projectName, chatTitle, projectId]
  );
}

type Drag = { id: string; column: Column; index: number } | null;

export function BoardTab() {
  const { colors } = useTheme();
  const screen = useScreenBoard();
  const wide = useWideLayout();
  const [stage, setStage] = useState<Column>('backlog');
  const columns = useRef<ScrollViewInstance>(null);
  const board = useBoards((s) => (screen ? s.boards[screen.key] : undefined)) ?? EMPTY_BOARD;
  const host = useProjects((s) => (screen?.projectId ? projectHost(s.projects[screen.projectId]) : undefined));
  // What went wrong, with the board it went wrong on: another board on screen doesn't show it.
  const [failed, setFailed] = useState<{ key: string; text: string } | null>(null);
  const [adding, setAdding] = useState<Column | null>(null);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; task: Task } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [hint, setHint] = useState<Drag>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const dragged = useRef(false);
  const openChat = useOpenChat();

  if (!screen) {
    return (
      <View style={styles.empty}>
        <View style={[styles.emptyIcon, { backgroundColor: colors.surface }]}>
          <Feather name="trello" size={22} color={colors.textSecondary} />
        </View>
        <Text style={{ fontSize: 16, fontWeight: '600', color: colors.text }}>Task board</Text>
        <Text style={[styles.emptyText, { color: colors.textSecondary }]}>Start a chat to plan tasks here, or open a project to use its shared board.</Text>
      </View>
    );
  }
  const key = screen.key;
  const boards = () => useBoards.getState();
  const autoOn = !!board.autoStart;
  const max = board.maxRunning ?? DEFAULT_MAX_RUNNING;
  // A folder project's tasks start on its computer, which runs auto-start for it.
  const runner = host ?? selfDeviceId();
  const remote = !!host && host !== selfDeviceId();

  const error = failed?.key === key ? failed.text : null;
  const setError = (text: string | null) => setFailed(text ? { key, text } : null);
  const run = (fn: () => void) => {
    try {
      setError(null);
      fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const start = (task: Task) => run(() => {
    if (!remote) return void startTask(key, task.id);
    void startHostTask(runner, key, task.id, task.updatedAt).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  });

  const menuItems = (task: Task): MenuItem[] => [
    { label: 'Edit', icon: { feather: 'edit-2' }, onPress: () => setEditing(task.id) },
    ...(task.column !== 'progress' ? [{ label: 'Start in a new chat', icon: { feather: 'play' as const }, onPress: () => start(task) }] : []),
    ...(task.chatId ? [{ label: 'Open its chat', icon: { feather: 'message-square' as const }, onPress: () => openChat(task.chatId!) }] : []),
    ...COLUMNS.filter((c) => c.id !== task.column).map(
      (c, i): MenuItem => ({ label: `Move to ${c.title}`, icon: { feather: 'corner-down-right' }, onPress: () => run(() => boards().moveTask(key, task.id, c.id)), separated: i === 0 })
    ),
    { label: 'Delete', icon: { feather: 'trash-2' }, destructive: true, separated: true, onPress: () => run(() => boards().deleteTask(key, task.id)) },
  ];

  /** Drags a card by the pointer: past a few pixels a ghost follows it and the column under it shows where it lands. */
  const startDrag = (e: unknown, task: Task) => {
    const down = (e as { nativeEvent?: PointerEvent }).nativeEvent ?? (e as PointerEvent);
    if (!wide || typeof document === 'undefined' || down.button !== 0) return;
    if (down.target instanceof Element && down.target.closest('[role="button"], input, textarea')) return;
    const sx = down.clientX;
    const sy = down.clientY;
    let ghost: HTMLElement | null = null;
    let drop: Drag = null;
    let frame = 0;
    let at = { x: sx, y: sy };
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };
    const paint = () => {
      frame = 0;
      if (!ghost) {
        if (Math.hypot(at.x - sx, at.y - sy) < 5) return;
        ghost = document.createElement('div');
        ghost.textContent = task.title;
        Object.assign(ghost.style, {
          position: 'fixed', zIndex: '9999', pointerEvents: 'none', maxWidth: `${COLUMN_WIDTH - 24}px`, padding: '8px 10px',
          borderRadius: '8px', font: '13px system-ui, sans-serif', color: colors.text, background: colors.popover,
          border: `1px solid ${colors.border}`, boxShadow: '0 6px 20px rgba(0,0,0,0.25)', opacity: '0.95',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        });
        document.body.appendChild(ghost);
        body.cursor = 'grabbing';
        body.userSelect = 'none';
      }
      ghost.style.left = `${at.x + 10}px`;
      ghost.style.top = `${at.y + 6}px`;
      drop = dropAt(at.x, at.y, task.id);
      setHint((h) => (h?.column === drop?.column && h?.index === drop?.index ? h : drop));
    };
    const onMove = (m: PointerEvent) => {
      at = { x: m.clientX, y: m.clientY };
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const onEnd = (event: Event) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      window.removeEventListener('blur', onEnd);
      cancelAnimationFrame(frame);
      if (!ghost) return;
      (ghost as HTMLElement).remove();
      body.cursor = before.cursor;
      body.userSelect = before.userSelect;
      setHint(null);
      dragged.current = true;
      setTimeout(() => (dragged.current = false), 0);
      if (event.type === 'pointerup' && drop) {
        const target = drop;
        run(() => boards().moveTask(key, task.id, target.column, target.index));
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('blur', onEnd);
  };

  return (
    <View style={styles.flex}>
      <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        <Text numberOfLines={1} style={[styles.about, { color: colors.textSecondary }]}>
          {screen.label}
        </Text>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Automatically start ready tasks in new chats"
          accessibilityState={{ checked: autoOn }}
          onPress={() => run(() => boards().setAutoStart(key, autoOn ? null : runner))}
          style={({ hovered }: { hovered?: boolean }) => [styles.chip, { borderColor: autoOn ? colors.accent : colors.border }, hovered && { backgroundColor: colors.surfaceHover }]}
          {...({ title: 'Start Ready tasks on their own, each in a new chat' } as object)}
        >
          <Feather name="zap" size={12} color={autoOn ? colors.accentText : colors.textTertiary} />
          <Text style={[styles.chipText, { color: autoOn ? colors.accentText : colors.textSecondary }]}>{autoOn ? 'Auto-start on' : 'Auto-start'}</Text>
        </Pressable>
        {autoOn && (
          <View style={[styles.stepper, { borderColor: colors.border }]} {...({ title: 'How many tasks run at once' } as object)}>
            <IconButton icon="minus" label="Fewer at once" onPress={() => run(() => boards().setMaxRunning(key, max - 1))} disabled={max <= 1} />
            <Text style={[styles.chipText, { color: colors.text }]}>{max}</Text>
            <IconButton icon="plus" label="More at once" onPress={() => run(() => boards().setMaxRunning(key, max + 1))} disabled={max >= 10} />
          </View>
        )}
        <Pressable accessibilityRole="button" onPress={() => {
          columns.current?.scrollTo({ x: 0 });
          setAdding(wide ? 'backlog' : stage);
        }} style={({ pressed }) => [styles.newTask, { backgroundColor: colors.sendBg }, pressed && { opacity: 0.75 }]}>
          <Feather name="plus" size={15} color={colors.sendFg} />
          <Text style={{ fontWeight: '500', color: colors.sendFg, fontSize: 13 }}>Add task</Text>
        </Pressable>
      </View>
      {(error || board.autoError) && (
        <View style={[styles.banner, { backgroundColor: colors.dangerBg }]}>
          <Feather name="alert-circle" size={13} color={colors.danger} />
          <Text style={[styles.bannerText, { color: colors.danger }]}>{error ?? `Auto-start: ${board.autoError}`}</Text>
          <IconButton icon="x" label="Dismiss" onPress={() => (error ? setError(null) : boards().setAutoError(key, undefined))} />
        </View>
      )}
      {!wide && (
        <View>
          {/* Swipes here scroll the chips, not the drawer it's in. */}
          <HorizontalScroll contentContainerStyle={styles.stages}>
            {COLUMNS.map(({ id, title }) => (
              <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: stage === id }}
                onPress={() => setStage(id)} style={[styles.stage, stage === id && { backgroundColor: colors.surfaceHover }]}>
                <Text style={{ color: stage === id ? colors.text : colors.textSecondary, fontWeight: '500' }}>{title}</Text>
                <Text style={{ color: colors.textSecondary }}>{columnTasks(board, id).length}</Text>
              </Pressable>
            ))}
          </HorizontalScroll>
        </View>
      )}
      <ScrollView ref={columns} horizontal scrollEnabled={wide} style={styles.flex} contentContainerStyle={styles.columns} keyboardShouldPersistTaps="handled">
        {COLUMNS.map(({ id, title }) => (
          <BoardColumn
            key={id}
            hidden={!wide && stage !== id}
            compact={!wide}
            column={id}
            title={title}
            tasks={columnTasks(board, id)}
            hint={hint?.column === id ? hint.index : null}
            adding={adding === id}
            editing={editing}
            onAdd={() => setAdding(id)}
            onAdded={(draft) => {
              if (draft) run(() => boards().addTask(key, { ...draft, column: id, by: 'user' }));
              setAdding(null);
            }}
            onEdit={setEditing}
            onSave={(task, draft) => {
              run(() => boards().updateTask(key, task.id, draft));
              setEditing(null);
            }}
            onStart={start}
            onView={setViewing}
            onMenu={(task, anchor) => setMenu({ task, anchor })}
            onDragStart={startDrag}
            wasDragged={() => dragged.current}
          />
        ))}
      </ScrollView>
      <ImageViewer file={viewing} onClose={() => setViewing(null)} />
      <ContextMenu anchor={menu?.anchor ?? null} items={menu ? menuItems(menu.task) : []} onClose={() => setMenu(null)} />
    </View>
  );
}

/** Where a card dropped at (x, y) lands: the column under the pointer, before the first card whose middle is below it. */
function dropAt(x: number, y: number, dragging: string): Drag {
  const col = document.elementsFromPoint(x, y).map((el) => (el as HTMLElement).closest<HTMLElement>('[data-kb-col]')).find(Boolean);
  const column = col?.dataset.kbCol as Column | undefined;
  if (!col || !column) return null;
  const cards = [...col.querySelectorAll<HTMLElement>('[data-kb-card]')].filter((c) => c.dataset.kbCard !== dragging);
  let index = cards.length;
  for (let i = 0; i < cards.length; i++) {
    const r = cards[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) {
      index = i;
      break;
    }
  }
  return { id: dragging, column, index };
}

function IconButton({ icon, label, onPress, disabled }: { icon: keyof typeof Feather.glyphMap; label: string; onPress: () => void; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ hovered }: { hovered?: boolean }) => [styles.icon, hovered && !disabled && { backgroundColor: colors.surfaceHover }, disabled && { opacity: 0.4 }]}
      {...({ title: label } as object)}
    >
      <Feather name={icon} size={14} color={colors.textSecondary} />
    </Pressable>
  );
}

/** What a task's editor gives back. */
type Draft = { title: string; notes: string; images: ImagePart[]; model: ModelRef | undefined };

type ColumnProps = {
  hidden: boolean;
  compact: boolean;
  column: Column;
  title: string;
  tasks: Task[];
  /** Where a dragged card would land in this column, or null. */
  hint: number | null;
  adding: boolean;
  editing: string | null;
  onAdd: () => void;
  /** Null when it was cancelled. */
  onAdded: (draft: Draft | null) => void;
  onEdit: (id: string | null) => void;
  onSave: (task: Task, draft: Draft) => void;
  onStart: (task: Task) => void;
  /** Shows one of a task's images large, by its file. */
  onView: (file: string) => void;
  onMenu: (task: Task, anchor: MenuAnchor) => void;
  onDragStart: (e: unknown, task: Task) => void;
  wasDragged: () => boolean;
};

function BoardColumn(props: ColumnProps) {
  const { colors } = useTheme();
  const list = useRef<ScrollViewInstance>(null);
  const { column, title, tasks, hint, adding } = props;
  const caret = <View style={[styles.caret, { backgroundColor: colors.accent }]} />;
  return (
    <View style={[styles.column, props.compact && styles.compactColumn, props.hidden && { display: 'none' }, { backgroundColor: colors.sidebar, borderColor: hint != null ? colors.accent : colors.border }]} {...({ dataSet: { kbCol: column } } as object)}>
      {!props.compact && <View style={styles.columnHead}>
        <Feather name={stageIcons[column]} size={15} color={column === 'progress' ? colors.accentText : colors.textSecondary} />
        <Text style={[styles.columnTitle, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.count, { color: colors.textTertiary }]}>{tasks.length}</Text>
        <View style={styles.flexRow} />
        <IconButton icon="plus" label={`Add a task to ${title}`} onPress={props.onAdd} />
      </View>}
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.flex} contentContainerStyle={styles.cards}
        ref={list} onContentSizeChange={() => { if (adding) list.current?.scrollToEnd(); }}>
        {tasks.map((task, i) => (
          <View key={task.id}>
            {hint === i && caret}
            {props.editing === task.id ? (
              <TaskEditor initial={task} onView={props.onView} onDone={(draft) => (draft ? props.onSave(task, draft) : props.onEdit(null))} />
            ) : (
              <Card task={task} {...props} />
            )}
          </View>
        ))}
        {hint != null && hint >= tasks.length && caret}
        {adding ? (
          <TaskEditor onView={props.onView} onDone={props.onAdded} />
        ) : (
          !tasks.length && <Text style={[styles.none, { color: colors.textTertiary }]}>{EMPTY_TEXT[column]}</Text>
        )}
      </ScrollView>
    </View>
  );
}

const stageIcons = { backlog: 'inbox', ready: 'play-circle', progress: 'clock', review: 'eye', done: 'check-circle' } as const;

const EMPTY_TEXT: Record<Column, string> = {
  backlog: 'Collect ideas and tasks here.',
  ready: 'Start a ready task to give it a chat of its own.',
  progress: 'Tasks a chat is working on.',
  review: 'Finished work to check.',
  done: 'Checked and done.',
};

function Card({ task, onStart, onView, onMenu, onDragStart, onEdit, wasDragged }: ColumnProps & { task: Task }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  // The card needs only presence and status, not every token of the linked chat.
  const chat = useChats((s) => {
    const conversation = task.chatId ? s.conversations[task.chatId] : undefined;
    return conversation && (isWorking(conversation) ? 'working' : 'idle');
  });
  const openChat = useOpenChat();
  const working = chat === 'working';
  const startable = task.column === 'ready' || task.column === 'backlog';
  return (
    <View
      {...({ dataSet: { kbCard: task.id } } as object)}
      onPointerDown={(e: unknown) => onDragStart(e, task)}
      style={[styles.card, { backgroundColor: colors.background, borderColor: colors.border }, { cursor: 'grab' } as ViewStyle]}
      {...({ onContextMenu: (e: MouseEvent) => (e.preventDefault(), onMenu(task, { x: e.clientX, y: e.clientY })) } as object)}
    >
      <Text
        onPress={() => !wasDragged() && setOpen((o) => !o)}
        {...({ onDoubleClick: () => onEdit(task.id) } as object)}
        style={[styles.cardTitle, { color: colors.text }]}
        numberOfLines={open ? undefined : 3}
      >
        {task.title}
      </Text>
      {!!task.notes && (
        <Text style={[styles.cardNotes, { color: colors.textSecondary }]} numberOfLines={open ? undefined : 2}>
          {task.notes}
        </Text>
      )}
      {!!task.images?.length && <Thumbs images={task.images} onView={(file) => !wasDragged() && onView(file)} />}
      {task.model && <ModelLabel model={task.model} />}
      {open && !!task.result && (
        <View style={[styles.result, { backgroundColor: colors.surface }]}>
          <Text style={[styles.cardNotes, { color: colors.textSecondary }]} selectable>
            {task.result}
          </Text>
        </View>
      )}
      <View style={styles.cardFoot}>
        {task.chatId ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => chat && openChat(task.chatId!)}
            style={({ hovered }: { hovered?: boolean }) => [styles.chatLink, hovered && { backgroundColor: colors.surfaceHover }]}
            {...({ title: chat ? 'Open its chat' : 'Its chat is on another device or gone' } as object)}
          >
            <View style={[styles.dot, { backgroundColor: working ? colors.success : colors.textTertiary }]} />
            <Text numberOfLines={1} style={[styles.chatText, { color: colors.textSecondary }]}>
              {chat ? (working ? 'Working' : 'Chat') : 'Chat elsewhere'}
            </Text>
          </Pressable>
        ) : task.by === 'agent' ? (
          <Text style={[styles.by, { color: colors.textTertiary }]}>Added by an agent</Text>
        ) : null}
        <View style={styles.flexRow} />
        {startable && (
          <Pressable
            accessibilityRole="button"
            onPress={() => onStart(task)}
            style={({ hovered }: { hovered?: boolean }) => [styles.start, { borderColor: colors.border }, hovered && { backgroundColor: colors.surfaceHover }]}
            {...({ title: 'Start it in a new chat' } as object)}
          >
            <Feather name="play" size={11} color={colors.accentText} />
            <Text style={[styles.startText, { color: colors.accentText }]}>Start</Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="More"
          onPress={(e) => {
            const n = e.nativeEvent as unknown as { pageX?: number; pageY?: number; clientX?: number; clientY?: number };
            onMenu(task, { x: n.clientX ?? n.pageX ?? 0, y: n.clientY ?? n.pageY ?? 0 });
          }}
          style={({ hovered }: { hovered?: boolean }) => [styles.icon, hovered && { backgroundColor: colors.surfaceHover }]}
        >
          <Feather name="more-horizontal" size={14} color={colors.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

/** A task's images, small; pressing one shows it large. With `onRemove`, each can be taken off. */
function Thumbs({ images, onView, onRemove, loading }: { images: ImagePart[]; onView: (file: string) => void; onRemove?: (image: ImagePart) => void; loading?: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={styles.thumbs}>
      {images.map((img, i) => (
        <View key={img.file}>
          <Pressable accessibilityRole="imagebutton" accessibilityLabel={`Image ${i + 1}`} onPress={() => onView(img.file)}>
            <Image source={{ uri: attachmentUri(img.file) }} style={[styles.thumb, { backgroundColor: colors.surface, borderColor: colors.border }]} contentFit="cover" />
          </Pressable>
          {onRemove && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove image ${i + 1}`}
              onPress={() => onRemove(img)}
              style={[styles.unthumb, { backgroundColor: colors.text }]}
              {...({ title: 'Remove image' } as object)}
            >
              <Feather name="x" size={10} color={colors.background} />
            </Pressable>
          )}
        </View>
      ))}
      {loading && (
        <View style={[styles.thumb, styles.center, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <ActivityIndicator size="small" color={colors.textTertiary} />
        </View>
      )}
    </View>
  );
}

/** An image over the whole window; a press anywhere, or Escape, closes it. */
function ImageViewer({ file, onClose }: { file: string | null; onClose: () => void }) {
  return (
    <Modal visible={!!file} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.viewer} onPress={onClose} accessibilityLabel="Close image">
        {file && <Image source={{ uri: attachmentUri(file) }} style={styles.viewed} contentFit="contain" />}
      </Pressable>
    </Modal>
  );
}

const discard = (images: ImagePart[]) => {
  for (const i of images) deleteAttachment(i.file);
};

/**
 * Title, notes and images of a new task, or of one being edited. Enter in the title saves; Escape
 * cancels. Images are pasted in anywhere, or picked. One that's added and not saved is deleted here;
 * one taken off a saved task is deleted by the store, once that's saved.
 */
function TaskEditor({ initial, onDone, onView }: { initial?: Task; onDone: (draft: Draft | null) => void; onView: (file: string) => void }) {
  const { colors } = useTheme();
  const [title, setTitle] = useState(initial?.title ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [images, setImages] = useState<ImagePart[]>(initial?.images ?? []);
  const [model, setModel] = useState<ModelRef | undefined>(initial?.model);
  const [modelMenu, setModelMenu] = useState<MenuAnchor | null>(null);
  const modelItems = useModelItems(model, setModel);
  const [importing, setImporting] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const box = useRef<HostInstance>(null);
  /** Images brought in here and not saved yet. */
  const added = useRef<ImagePart[]>([]);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      discard(added.current);
      added.current = [];
    };
  }, []);

  const bringIn = async (load: () => Promise<ImagePart[]>) => {
    setFailed(null);
    setImporting((n) => n + 1);
    try {
      const parts = await load();
      // Closed meanwhile: nothing is left to hold them.
      if (gone.current) return discard(parts);
      added.current = [...added.current, ...parts];
      setImages((now) => [...now, ...parts]);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting((n) => n - 1);
    }
  };
  useWebImagePaste(box, (blobs) => void bringIn(() => importBlobs(blobs)));
  const remove = (image: ImagePart) => {
    setImages((now) => now.filter((i) => i.file !== image.file));
    if (!added.current.includes(image)) return;
    added.current = added.current.filter((i) => i !== image);
    discard([image]);
  };

  const canSave = !!title.trim() && !importing;
  const save = () => {
    if (!canSave) return;
    added.current = [];
    onDone({ title: title.trim(), notes: notes.trim(), images, model });
  };
  const cancel = () => onDone(null);
  const keys = { onKeyPress: (e: { nativeEvent: { key: string } }) => e.nativeEvent.key === 'Escape' && cancel() };
  return (
    <View ref={box} style={[styles.card, { backgroundColor: colors.background, borderColor: colors.accent }]}>
      <TextInput
        autoFocus
        value={title}
        onChangeText={setTitle}
        onSubmitEditing={save}
        placeholder="Task title"
        placeholderTextColor={colors.textTertiary}
        style={[styles.input, styles.cardTitle, { color: colors.text }]}
        {...keys}
      />
      <TextInput
        value={notes}
        onChangeText={setNotes}
        multiline
        placeholder="Notes, files or acceptance criteria"
        placeholderTextColor={colors.textTertiary}
        style={[styles.input, styles.notesInput, { color: colors.text, borderColor: colors.border }]}
        {...keys}
      />
      {(images.length > 0 || importing > 0) && <Thumbs images={images} onView={onView} onRemove={remove} loading={importing > 0} />}
      {failed && <Text style={[styles.cardNotes, { color: colors.danger }]}>{failed}</Text>}
      <ModelButton model={model} onPress={setModelMenu} />
      <View style={styles.cardFoot}>
        <IconButton icon="image" label="Add images (or paste them)" onPress={() => void bringIn(() => pickImages('library'))} />
        <View style={styles.flexRow} />
        <Pressable accessibilityRole="button" onPress={cancel} style={({ hovered }: { hovered?: boolean }) => [styles.start, { borderColor: colors.border }, hovered && { backgroundColor: colors.surfaceHover }]}>
          <Text style={[styles.startText, { color: colors.textSecondary }]}>Cancel</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!canSave}
          onPress={save}
          style={[styles.start, { backgroundColor: colors.accent, borderColor: colors.accent }, !canSave && { opacity: 0.5 }]}
        >
          <Text style={[styles.startText, { color: colors.accentFg }]}>{initial ? 'Save' : 'Add'}</Text>
        </Pressable>
      </View>
      <ContextMenu anchor={modelMenu} items={modelItems} onClose={() => setModelMenu(null)} />
    </View>
  );
}

/** A model's name as the app shows names: friendly, or the raw id. */
function useModelName(ref: ModelRef | undefined) {
  const friendly = useSettings((s) => s.friendlyModelNames);
  if (!ref) return '';
  return (friendly && friendlyModelName(ref.model)) || ref.model;
}

/**
 * The models a task can start on: "Default" (whichever model is picked when it starts) and every
 * model set up here, the chosen one checked. One offered by two providers says whose.
 */
function useModelItems(chosen: ModelRef | undefined, onPick: (ref: ModelRef | undefined) => void): MenuItem[] {
  const endpoints = useSettings((s) => s.endpoints);
  const friendly = useSettings((s) => s.friendlyModelNames);
  return useMemo(() => {
    const name = (m: string) => (friendly && friendlyModelName(m)) || m;
    const all = endpoints.flatMap((e) => e.models.map((m) => ({ e, m, label: name(m) })));
    const count = new Map<string, number>();
    for (const c of all) count.set(c.label, (count.get(c.label) ?? 0) + 1);
    const items: MenuItem[] = [
      { label: 'Default model', icon: { feather: 'corner-down-right' }, selected: !chosen, onPress: () => onPick(undefined) },
      ...all.map(({ e, m, label }, i): MenuItem => ({
        label: (count.get(label) ?? 0) > 1 ? `${label} \u00b7 ${e.name}` : label,
        icon: { feather: 'cpu' },
        selected: chosen?.endpointId === e.id && chosen.model === m,
        separated: i === 0,
        onPress: () => onPick({ endpointId: e.id, model: m }),
      })),
    ];
    // A choice whose model is gone from here still shows, so it can be seen and changed.
    if (chosen && !all.some(({ e, m }) => e.id === chosen.endpointId && m === chosen.model)) {
      items.splice(1, 0, { label: `${name(chosen.model)} (not set up here)`, icon: { feather: 'alert-circle' }, selected: true, onPress: () => onPick(chosen) });
    }
    return items;
  }, [endpoints, friendly, chosen, onPick]);
}

/** The editor's model chip: which model the task's chat will use. */
function ModelButton({ model, onPress }: { model: ModelRef | undefined; onPress: (anchor: MenuAnchor) => void }) {
  const { colors } = useTheme();
  const name = useModelName(model);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={model ? `Model: ${name}. Change it` : 'Choose the model its chat uses'}
      onPress={(e) => {
        const n = e.nativeEvent as unknown as { pageX?: number; pageY?: number; clientX?: number; clientY?: number };
        onPress({ x: n.clientX ?? n.pageX ?? 0, y: n.clientY ?? n.pageY ?? 0 });
      }}
      style={({ hovered }: { hovered?: boolean }) => [styles.modelChip, { borderColor: colors.border }, hovered && { backgroundColor: colors.surfaceHover }]}
      {...({ title: 'The model the chat started on this task uses' } as object)}
    >
      <Feather name="cpu" size={12} color={model ? colors.text : colors.textTertiary} />
      <Text numberOfLines={1} style={[styles.modelChipText, { color: model ? colors.text : colors.textSecondary }]}>
        {model ? name : 'Default model'}
      </Text>
      <Feather name="chevron-down" size={12} color={colors.textTertiary} />
    </Pressable>
  );
}

/** A card's model, when it has its own; marked when it isn't set up on this device. */
function ModelLabel({ model }: { model: ModelRef }) {
  const { colors } = useTheme();
  const name = useModelName(model);
  const here = useSettings((s) => !!resolveTaskModel(s.endpoints, model));
  const color = here ? colors.textTertiary : colors.danger;
  return (
    <View style={styles.modelLabel} {...({ title: here ? 'Its chat uses this model' : 'This model isn\u2019t set up on this device' } as object)}>
      <Feather name="cpu" size={11} color={color} />
      <Text numberOfLines={1} style={[styles.by, { color }]}>
        {name}
        {here ? '' : ' (not set up here)'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minHeight: 0 },
  flexRow: { flex: 1 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 54, paddingLeft: 12, paddingRight: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  about: { flex: 1, fontSize: 12.5 },
  stages: { paddingHorizontal: 8, paddingTop: 8, gap: 4 },
  stage: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 12, minHeight: 42, borderRadius: 10 },
  newTask: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 36, borderRadius: 9, paddingHorizontal: 10 },
  emptyIcon: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 14, marginBottom: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 36, paddingHorizontal: 8, borderRadius: 9, borderWidth: 1 },
  chipText: { fontSize: 12 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 36, borderRadius: 9, borderWidth: 1, paddingHorizontal: 2 },
  icon: { width: 34, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 6, paddingVertical: 4 },
  bannerText: { flex: 1, fontSize: 12 },
  columns: { flexDirection: 'row', gap: 8, padding: 8, alignItems: 'stretch', flexGrow: 1 },
  column: { width: COLUMN_WIDTH, borderRadius: 10, borderWidth: 1, paddingTop: 4, minHeight: 0 },
  compactColumn: { width: undefined, flex: 1, paddingTop: 10, borderWidth: 0, borderRadius: 14 },
  columnHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 10, paddingRight: 4, height: 40 },
  columnTitle: { fontSize: 14, fontWeight: '600' },
  count: { fontSize: 12 },
  cards: { gap: 8, paddingHorizontal: 8, paddingBottom: 8 },
  none: { fontSize: 13, paddingHorizontal: 8, paddingVertical: 10, lineHeight: 19 },
  caret: { height: 2, borderRadius: 1, marginVertical: -4 },
  card: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 6 },
  cardTitle: { fontSize: 14, fontWeight: '500', lineHeight: 20 },
  cardNotes: { fontSize: 13, lineHeight: 18 },
  thumbs: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  // Presses go to what's around it, so dragging a card by its image drags the card, not the picture.
  thumb: { width: 48, height: 48, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, pointerEvents: 'none' },
  unthumb: { position: 'absolute', top: -4, right: -4, width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  center: { alignItems: 'center', justifyContent: 'center' },
  viewer: { flex: 1, padding: 32, backgroundColor: 'rgba(0,0,0,0.8)', cursor: 'zoom-out' } as object,
  viewed: { flex: 1 },
  result: { borderRadius: 6, padding: 6 },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2, minHeight: 24 },
  chatLink: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 22, paddingHorizontal: 6, borderRadius: 6, maxWidth: 120 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  chatText: { fontSize: 11.5 },
  by: { fontSize: 11.5 },
  start: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 34, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1 },
  startText: { fontSize: 13, fontWeight: '500' },
  modelChip: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 5, height: 30, maxWidth: '100%', paddingHorizontal: 8, borderRadius: 6, borderWidth: 1 },
  modelChipText: { fontSize: 12, flexShrink: 1 },
  modelLabel: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  input: { padding: 0, outlineStyle: 'none' } as object,
  notesInput: { fontSize: 12, lineHeight: 16, minHeight: 48, borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, padding: 6 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  emptyText: { maxWidth: 280, fontSize: 14, textAlign: 'center', lineHeight: 18 },
});
