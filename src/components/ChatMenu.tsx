import * as Haptics from '@/lib/haptics';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { Dimensions } from 'react-native';
import { stopStreaming } from '@/lib/chat';
import { shareChat } from '@/lib/chatExport';
import { moveChatToProject } from '@/lib/projects';
import { awayHost, hostOfProject } from '@/lib/devices/listing';
import { staysHere } from '@/lib/devices/owner';
import { canRunOn, runOf, setChatRun } from '@/lib/devices/runs';
import { setChatSync } from '@/lib/devices/sync';
import { desktopConfig, isDesktop } from '@/platform/desktop';
import { WIDE_MIN_WIDTH } from '@/lib/layout';
import { useDevices, type PairedDevice } from '@/store/devices';
import { useChats, type Conversation } from '@/store/chats';
import { useProjects } from '@/store/projects';
import { useUI } from '@/store/ui';
import { useWorkbench } from '@/store/workbench';
import { ContextMenu, type MenuAnchor, type MenuItem } from './ContextMenu';
import { choose, confirm, notify, prompt, type Choice } from './Dialogs';
import { folderName, pickFolder } from './desktop/ProjectFolder';

/** What a list says instead of a menu for what's on a computer that can't be reached. */
export const notifyAway = (host: PairedDevice, what: 'chat' | 'project') =>
  notify(`Can’t reach ${host.name}`, `This ${what} is on that device. You can read what you’ve opened here before; to change it, connect to ${host.name}.`);

export const deviceIcon = (d: Pick<PairedDevice, 'platform'>) =>
  d.platform === 'android' || d.platform === 'ios' ? ('smartphone' as const) : ('monitor' as const);

/** Moves a chat into a project (null: out of its project), saying so when that goes wrong. */
export function moveChat(c: Conversation, projectId: string | null) {
  // Its files are on the other computer, and so would the project's be.
  const host = hostOfProject(c.projectId) ?? hostOfProject(projectId);
  if (host) return notify('Could not move the chat', `That project is in a folder on ${host.name}. Move the chat there.`);
  try {
    const renamed = moveChatToProject(c.id, projectId);
    if (renamed.length) {
      notify(
        'Some files were renamed',
        `These names were taken where the chat moved to:\n${renamed.map(([a, b]) => `${a} → ${b}`).join('\n')}`
      );
    }
  } catch (e) {
    notify('Could not move the chat', e instanceof Error ? e.message : String(e));
  }
}

/**
 * Makes a project from a name prompt, then calls `then` with it. On a desktop it asks first where
 * the files go: to Clanker, or to a folder, which the name then starts as.
 */
export function promptNewProject(then: (projectId: string) => void) {
  const device = desktopConfig()?.deviceId;
  const name = (path?: string) =>
    prompt({
      title: 'New project',
      placeholder: 'Project name',
      initial: path && folderName(path),
      confirmLabel: 'Create',
      maxLength: 80,
      onSubmit: (name) => then(useProjects.getState().create(name, undefined, device && path ? { device, path } : undefined)),
    });
  if (!device) return name();
  choose({
    title: 'New project',
    message: 'Where should its files be kept?',
    choices: [
      { label: 'Managed by Clanker', detail: 'Syncs with your paired devices', icon: { feather: 'refresh-cw' }, onPress: () => name() },
      {
        label: 'A folder on this computer',
        detail: 'Stays here. Paired devices use it through this computer',
        icon: { feather: 'folder' },
        onPress: () =>
          void pickFolder().then(
            (path) => path && name(path),
            (e) => notify("Couldn't open the folder picker", e instanceof Error ? e.message : String(e))
          ),
      },
    ],
  });
}

