import Feather from '@expo/vector-icons/Feather';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '@/lib/theme';
import type { Conversation } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { moveChat } from './ChatMenu';

/**
 * Dragging a chat in the desktop's chat panel into a project, or out of one. Rows say what a drop
 * on them means with a `data-drop` attribute (see dropProps), found under the pointer as it moves:
 * a project's id to move the chat into it, LOOSE to take it out of its project, or empty for a
 * place a drop does nothing, which also stops the search at the rows around it.
 */
export const LOOSE = 'loose';

/** Props giving a view what a chat dropped on it does: a project's id, LOOSE, or '' for nothing. */
export const dropProps = (value: string) => ({ dataSet: { drop: value } }) as object;

/** Where a dragged chat would go if dropped now: into a project, or (null) out of its own. */
export type DropTarget = { projectId: string | null };

export type ChatDrag = {
  chat: Conversation;
  target: DropTarget | null;
  /** Where the pointer was when the drag began, for the card that follows it. */
  x: number;
  y: number;
};

/** How far the pointer moves before a press on a chat becomes a drag. */
const DRAG_START = 6;

/** Whether a chat is being dragged now: a long press during a drag shouldn't open its menu. */
let dragActive = false;
export const isDragging = () => dragActive;

function dropAt(chat: Conversation, x: number, y: number): DropTarget | null {
  const value = document.elementFromPoint(x, y)?.closest('[data-drop]')?.getAttribute('data-drop');
  if (!value) return null;
  const projectId = value === LOOSE ? null : value;
  // Not where it already is, and not into a project deleted since the list was drawn.
  if ((chat.projectId ?? null) === projectId) return null;
  if (projectId && !useProjects.getState().projects[projectId]) return null;
  return { projectId };
}

/** The click a drag ends with isn't a click on what it ended over, nor on the chat dragged. */
function swallowNextClick() {
  const stop = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', stop, true), 0);
}

/**
 * The drag under way, if any, and `begin` for a chat row's pointerdown. The state changes only when
 * the drag starts, ends or finds another target, not as the pointer moves, so the list behind it
 * isn't redrawn on every move.
 */
export function useChatDrag() {
  const [drag, setDrag] = useState<ChatDrag | null>(null);

  const begin = useCallback((chat: Conversation, down: PointerEvent) => {
    // A mouse or pen's main button; a finger scrolls the list instead.
    if (down.button !== 0 || down.pointerType === 'touch') return;
    const startX = down.clientX;
    const startY = down.clientY;
    let active = false;
    let target: DropTarget | null = null;
    const body = document.body.style;
    const before = { cursor: body.cursor, userSelect: body.userSelect };

    const move = (m: PointerEvent) => {
      if (!active) {
        if (Math.hypot(m.clientX - startX, m.clientY - startY) < DRAG_START) return;
        active = dragActive = true;
        body.cursor = 'grabbing';
        body.userSelect = 'none';
        // Text the press had started selecting.
        window.getSelection()?.removeAllRanges();
        target = dropAt(chat, m.clientX, m.clientY);
        setDrag({ chat, target, x: m.clientX, y: m.clientY });
        return;
      }
      const next = dropAt(chat, m.clientX, m.clientY);
      if (next?.projectId === target?.projectId && !next === !target) return;
      target = next;
      setDrag((d) => d && { ...d, target: next });
    };
    const finish = (drop: boolean) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      if (!active) return;
      body.cursor = before.cursor;
      body.userSelect = before.userSelect;
      dragActive = false;
      swallowNextClick();
      setDrag(null);
      if (drop && target) moveChat(chat, target.projectId);
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !active) return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
  }, []);

  return { drag, begin };
}

/** The card that follows the pointer during a drag: the chat's title, and what a drop does. */
export function DragCard({ drag }: { drag: ChatDrag }) {
  const { colors } = useTheme();
  const projects = useProjects((s) => s.projects);
  const [pos, setPos] = useState({ x: drag.x, y: drag.y });
  useEffect(() => {
    const move = (m: PointerEvent) => setPos({ x: m.clientX, y: m.clientY });
    window.addEventListener('pointermove', move);
    return () => window.removeEventListener('pointermove', move);
  }, []);

  const { target, chat } = drag;
  const hint = !target
    ? null
    : target.projectId
      ? { icon: 'folder' as const, text: `Move to ${projects[target.projectId]?.name ?? 'project'}` }
      : { icon: 'x-circle' as const, text: `Remove from ${(chat.projectId && projects[chat.projectId]?.name) || 'project'}` };

  return (
    <View
      pointerEvents="none"
      style={[
        styles.card,
        FIXED,
        {
          left: pos.x + 14,
          top: pos.y + 10,
          backgroundColor: colors.background,
          borderColor: colors.border,
          opacity: target ? 1 : 0.85,
        },
      ]}
    >
      <Text numberOfLines={1} style={[styles.title, { color: colors.text }]}>
        {chat.title}
      </Text>
      {hint && (
        <View style={styles.hint}>
          <Feather name={hint.icon} size={13} color={colors.accentText} />
          <Text numberOfLines={1} style={[styles.hintText, { color: colors.accentText }]}>
            {hint.text}
          </Text>
        </View>
      )}
    </View>
  );
}

// Fixed to the window, so the panel's clipping doesn't cut it off at its edge.
const FIXED = { position: 'fixed', boxShadow: '0 6px 20px rgba(0,0,0,0.18)' } as unknown as ViewStyle;

const styles = StyleSheet.create({
  card: { zIndex: 1000, maxWidth: 260, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, gap: 3 },
  title: { fontSize: 14, fontWeight: '500' },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  hintText: { fontSize: 13, flexShrink: 1 },
});
