import * as Clipboard from 'expo-clipboard';
import { openFileExternally } from '@/lib/openFile';
import Feather from '@expo/vector-icons/Feather';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Directory, File } from 'expo-file-system';
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { ContextMenu, type MenuAnchor, type MenuItem } from '@/components/ContextMenu';
import { confirm, notify, prompt } from '@/components/Dialogs';
import { fileKind } from '@/components/FileIcon';
import { mentionInComposer } from '@/lib/composerMention';
import { draftKey, drafts } from './hostedDrafts';
import { hostChange, hostFiles, hostWrite } from '@/lib/devices/workspaceFiles';
import { useTheme } from '@/lib/theme';
import { workspaceFilesChanged, workspaceFilesVersion, type Workspace } from '@/lib/workspace';
import { localJson, openExternal } from '@/platform/desktop';
import { everyPane, useWorkbench } from '@/store/workbench';
import { displayPath, nameOf, TOOLBAR, useCover, useScreenWorkspace, useWorkspace, type HostedWorkspace, type ShownWorkspace } from './shared';
import { kindOf } from './textFile';

type Entry = { name: string; uri: string; dir: boolean };
type HostedEntry = Entry & { path: string; size?: number; modified?: number | null };
type HostedListings = Record<string, HostedEntry[] | null>;

const ROW = Platform.OS === 'web' ? 26 : 44;
const INDENT = 14;

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
type Listings = Record<string, Entry[] | null>;

async function list(uri: string): Promise<Entry[] | null> {
  try {
    const dir = new Directory(uri);
    // Directory.list() uses synchronous XHR on desktop. Keep the shim's URI escaping.
    const entries = Platform.OS === 'web'
      ? (await localJson<{ entries: { name: string; dir: boolean }[] }>('/local/fs/list', { path: dir.uri })).entries
          .map(({ name, dir: folder }) => ({ name, dir: folder, uri: (folder ? new Directory(dir, name) : new File(dir, name)).uri }))
      : dir.list().map((e) => ({ name: e.name, uri: e.uri, dir: e instanceof Directory }));
    return entries.sort((a, b) => a.dir === b.dir ? byName.compare(a.name, b.name) : a.dir ? -1 : 1);
  } catch {
    return null;
  }
}

// Avoid serializing two entire trees on every poll.
function sameListings(prev: Listings, next: Listings) {
  const keys = Object.keys(next);
  return keys.length === Object.keys(prev).length && keys.every((uri) => {
    const a = prev[uri], b = next[uri];
    return a === b || (!!a && !!b && a.length === b.length && a.every((e, i) => e.uri === b[i].uri && e.dir === b[i].dir));
  });
}

function sameHostedListings(prev: HostedListings, next: HostedListings) {
  const keys = Object.keys(next);
  return keys.length === Object.keys(prev).length && keys.every((path) => {
    const a = prev[path], b = next[path];
    return a === b || (!!a && !!b && a.length === b.length && a.every((e, i) => e.path === b[i].path && e.dir === b[i].dir && e.size === b[i].size && e.modified === b[i].modified));
  });
}

const childUri = (dirUri: string, name: string) => `${dirUri.replace(/\/+$/, '')}/${encodeURIComponent(name)}`;
const parentUri = (uri: string) => uri.replace(/\/+$/, '').replace(/\/[^/]*$/, '');
const childPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const parentPath = (path: string) => path.split('/').slice(0, -1).join('/');

const report = (title: string) => (e: unknown) => notify(title, e instanceof Error ? e.message : String(e));

/**
 * Opens a file in the workbench, beside the Files tab when another pane is open. A phone's workbench
 * shows text, to read and edit; anything else, and web pages unless `edit`, open in another app.
 */
function openFile(uri: string, fromPane: string, edit = false) {
  const kind = kindOf(nameOf(uri));
  if (Platform.OS !== 'web' && kind !== 'text' && kind !== 'markdown' && !(edit && kind === 'html')) {
    void openFileExternally(new File(uri)).catch(report("Couldn't open the file"));
    return;
  }
  const wb = useWorkbench.getState();
  const other = wb.recent.find((p) => p !== fromPane);
  wb.openTab({ kind: 'file', uri }, other ?? fromPane);
}