/** Picks the project to move a chat to: an existing one, a new one, or none. */
function chooseProject(c: Conversation) {
  const projects = Object.values(useProjects.getState().projects).filter((p) => !hostOfProject(p.id)).sort(
    (a, b) => Number(!!b.pinnedAt) - Number(!!a.pinnedAt) || a.name.localeCompare(b.name)
  );
  const choices: Choice[] = [
    ...projects.map(
      (p): Choice => ({
        label: p.name,
        icon: { feather: 'folder' },
        selected: p.id === c.projectId,
        onPress: () => moveChat(c, p.id),
      })
    ),
    {
      label: 'New project',
      icon: { feather: 'folder-plus' },
      onPress: () => promptNewProject((id) => moveChat(c, id)),
    },
    ...(c.projectId
      ? [{ label: 'Remove from project', icon: { feather: 'x-circle' as const }, onPress: () => moveChat(c, null) }]
      : []),
  ];
  choose({
    title: c.projectId ? 'Move to project' : 'Add to project',
    message: c.projectId
      ? 'It takes copies of the files it used along, and starts using the new place for files and memory.'
      : 'Its files move along, and it shares the project’s workspace, sources, instructions and memory from then on.',
    choices,
  });
}

export function confirmDeleteChat(c: Conversation, after?: () => void) {
  confirm({
    title: 'Delete chat?',
    message: `"${c.title}"${c.projectId || c.workspace ? '' : ' and its files'} will be deleted. This can't be undone.`,
    confirmLabel: 'Delete',
    destructive: true,
    onConfirm: () => {
      stopStreaming(c.id);
      useChats.getState().remove(c.id);
      if (useUI.getState().currentId === c.id) useUI.getState().open(null);
      after?.();
    },
  });
}

const pinAction = (c: Conversation): MenuItem => ({
  label: c.pinnedAt ? 'Unpin' : 'Pin',
  icon: { mci: c.pinnedAt ? 'pin-off-outline' : 'pin-outline' },
  onPress: () => useChats.getState().setPinned(c.id, !c.pinnedAt),
});

const projectAction = (c: Conversation, more?: boolean): MenuItem | null =>
  hostOfProject(c.projectId)
    ? null
    : {
        label: c.projectId ? 'Move to project' : 'Add to project',
        icon: { feather: 'folder-plus' },
        more,
        onPress: () => chooseProject(c),
      };

/** Keeps the chat from syncing with paired devices, or lets it again. For one that could. */
const syncAction = (c: Conversation): MenuItem | null => {
  if (!useDevices.getState().devices.length) return null;
  if (c.sync?.off) {
    return { label: 'Sync this chat', icon: { mci: 'sync' }, onPress: () => setChatSync(c.id, true) };
  }
  return staysHere(c) ? null : { label: 'Stop syncing', icon: { mci: 'sync-off' }, onPress: () => setChatSync(c.id, false) };
};

/** `after` runs once the chat is archived, to leave it when it is the one on screen. */
const archiveAction = (c: Conversation, after?: () => void): MenuItem =>
  c.archivedAt
    ? { label: 'Unarchive', icon: { feather: 'archive' }, onPress: () => useChats.getState().setArchived(c.id, false) }
    : {
        label: 'Archive',
        icon: { feather: 'archive' },
        onPress: () =>
          confirm({
            title: 'Archive chat?',
            message: `"${c.title}" will be hidden from your chats. To see archived chats again, turn on Show archived chats in Settings.`,
            confirmLabel: 'Archive',
            onConfirm: () => {
              useChats.getState().setArchived(c.id, true);
              after?.();
            },
          }),
      };

const deleteAction = (c: Conversation, after?: () => void): MenuItem => ({
  label: 'Delete',
  icon: { feather: 'trash-2' },
  destructive: true,
  onPress: () => confirmDeleteChat(c, after),
});

/** Where the chat's replies are written: here, or on a paired device (see lib/devices/runs). */
function chooseRunOn(c: Conversation) {
  const devices = useDevices.getState().devices.filter(canRunOn);
  const current = runOf(c)?.id;
  choose({
    title: 'Run replies on',
    message: devices.length
      ? 'A paired device writes the replies with its own models, keys, files and tools, and this one shows them as they come in.'
      : 'None of your paired devices gives this one full access. Change that in Settings → Devices on the other device.',
    choices: [
      { label: 'This device', icon: { feather: 'smartphone' }, selected: !current, onPress: () => setChatRun(c.id, null) },
      ...devices.map(
        (d): Choice => ({
          label: d.name,
          icon: { feather: deviceIcon(d) },
          selected: current === d.id,
          onPress: () => setChatRun(c.id, d.id),
        })
      ),
    ],
  });
}

const runOnAction = (c: Conversation): MenuItem | null => {
  if ((c.backendId ?? 'local') !== 'local' || hostOfProject(c.projectId)) return null;
  const run = runOf(c);
  if (!run && !useDevices.getState().devices.length) return null;
  return { label: run ? `Runs on ${run.name}` : 'Run on…', icon: { feather: 'monitor' }, more: true, onPress: () => chooseRunOn(c) };
};

const present = (items: (MenuItem | null)[]) => items.filter((i): i is MenuItem => !!i);

/** The actions on a chat, for its long-press menu. */
export function chatActions(c: Conversation): MenuItem[] {
  return present([
    pinAction(c),
    {
      label: 'Rename',
      icon: { feather: 'edit-2' },
      onPress: () =>
        prompt({
          title: 'Rename chat',
          initial: c.title,
          confirmLabel: 'Save',
          maxLength: 100,
          onSubmit: (title) => useChats.getState().rename(c.id, title),
        }),
    },
    projectAction(c),
    syncAction(c),
    archiveAction(c),
    deleteAction(c),
  ]);
}

/**
 * The menu behind the dots in the header of the chat on screen. `onLeave` takes the screen off the
 * chat once it is archived or deleted; `onFind` opens the find bar.
 */
export function chatScreenActions(
  c: Conversation,
  { onNewChat, onFind, onLeave }: { onNewChat: () => void; onFind: () => void; onLeave: () => void }
): MenuItem[] {
  // On a computer that can't be reached: there to read, not to change.
  const away = !!awayHost(c.projectId);
  return present([
    { label: 'New chat', icon: { feather: 'edit' }, onPress: onNewChat },
    {
      label: 'Share',
      icon: { feather: 'share' },
      onPress: () => {
        // Read again: the chat may have moved on since the menu opened.
        const latest = useChats.getState().conversations[c.id] ?? c;
        shareChat(latest).catch((e) => notify('Could not share the chat', e instanceof Error ? e.message : String(e)));
      },
    },
    away ? null : pinAction(c),
    projectAction(c, true),
    runOnAction(c),
    syncAction(c),
    {
      label: 'Uploaded files',
      icon: { feather: 'paperclip' },
      onPress: () => router.push({ pathname: '/chats/files', params: { id: c.id } }),
    },
    c.messages.some((m) => m.content.some((p) => p.type === 'tool' && p.name === 'spawn_agent'))
      ? { label: 'Subagents', icon: { feather: 'git-branch' }, onPress: () => openChatAgents(c.id) }
      : null,
    // The task board is in the desktop app's workbench only.
    isDesktop() && Dimensions.get('window').width >= WIDE_MIN_WIDTH
      ? { label: 'Task board', icon: { feather: 'trello' }, onPress: () => useWorkbench.getState().openTab({ kind: 'board' }) }
      : null,
    { label: 'Find in chat', icon: { feather: 'search' }, onPress: onFind },
    ...(away ? [] : [archiveAction(c, onLeave), deleteAction(c, onLeave)]),
  ]);
}

/** The chat's subagents: in the desktop's workbench where it shows, else on their own page. */
function openChatAgents(id: string) {
  if (isDesktop() && Dimensions.get('window').width >= WIDE_MIN_WIDTH) {
    useWorkbench.getState().openTab({ kind: 'agents' });
    return;
  }
  router.push({ pathname: '/chats/agents', params: { chat: id } });
}

/** A chat's popup menu. `show` opens it at the point pressed; render `menu` once on the screen. */
export function useChatMenu() {
  const [state, setState] = useState<{ chat: Conversation; anchor: MenuAnchor } | null>(null);
  const show = useCallback((chat: Conversation, anchor: MenuAnchor) => {
    const away = awayHost(chat.projectId);
    if (away) return notifyAway(away, 'chat');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setState({ chat, anchor });
  }, []);
  const menu = (
    <ContextMenu anchor={state?.anchor ?? null} items={state ? chatActions(state.chat) : []} onClose={() => setState(null)} />
  );
  return { show, menu };
}