/** Opens a file on the paired host without bringing a local copy into the chat. */
function openHostedFile(host: HostedWorkspace, path: string, fromPane: string) {
  const wb = useWorkbench.getState();
  const other = wb.recent.find((p) => p !== fromPane);
  wb.openTab({ kind: 'file', uri: path, path, deviceId: host.deviceId, chatId: host.chatId }, other ?? fromPane);
}

/**
 * The files of the chat or project on screen, as a tree: click a file to open it in the workbench,
 * right-click for more. It follows the screen, or with `workspace` (a pinned one) shows that chat's
 * or project's wherever it's shown. It refreshes as the agent changes files.
 */
export function FilesTab({ paneId, visible, workspace }: { paneId: string; visible: boolean; workspace?: string }) {
  const { colors } = useTheme();
  const onScreen = useScreenWorkspace();
  const fixed = useWorkspace(workspace ?? null);
  const screen = workspace ? fixed : onScreen;

  if (!screen) {
    return (
      <View style={styles.empty}>
        <Feather name="folder" size={26} color={colors.textTertiary} />
        <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
          Open a chat or a project to see its files here. A new chat gets its files once it starts.
        </Text>
      </View>
    );
  }
  if (screen.host) {
    return <HostedTree key={JSON.stringify([screen.host.deviceId, screen.host.chatId])} screen={screen} paneId={paneId} visible={visible} owner={workspace ? screen.label : undefined} />;
  }
  return (
    <Tree
      key={screen.workspace.dir.uri}
      workspace={screen.workspace}
      paneId={paneId}
      visible={visible}
      owner={workspace ? screen.label : undefined}
    />
  );
}

/** Mentions a file or folder in the message box on screen, or says why it couldn't. */
function mention(workspace: Workspace, root: string, entry: Entry) {
  const path = entry.uri
    .slice(root.length)
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part))
    .join('/');
  const result = entry.uri.startsWith(`${root}/`) && path
    ? mentionInComposer({ workspace: workspace.key, path, folder: entry.dir, uri: entry.uri })
    : { ok: false as const, reason: 'It isn’t inside this folder.' };
  if (!result.ok) notify(`Couldn't mention "${entry.name}"`, result.reason);
}

/**
 * `owner`: the chat or project a pinned tab shows, named since it may not be the one on screen.
 * Its files and folders can be mentioned in the message box on screen: another chat's by that
 * chat's name ("@Trip ideas/plans/"), which lets the model read them.
 */
function Tree({ workspace, paneId, visible, owner }: { workspace: Workspace; paneId: string; visible: boolean; owner?: string }) {
  const { colors } = useTheme();
  const root = workspace.dir.uri.replace(/\/+$/, '');
  const [expanded, expand] = useState<Set<string>>(() => new Set());
  const [listings, setListings] = useState<Listings>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; entry: Entry | null } | null>(null);
  useCover(!!menu);

  const refresh = () => setRevision((n) => n + 1);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let seen = workspaceFilesVersion();
    let ticks = 0;
    // One pass at a time. Slow folders must not queue polls or overwrite a newer tree.
    async function poll(first = false) {
      const v = workspaceFilesVersion();
      if (first || v !== seen || ++ticks >= 5) {
        seen = v;
        ticks = 0;
        const next: Listings = {};
        for (const uri of [root, ...expanded]) {
          next[uri] = await list(uri);
          if (cancelled) return;
        }
        setListings((prev) => sameListings(prev, next) ? prev : next);
      }
      timer = setTimeout(poll, 600);
    }
    timer = setTimeout(() => void poll(true), 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [visible, root, expanded, revision]);

  const toggle = (uri: string) => {
    const next = new Set(expanded);
    if (next.has(uri)) {
      for (const u of next) if (u === uri || u.startsWith(`${uri}/`)) next.delete(u);
    } else next.add(uri);
    expand(next);
  };

  const rows = useMemo(() => {
    const out: { entry: Entry; depth: number }[] = [];
    const walk = (uri: string, depth: number) => {
      for (const entry of listings[uri] ?? []) {
        out.push({ entry, depth });
        if (entry.dir && expanded.has(trim(entry.uri))) walk(trim(entry.uri), depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }, [listings, expanded, root]);

  const changed = () => {
    workspaceFilesChanged();
    refresh();
  };

  // New files and folders go in the folder right-clicked, or beside the file right-clicked.
  const create = (kind: 'file' | 'folder', at: Entry | null) => {
    const dir = at ? (at.dir ? trim(at.uri) : parentUri(at.uri)) : root;
    prompt({
      title: kind === 'file' ? 'New file' : 'New folder',
      placeholder: kind === 'file' ? 'notes.md' : 'Folder name',
      confirmLabel: 'Create',
      onSubmit: (name) => {
        try {
          if (/[\\/:*?"<>|]/.test(name)) throw new Error('A name can\'t have \\ / : * ? " < > or |.');
          const uri = childUri(dir, name);
          if (new File(uri).exists || new Directory(uri).exists) throw new Error(`"${name}" is already there.`);
          if (kind === 'file') {
            new File(uri).create();
            openFile(uri, paneId);
          } else new Directory(uri).create();
          workspaceFilesChanged();
          if (dir !== root) expand(new Set(expanded).add(dir));
          else refresh();
        } catch (e) {
          report(`Couldn't create "${name}"`)(e);
        }
      },
    });
  };

  const rename = (entry: Entry) =>
    prompt({
      title: `Rename "${entry.name}"`,
      initial: entry.name,
      confirmLabel: 'Rename',
      onSubmit: (name) => {
        if (name === entry.name) return;
        try {
          if (/[\\/:*?"<>|]/.test(name)) throw new Error('A name can\'t have \\ / : * ? " < > or |.');
          if (entry.dir) new Directory(entry.uri).rename(name);
          else new File(entry.uri).rename(name);
          changed();
        } catch (e) {
          report(`Couldn't rename "${entry.name}"`)(e);
        }
      },
    });

  const remove = (entry: Entry) =>
    confirm({
      title: `Delete "${entry.name}"?`,
      message: entry.dir ? 'The folder and everything in it are deleted from your computer.' : 'The file is deleted from your computer.',
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        try {
          if (entry.dir) new Directory(entry.uri).delete();
          else new File(entry.uri).delete();
          changed();
        } catch (e) {
          report(`Couldn't delete "${entry.name}"`)(e);
        }
      },
    });

  const menuItems = (entry: Entry | null): MenuItem[] => {
    const items: MenuItem[] = [];
    if (entry && !entry.dir) {
      items.push({ label: 'Open', icon: { feather: 'file-text' }, onPress: () => openFile(entry.uri, paneId) });
      if (Platform.OS !== 'web') {
        if (kindOf(entry.name) === 'html') items.push({ label: 'Edit', icon: { feather: 'edit-3' }, onPress: () => openFile(entry.uri, paneId, true) });
        items.push({ label: 'Open in another app', icon: { feather: 'external-link' }, onPress: () => void openFileExternally(new File(entry.uri)).catch(report("Couldn't open the file")) });
      } else items.push({ label: 'Open with default app', icon: { feather: 'external-link' }, onPress: () => void openExternal(entry.uri).catch(report("Couldn't open it")) });
    }
    items.push(
      { label: 'New file', icon: { feather: 'file-plus' }, onPress: () => create('file', entry), separated: !!entry && !entry.dir },
      { label: 'New folder', icon: { feather: 'folder-plus' }, onPress: () => create('folder', entry) }
    );
    const target = entry?.uri ?? root;
    if (Platform.OS === 'web') items.push({
        label: entry ? 'Show in file explorer' : 'Open in file explorer',
        icon: { feather: 'folder' },
        separated: true,
        onPress: () => void openExternal(entry ? target : root, !!entry).catch(report("Couldn't open the folder")),
      });
    items.push(
      ...(entry
        ? [
            {
              label: 'Mention in message',
              icon: { feather: 'at-sign' as const },
              onPress: () => mention(workspace, root, entry),
            },
          ]
        : []),
      {
        label: 'Copy path',
        icon: { feather: 'copy' },
        onPress: () => void Clipboard.setStringAsync(displayPath(target)).catch(() => {}),
      }
    );
    if (entry) {
      items.push(
        { label: 'Rename…', icon: { feather: 'edit-2' }, onPress: () => rename(entry), separated: true },
        { label: 'Delete', icon: { feather: 'trash-2' }, destructive: true, onPress: () => remove(entry) }
      );
    }
    return items;
  };

  const showMenu = (e: { nativeEvent: unknown; stopPropagation?: () => void }, entry: Entry | null) => {
    const ev = e.nativeEvent as MouseEvent;
    ev.preventDefault?.();
    // React's own propagation, too: otherwise the list's handler runs next and swaps a file's menu
    // for the folder's.
    e.stopPropagation?.();
    ev.stopPropagation?.();
    if (entry) setSelected(entry.uri);
    setMenu({ anchor: { x: ev.clientX ?? ev.pageX, y: ev.clientY ?? ev.pageY }, entry });
  };

  return (
    <View style={styles.flex}>
      {/* The workbench's header names what's on screen and where its folder is; this bar names the
          folder the tree starts at, beside what can be done in it. */}
      <View style={[styles.head, { borderBottomColor: colors.border }]}>
        <View style={styles.headTexts} {...({ title: displayPath(root) } as object)}>
          <Feather name={workspace.external ? 'folder' : 'hard-drive'} size={13} color={colors.textTertiary} />
          <Text numberOfLines={1} style={[styles.headTitle, { color: colors.textSecondary }]}>
            {owner ? `${owner} · ${workspace.external ? nameOf(root) : 'stored in the app'}` : workspace.external ? nameOf(root) : 'Stored in the app'}
          </Text>
        </View>
        <IconButton icon="file-plus" label="New file" onPress={() => create('file', null)} />
        <IconButton icon="folder-plus" label="New folder" onPress={() => create('folder', null)} />
        <IconButton icon="refresh-cw" label="Refresh" onPress={refresh} />
        <IconButton icon="minus-square" label="Collapse folders" onPress={() => expand(new Set())} />
        {Platform.OS === 'web' && <IconButton icon="external-link" label="Open in file explorer" onPress={() => void openExternal(root).catch(report("Couldn't open the folder"))} />}
      </View>
      <FlatList
        style={styles.flex}
        contentContainerStyle={styles.list}
        {...({ onContextMenu: (e: { nativeEvent: unknown }) => showMenu(e, null) } as object)}
        data={rows}
        keyExtractor={({ entry }) => entry.uri}
        initialNumToRender={36}
        windowSize={5}
        getItemLayout={(_, index) => ({ index, length: ROW, offset: 6 + index * ROW })}
        ListEmptyComponent={
          <Text style={[styles.none, { color: colors.textTertiary }]}>
            {listings[root] === undefined ? 'Loading...' : listings[root] === null ? 'This folder is missing or unavailable.' : 'No files yet. Files the agent makes and files you add appear here.'}
          </Text>
        }
        renderItem={({ item: { entry, depth } }) => (
          <FileRow
            entry={entry}
            depth={depth}
            open={entry.dir && expanded.has(trim(entry.uri))}
            isSelected={selected === entry.uri}
            onOpen={() => {
              setSelected(entry.uri);
              if (entry.dir) toggle(trim(entry.uri));
              else openFile(entry.uri, paneId);
            }}
            onMention={() => mention(workspace, root, entry)}
            showMenu={showMenu}
          />
        )}
      />
      <ContextMenu anchor={menu?.anchor ?? null} items={menu ? menuItems(menu.entry) : []} onClose={() => setMenu(null)} />
    </View>
  );
}

/** The same tree for a workspace on a paired device. All paths sent to the host are relative. */
function HostedTree({ screen, paneId, visible, owner }: { screen: ShownWorkspace; paneId: string; visible: boolean; owner?: string }) {
  const { colors } = useTheme();
  const host = screen.host!;
  const [expanded, expand] = useState<Set<string>>(() => new Set());
  const [listings, setListings] = useState<HostedListings>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor; entry: HostedEntry | null } | null>(null);
  useCover(!!menu);

  const refresh = () => setRevision((n) => n + 1);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    async function load() {
      const next: HostedListings = {};
      // Explicit loads only: a paired host may be slow or offline, and no poll is needed to browse.
      for (const path of ['', ...expanded]) {
        try {
          const entries = await hostFiles(host.deviceId, host.chatId, path);
          next[path] = entries
            .map(({ name, isDirectory, size, modified }) => {
              const at = childPath(path, name);
              return { name, uri: at, path: at, dir: isDirectory, size, modified };
            })
            .sort((a, b) => (a.dir === b.dir ? byName.compare(a.name, b.name) : a.dir ? -1 : 1));
        } catch {
          next[path] = null;
        }
        if (cancelled) return;
      }
      if (!cancelled) setListings((prev) => (sameHostedListings(prev, next) ? prev : next));
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [visible, host.deviceId, host.chatId, expanded, revision]);

  const toggle = (path: string) => {
    const next = new Set(expanded);
    if (next.has(path)) {
      for (const at of next) if (at === path || at.startsWith(`${path}/`)) next.delete(at);
    } else next.add(path);
    expand(next);
  };

  const rows = useMemo(() => {
    const out: { entry: HostedEntry; depth: number }[] = [];
    const walk = (path: string, depth: number) => {
      for (const entry of listings[path] ?? []) {
        out.push({ entry, depth });
        if (entry.dir && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }, [listings, expanded]);

  const change = async (entry: HostedEntry, name?: string) => {
    const { deviceId, chatId } = host;
    const affected = (path: string) => path === entry.path || (entry.dir && path.startsWith(`${entry.path}/`));
    const prefix = draftKey(deviceId, chatId, '');
    if ([...drafts.keys()].some((key) => key.startsWith(prefix) && affected(key.slice(prefix.length)))) {
      throw Error('Save or discard your edits in this item first.');
    }
    await hostChange(deviceId, chatId, entry.path, {
      op: name === undefined ? 'delete' : 'rename', name, directory: entry.dir, size: entry.size, modified: entry.modified,
    });
    const replacement = name === undefined ? null : childPath(parentPath(entry.path), name);
    const moved = (path: string) => replacement + path.slice(entry.path.length);
    const wb = useWorkbench.getState();
    for (const pane of everyPane(wb)) for (const tab of pane.tabs) {
      if (tab.kind !== 'file' || tab.deviceId !== deviceId || tab.chatId !== chatId || !tab.path || !affected(tab.path)) continue;
      const key = draftKey(deviceId, chatId, tab.path);
      if (drafts.has(key)) continue;
      if (replacement) wb.updateTab(tab.id, { path: moved(tab.path), uri: moved(tab.path) });
      else wb.removeTab(tab.id);
    }
    expand((old) => new Set([...old].flatMap((path) => !affected(path) ? [path] : replacement ? [moved(path)] : [])));
    setSelected(replacement);
    workspaceFilesChanged();
    refresh();
  };

  const create = (at: HostedEntry | null, folder = false) => {
    const dir = at ? (at.dir ? at.path : parentPath(at.path)) : '';
    prompt({
      title: `New ${folder ? 'folder' : 'file'} on ${host.name}`,
      placeholder: folder ? 'Folder name' : 'notes.md',
      confirmLabel: 'Create',
      onSubmit: (name) => {
        try {
          if (!name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
            throw new Error('A name can\'t have \\ / : * ? " < > or |, or end in a dot or space.');
          }
          const path = childPath(dir, name);
          void (async () => {
            try {
              // No original base64: the host accepts this write only when the file is new.
              if (folder) await hostChange(host.deviceId, host.chatId, path, { op: 'mkdir' });
              else await hostWrite(host.deviceId, host.chatId, path, '');
              if (dir) expand((old) => new Set([...old, dir]));
              workspaceFilesChanged();
              refresh();
              if (!folder) openHostedFile(host, path, paneId);
            } catch (e) {
              report(`Couldn't create "${name}"`)(e);
            }
          })();
        } catch (e) {
          report(`Couldn't create "${name}"`)(e);
        }
      },
    });
  };

  const menuItems = (entry: HostedEntry | null): MenuItem[] => {
    const items: MenuItem[] = [];
    if (entry && !entry.dir) items.push({ label: 'Open', icon: { feather: 'file-text' }, onPress: () => openHostedFile(host, entry.path, paneId) });
    items.push({ label: 'New file', icon: { feather: 'file-plus' }, onPress: () => create(entry), separated: !!entry && !entry.dir });
    items.push({ label: 'New folder', icon: { feather: 'folder-plus' }, onPress: () => create(entry, true) });
    if (entry) items.push(
      { label: 'Rename…', icon: { feather: 'edit-2' }, onPress: () => prompt({
        title: `Rename on ${host.name}`, initial: entry.name, confirmLabel: 'Rename',
        onSubmit: (name) => {
          if (name !== entry.name) void change(entry, name).catch(report(`Couldn't rename ${entry.name}`));
        },
      }) },
      { label: 'Delete', icon: { feather: 'trash-2' }, destructive: true, onPress: () => confirm({
        title: `Delete from ${host.name}?`, destructive: true, confirmLabel: 'Delete',
        message: `This permanently deletes “${entry.path}”${entry.dir ? ' and everything inside it' : ''} on ${host.name}.`,
        onConfirm: () => void change(entry).catch(report(`Couldn't delete ${entry.name}`)),
      }) },
    );
    items.push({
      label: 'Copy path',
      icon: { feather: 'copy' },
      onPress: () => void Clipboard.setStringAsync(entry?.path ?? '').catch(() => {}),
    });
    return items;
  };

  const showMenu = (e: { nativeEvent: unknown; stopPropagation?: () => void }, entry: Entry | null) => {
    const ev = e.nativeEvent as MouseEvent;
    ev.preventDefault?.();
    e.stopPropagation?.();
    ev.stopPropagation?.();
    if (entry) setSelected(entry.uri);
    setMenu({ anchor: { x: ev.clientX ?? ev.pageX, y: ev.clientY ?? ev.pageY }, entry: entry as HostedEntry | null });
  };

  return (
    <View style={styles.flex}>
      <View style={[styles.head, { borderBottomColor: colors.border }]}>
        <View style={styles.headTexts} {...({ title: `${host.name} · ${screen.workspace.key}` } as object)}>
          <Feather name="monitor" size={13} color={colors.textTertiary} />
          <Text numberOfLines={1} style={[styles.headTitle, { color: colors.textSecondary }]}>
            {owner ? `${owner} · ${host.name}` : host.name}
          </Text>
        </View>
        <IconButton icon="file-plus" label="New file on host" onPress={() => create(null)} />
        <IconButton icon="folder-plus" label="New folder on host" onPress={() => create(null, true)} />
        <IconButton icon="refresh-cw" label="Refresh from host" onPress={refresh} />
        <IconButton icon="minus-square" label="Collapse folders" onPress={() => expand(new Set())} />
      </View>
      <FlatList
        style={styles.flex}
        contentContainerStyle={styles.list}
        {...({ onContextMenu: (e: { nativeEvent: unknown }) => showMenu(e, null) } as object)}
        data={rows}
        keyExtractor={({ entry }) => entry.path}
        initialNumToRender={36}
        windowSize={5}
        getItemLayout={(_, index) => ({ index, length: ROW, offset: 6 + index * ROW })}
        ListEmptyComponent={
          <Text style={[styles.none, { color: colors.textTertiary }]}>
            {listings[''] === undefined ? 'Loading...' : listings[''] === null ? 'This workspace is missing or unavailable on the host.' : 'No files yet. Files the agent makes and files you add appear here.'}
          </Text>
        }
        renderItem={({ item: { entry, depth } }) => (
          <FileRow
            entry={entry}
            depth={depth}
            open={entry.dir && expanded.has(entry.path)}
            isSelected={selected === entry.path}
            onOpen={() => {
              setSelected(entry.path);
              if (entry.dir) toggle(entry.path);
              else openHostedFile(host, entry.path, paneId);
            }}
            showMenu={showMenu}
          />
        )}
      />
      <ContextMenu anchor={menu?.anchor ?? null} items={menu ? menuItems(menu.entry) : []} onClose={() => setMenu(null)} />
    </View>
  );
}

// Keep pointer movement local to the affected rows, including the Mention overlay.
function FileRow({ entry, depth, open, isSelected, onOpen, onMention, showMenu }: {
  entry: Entry;
  depth: number;
  open: boolean;
  isSelected: boolean;
  onOpen: () => void;
  onMention?: () => void;
  showMenu: (e: { nativeEvent: unknown }, entry: Entry) => void;
}) {
  const { colors } = useTheme();
  const [isHovered, setHovered] = useState(false);
  const kind = fileKind(entry.name);
  const mentionHint = (entry: Entry) => `Mention ${entry.dir ? 'this folder' : 'this file'} in the message`;
  return (
    <View onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
      <Pressable
        onPress={onOpen}
        onLongPress={(e) => showMenu(e, entry)}
        {...({ onContextMenu: (e: { nativeEvent: unknown }) => showMenu(e, entry), title: entry.name } as object)}
        style={[
          styles.row,
          { paddingLeft: 8 + depth * INDENT },
          isSelected ? { backgroundColor: colors.surfaceHover } : isHovered && { backgroundColor: colors.surface },
        ]}
      >
        {entry.dir ? (
          <>
            <Feather name={open ? 'chevron-down' : 'chevron-right'} size={14} color={colors.textTertiary} />
            <Feather name="folder" size={15} color={colors.textSecondary} />
          </>
        ) : (
          <>
            <View style={styles.chevronSpace} />
            <MaterialCommunityIcons name={kind.icon} size={16} color={kind.color} />
          </>
        )}
        <Text numberOfLines={1} style={[styles.name, { color: entry.name.startsWith('.') ? colors.textTertiary : colors.text }]}>
          {entry.name}
        </Text>
      </Pressable>
      {/* Over the end of the row under the pointer and the selected one, so rows keep their width. */}
      {(isHovered || isSelected) && onMention && (
        <Pressable
          onPress={onMention}
          accessibilityRole="button"
          accessibilityLabel={`Mention ${entry.name} in the message`}
          {...({ title: mentionHint(entry) } as object)}
          style={({ hovered: over, pressed }: { hovered?: boolean; pressed: boolean }) => [
            styles.mention,
            { backgroundColor: over || pressed ? colors.surfaceHover : colors.background, borderColor: colors.border },
          ]}
        >
          {({ hovered: over }: { hovered?: boolean }) => (
            <>
              <Feather name="at-sign" size={12} color={over ? colors.text : colors.textSecondary} />
              <Text style={[styles.mentionText, { color: over ? colors.text : colors.textSecondary }]}>Mention</Text>
            </>
          )}
        </Pressable>
      )}
    </View>
  );
}

const trim = (uri: string) => uri.replace(/\/+$/, '');

export function IconButton({
  icon,
  mci,
  label,
  onPress,
  onContextMenu,
  active,
  disabled,
  size = 15,
}: {
  icon?: keyof typeof Feather.glyphMap;
  /** A MaterialCommunityIcons glyph instead of `icon`, for the few Feather lacks. */
  mci?: keyof typeof MaterialCommunityIcons.glyphMap;
  label: string;
  onPress: (e: { nativeEvent: unknown }) => void;
  onContextMenu?: (e: { nativeEvent: MouseEvent }) => void;
  active?: boolean;
  disabled?: boolean;
  size?: number;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...({ title: label, onContextMenu } as object)}
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
        styles.icon,
        (active || hovered || pressed) && !disabled && { backgroundColor: colors.surfaceHover },
        disabled && { opacity: 0.35 },
      ]}
    >
      {({ hovered }: { hovered?: boolean }) => {
        const color = active || (hovered && !disabled) ? colors.text : colors.textSecondary;
        return mci ? <MaterialCommunityIcons name={mci} size={size + 2} color={color} /> : <Feather name={icon ?? 'circle'} size={size} color={color} />;
      }}
    </Pressable>
  );
}

export function SmallButton({ label, onPress, primary }: { label: string; onPress: () => void; primary?: boolean }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
        styles.small,
        { backgroundColor: primary ? colors.sendBg : hovered || pressed ? colors.surfaceHover : colors.surface },
      ]}
    >
      <Text style={[styles.smallText, { color: primary ? colors.sendFg : colors.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 28 },
  emptyText: { fontSize: 14, lineHeight: 20, textAlign: 'center', maxWidth: 340 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 1, height: Platform.OS === 'web' ? TOOLBAR : 48, paddingLeft: 12, paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  headTexts: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7, marginRight: 4 },
  headTitle: { flexShrink: 1, fontSize: 12.5, fontWeight: '600' },
  list: { paddingVertical: 6, minHeight: '100%' as unknown as number },
  none: { fontSize: 13, padding: 16, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, height: ROW, paddingRight: 8, marginHorizontal: 6, borderRadius: 6 },
  chevronSpace: { width: 14 },
  name: { flex: 1, fontSize: Platform.OS === 'web' ? 13 : 15 },
  mention: {
    position: 'absolute',
    right: 10,
    top: (ROW - 20) / 2,
    height: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mentionText: { fontSize: 11.5, fontWeight: '500' },
  icon: { width: Platform.OS === 'web' ? 28 : 40, height: Platform.OS === 'web' ? 28 : 40, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  small: { height: 30, borderRadius: 15, paddingHorizontal: 14, justifyContent: 'center' },
  smallText: { fontSize: 13, fontWeight: '500' },
});
