import type Feather from '@expo/vector-icons/Feather';
import { desktopConfig } from '@/platform/desktop';
import { messageCount, useChats, type Conversation } from '@/store/chats';
import { useLibrary } from '@/store/library';
import { availableCommands, computerUseCommand, goalCommand, planCommand, studyCommand } from './commands';
import { cachedFileExists, KIND_LABEL, libraryItems, loadLibraryStats, type LibraryItem } from './library';
import { readChat } from './memory';
import { PLUGINS, pluginReady, type PluginId } from './plugins/catalog';
import { memoryPool, projectOf, workspaceFor, workspaceKeyOf } from './projects';
import { usableSkillMd, usableSkills } from './skills';
import { toolOn } from './tools';
import type { ReadGrant } from './providers/types';
import { splitQuotes } from './quotes';
import { absolutePath, projectWorkspace, type Workspace } from './workspace';

/**
 * Mentions in the composer: "@" points the model at a plugin, a skill, an earlier chat, or a file
 * or folder: "@notes.md" and "@reports/" in the chat's workspace, "@Trip ideas/plans/map.pdf" in
 * another chat's, "@library/Trip ideas/map.pdf" among a chat's files in the Library. "/" at the
 * start of a message starts a command. Picking one only writes "@label" or "/label" into the
 * message, so typing it by hand works the same. When a message is sent, resolveMentions works out
 * what each one names, for the model, which may then read (not change) other chats' files it names.
 */
export type MentionKind = 'folder' | 'file' | 'library' | 'chat' | 'command' | 'skill' | 'plugin';

export type MentionOption = {
  key: string;
  kind: MentionKind;
  /** What goes into the message after the "@" or "/". */
  label: string;
  /** The name the list shows; subtitle is the line under it. */
  title: string;
  subtitle?: string;
  /** Lowercased names that typing filters on: an option shows when one starts with the query. */
  match: string[];
  icon?: keyof typeof Feather.glyphMap;
  /** A Library file, shown with its picture. */
  item?: LibraryItem;
  /** A Library file nothing can read where it is: a copy is attached to the message when picked. */
  attach?: boolean;
  /** A folder, a chat or the Library: what goes after the "@" to go into it and list what's there. */
  enter?: string;
  /** Further in than the list shows at first: offered once something is typed to look for it. */
  nested?: boolean;
  plugin?: PluginId;
};

export type MentionSection = { title: string; data: MentionOption[] };

export type MentionTrigger = { char: '@' | '/'; start: number; query: string };

export const SLASH_KINDS: MentionKind[] = ['command'];

// Past this, what follows the "@" or "/" is taken for ordinary text (a path can be long).
const MAX_QUERY = 240;
// What mentions of the Library's files start with.
const LIBRARY = 'library/';
// Rows a section shows at most; typing narrows the rest down.
const MAX_ROWS = 200;
// How much of a chat or skill goes into the message when there's no tool to read it with.
const MAX_INLINE_CHARS = 12_000;

/**
 * The "@" or "/" being typed at the cursor, with what follows it so far: one that starts the text
 * or follows a space, on the cursor's line. "a@b.com" and "and/or" aren't mentions.
 */
export function mentionTrigger(text: string, cursor: number): MentionTrigger | null {
  const before = text.slice(0, Math.max(0, Math.min(cursor, text.length)));
  for (let i = before.length - 1; i >= 0 && before.length - i <= MAX_QUERY + 1; i--) {
    const ch = before[i];
    if (ch === '\n') return null;
    if ((ch === '@' || ch === '/') && (i === 0 || /\s/.test(before[i - 1]))) {
      return { char: ch, start: i, query: before.slice(i + 1) };
    }
  }
  return null;
}

/** Whether only spaces come before `index`, where a command must start (quotes ride outside the text). */
export const atStart = (text: string, index: number) => !text.slice(0, index).trim();

/**
 * Writes the command `name` into `text` in place of `text[start, end)` (what was typed for it, or
 * nothing). Commands only work at the start of a message, so one picked further in goes to the
 * front, in place of any command already there; the cursor stays where the typing was.
 */
export function placeCommand(text: string, start: number, end: number, name: string): { text: string; cursor: number } {
  const token = `/${name} `;
  let before = text.slice(0, start);
  let after = text.slice(end);
  // Taking out what was typed leaves no double space behind.
  if (/\s$/.test(before) || !before) after = after.replace(/^ +/, '');
  // Spaces and a command already at the front give way to the new one.
  const names = availableCommands().map((c) => c.name.toLowerCase());
  const lead = /^\s*\/(\S+)\s*/.exec(before + after);
  const leadLength = lead && names.includes(lead[1].toLowerCase()) ? lead[0].length : (/^\s*/.exec(before + after)?.[0].length ?? 0);
  if (leadLength <= before.length) {
    before = before.slice(leadLength);
  } else {
    after = after.slice(leadLength - before.length);
    before = '';
  }
  return { text: `${token}${before}${after}`, cursor: token.length + before.length };
}

/** The folder the chat's tools work in; for a chat not yet started, its project's, if any. */
export function workspaceOfChat(conversationId: string | null): Workspace | null {
  if (conversationId) return workspaceFor(conversationId);
  const project = projectOf(null);
  return project ? projectWorkspace(project.id) : null;
}

/** Plugins "@" can name. Study has no tools to point at: /study, a command, stands in for it. */
const mentionablePlugins = () => PLUGINS.filter((p) => p.id !== 'study' && pluginReady(p));

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const baseName = (path: string) => path.split('/').pop() ?? path;
/** A chat's name in mentions. */
const chatName = (title: string) => oneLine(title) || 'Untitled chat';

/** Whether a project with its own memory keeps the two chats apart, so that only the user naming one lets the other read it. */
const walledOff = (fromId: string | null, c: Conversation) => memoryPool(c.id) !== memoryPool(fromId);

/**
 * Chats the user can point another chat at: not itself and not temporary. Newest first, but those a
 * project walls off come last, so of two chats with the same name the one within reach is meant.
 */
function namedChats(fromId: string | null): Conversation[] {
  return Object.values(useChats.getState().conversations)
    .filter((c) => c.id !== fromId && c.memory !== false && c.agent?.role !== 'run' && messageCount(c) > 0)
    .map((c) => ({ c, apart: walledOff(fromId, c) }))
    .sort((a, b) => Number(a.apart) - Number(b.apart) || b.c.updatedAt - a.c.updatedAt)
    .map(({ c }) => c);
}

/** A chat whose files are on this device (not one working on another computer). */
const localChat = (c: Conversation) => !c.backendId || c.backendId === 'local';

// ---- trees: where "@" can name files and folders ---------------------------------------------

/** A file or folder "@" can name in a tree; for a Library file, where it is to be read. */
type Node = { path: string; folder: boolean; item?: LibraryItem; at?: ReadGrant };

/**
 * Somewhere "@" can go into: the chat's own workspace (named by their paths), another chat's
 * ("Trip ideas/" before them) or a chat's files in the Library ("library/Trip ideas/").
 */
type Tree = {
  prefix: string;
  /** The heading its files are listed under. */
  title: string;
  /** Everything in it; with `sub`, at least what is under that folder. */
  nodes: (sub?: string) => Node[];
  kindAt: (path: string) => 'file' | 'folder' | null;
  /** The workspace it is, for one on disk. */
  ws?: Workspace;
  /** The chat it is (the name it's mentioned by), but for the chat's own workspace. */
  chat?: string;
};

// On the desktop, what loadMentions last listed of each folder: the whole workspace ("") and the
// folders gone into since.
const listings = new Map<string, Node[]>();
const listingKey = (ws: Workspace, sub: string) => `${ws.dir.uri}\n${sub}`;
// Goes up when what "@" can offer from disk changes.
let listedVersion = 0;

/**
 * On the desktop: lists what "@" offers from disk without holding up the window: the chat's
 * workspace, the folder `scope` goes into, and which Library files are there. Until it's done, and
 * while it runs again, "@" offers what was found last. Resolves to a number that changes with it.
 */
export async function loadMentions(conversationId: string | null, remote: boolean, scope = ''): Promise<number> {
  if (!desktopConfig()) return listedVersion;
  const list = async (ws: Workspace, sub: string) => {
    const nodes: Node[] = await ws.tree(sub);
    const key = listingKey(ws, sub);
    const sign = (of?: Node[]) => of?.map((n) => (n.folder ? `${n.path}/` : n.path)).join('\n');
    if (sign(listings.get(key)) === sign(nodes)) return;
    listings.set(key, nodes);
    listedVersion++;
  };
  const library = async () => {
    if (await loadLibraryStats(useChats.getState().conversations)) listedVersion++;
  };
  const jobs = [library()];
  const ws = remote ? null : workspaceOfChat(conversationId);
  if (ws) {
    jobs.push(list(ws, ''));
    const folder = scope.slice(0, -1);
    if (folder && ws.kindAt(folder) === 'folder') jobs.push(list(ws, folder));
  }
  if (!remote && scope) {
    for (const tree of chatTrees(conversationId)) {
      if (scope.toLowerCase().startsWith(tree.prefix.toLowerCase())) jobs.push(list(tree.ws!, scope.slice(tree.prefix.length, -1)));
    }
  }
  // One that can't be read just has nothing to offer.
  await Promise.allSettled(jobs);
  return listedVersion;
}

function workspaceTree(ws: Workspace, prefix = '', title = 'Workspace', chat?: string): Tree {
  let nodes: Node[] | null = null;
  // Looked up as the text changes, so each path is checked on disk once per tree.
  const seen = new Map<string, 'file' | 'folder' | null>();
  return {
    prefix,
    title,
    ws,
    chat,
    nodes: (sub = '') => {
      if (desktopConfig()) return listings.get(listingKey(ws, sub)) ?? listings.get(listingKey(ws, '')) ?? [];
      if (!nodes) {
        try {
          nodes = ws.entries(5000).map((e) => ({ path: e.path, folder: e.folder }));
        } catch {
          // An unreadable workspace just has nothing to offer.
          nodes = [];
        }
      }
      return nodes;
    },
    kindAt: (p) => {
      if (!seen.has(p)) seen.set(p, ws.kindAt(p));
      return seen.get(p)!;
    },
  };
}

/** Other chats whose workspaces "@" can go into ("@Trip ideas/plans/"), in the order of namedChats. */
function chatTrees(fromId: string | null): Tree[] {
  return namedChats(fromId)
    .filter(localChat)
    .map((c) => {
      const name = chatName(c.title);
      return workspaceTree(workspaceFor(c.id), `${name}/`, name, name);
    });
}

/**
 * The Library's files, but those deleted from it. On the desktop, unless `fresh`, as last checked
 * (see loadMentions): checking them there one by one would hold up typing.
 */
function listedLibrary(fresh = false): LibraryItem[] {
  const { deleted, purged } = useLibrary.getState();
  try {
    return libraryItems(useChats.getState().conversations, !fresh && !!desktopConfig()).filter((i) => !deleted[i.key] && !purged[i.key]);
  } catch {
    // The Library is a convenience here; without it the rest still shows.
    return [];
  }
}

/** Where a Library file can be read: in a workspace on this device, or nowhere (an upload kept only as sent). */
function locationOf(item: LibraryItem, conversations: Record<string, Conversation>, fresh: boolean): ReadGrant | undefined {
  if (item.source === 'agent') return item.workspace && item.path ? { workspace: item.workspace, path: item.path, folder: false } : undefined;
  const c = conversations[item.chatId];
  const path = item.upload?.part.path;
  if (!c || !path || !localChat(c)) return undefined;
  try {
    // The copy put in its chat's workspace, while it's still there.
    const there = !fresh && desktopConfig() ? cachedFileExists(workspaceKeyOf(c), path) : workspaceFor(c.id).kindAt(path) === 'file';
    return there ? { workspace: workspaceKeyOf(c), path, folder: false } : undefined;
  } catch {
    return undefined;
  }
}

/** The Library's files, a tree for each chat they came from: "library/<chat>/<path>". */
function libraryTrees(fresh = false): Tree[] {
  const conversations = useChats.getState().conversations;
  const shelves = new Map<string, { name: string; nodes: Map<string, Node> }>();
  for (const item of listedLibrary(fresh)) {
    const name = chatName(item.chatTitle);
    let shelf = shelves.get(name.toLowerCase());
    if (!shelf) shelves.set(name.toLowerCase(), (shelf = { name, nodes: new Map() }));
    // An agent's file keeps its folders; an upload goes by the name the Library shows.
    const path = item.source === 'agent' && item.path ? item.path : item.name;
    if (shelf.nodes.has(path.toLowerCase())) continue;
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      if (!shelf.nodes.has(folder.toLowerCase())) shelf.nodes.set(folder.toLowerCase(), { path: folder, folder: true });
    }
    shelf.nodes.set(path.toLowerCase(), { path, folder: false, item, at: locationOf(item, conversations, fresh) });
  }
  return [...shelves.values()].map(({ name, nodes }) => {
    // Folders first, by name; then files, newest first.
    const list = [...nodes.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || (a.folder ? a.path.localeCompare(b.path) : 0));
    return {
      prefix: `${LIBRARY}${name}/`,
      title: `Library · ${name}`,
      chat: name,
      nodes: () => list,
      kindAt: (p: string) => {
        const n = nodes.get(p.toLowerCase());
        return n ? (n.folder ? 'folder' : 'file') : null;
      },
    };
  });
}

/**
 * What "@" offers in `tree` under its folder `sub` ("" for all of it): what is right in the folder,
 * and, once something is typed, what is further in.
 */
function treeOptions(tree: Tree, sub: string): MentionOption[] {
  const base = sub ? `${sub}/` : '';
  const out: MentionOption[] = [];
  for (const n of tree.nodes(sub)) {
    if (n.path.length <= base.length || n.path.slice(0, base.length).toLowerCase() !== base.toLowerCase()) continue;
    const rel = n.path.slice(base.length);
    const label = `${tree.prefix}${n.path}${n.folder ? '/' : ''}`;
    const name = baseName(n.path);
    const inner = rel.includes('/');
    out.push({
      key: `t:${label}`,
      kind: n.folder ? 'folder' : 'file',
      label,
      title: name,
      subtitle: inner ? rel.slice(0, rel.lastIndexOf('/') + 1) : n.item ? KIND_LABEL[n.item.kind] : undefined,
      match: [name.toLowerCase(), rel.toLowerCase()],
      ...(n.folder ? { enter: label } : {}),
      ...(inner ? { nested: true } : {}),
      ...(n.item ? { item: n.item, ...(n.at ? {} : { attach: true }) } : {}),
    });
  }
  return out;
}

/** The Library as "@" first offers it: one entry to go into. */
const libraryRoot = (): MentionOption => ({
  key: 'L',
  kind: 'folder',
  label: LIBRARY,
  title: 'Library',
  subtitle: 'Files from your chats',
  match: ['library'],
  icon: 'book-open',
  enter: LIBRARY,
});

/** The Library's files under each chat's name, offered once something is typed to look for them. */
function libraryFiles(trees: Tree[]): MentionOption[] {
  return trees.flatMap((t) =>
    treeOptions(t, '')
      .filter((o) => o.kind === 'file')
      .map((o) => ({ ...o, nested: true, subtitle: o.label.slice(0, o.label.lastIndexOf('/') + 1) }))
  );
}

/**
 * What "@" offers inside `scope`, a folder written out with its slash ("reports/",
 * "Trip ideas/plans/", "library/", "library/Trip ideas/"): null when it isn't one.
 */
export function atScope(conversationId: string | null, remote: boolean, scope: string): MentionSection[] | null {
  if (remote || !scope.endsWith('/')) return null;
  const ws = workspaceOfChat(conversationId);
  const folder = scope.slice(0, -1);
  if (ws && ws.kindAt(folder) === 'folder') {
    const data = treeOptions(workspaceTree(ws), folder);
    return [{ title: 'Workspace', data }];
  }
  if (scope.toLowerCase() === LIBRARY) {
    const trees = libraryTrees();
    const shelves = trees.map(
      (t): MentionOption => ({
        key: `L:${t.prefix}`,
        kind: 'folder',
        label: t.prefix,
        title: t.chat!,
        subtitle: `${t.nodes().filter((n) => !n.folder).length} files`,
        match: [t.chat!.toLowerCase()],
        icon: 'message-square',
        enter: t.prefix,
      })
    );
    return [{ title: 'Library', data: [...shelves, ...libraryFiles(trees)] }];
  }
  // A chat's files in the Library, or in its workspace: the longest name the scope starts with.
  const lower = scope.toLowerCase();
  let best: { tree: Tree; sub: string } | null = null;
  for (const tree of [...libraryTrees(), ...chatTrees(conversationId)]) {
    if (best && best.tree.prefix.length >= tree.prefix.length) continue;
    if (!lower.startsWith(tree.prefix.toLowerCase())) continue;
    const sub = scope.slice(tree.prefix.length, -1);
    if (!sub || tree.kindAt(sub) === 'folder') best = { tree, sub };
  }
  return best ? [{ title: best.tree.title, data: treeOptions(best.tree, best.sub) }] : null;
}

/**
 * How a file or folder in a workspace on this device is mentioned in this chat (from the Files
 * tab, say): by its path in the chat's own workspace, after another chat's name in that chat's, or
 * as a Library file. Null when it can't be: a temporary chat's, a folder of one.
 */
export function mentionFor(conversationId: string | null, m: { workspace: string; path: string; folder: boolean }): string | null {
  const tail = `${m.path}${m.folder && m.path ? '/' : ''}`;
  if (workspaceOfChat(conversationId)?.key === m.workspace) return m.path ? tail : null;
  const chat = namedChats(conversationId).find((c) => localChat(c) && workspaceKeyOf(c) === m.workspace);
  if (chat) return `${chatName(chat.title)}/${tail}`;
  if (m.folder) return null;
  for (const tree of libraryTrees()) {
    const node = tree.nodes().find((n) => n.at?.workspace === m.workspace && n.at.path === m.path);
    if (node) return `${tree.prefix}${node.path}`;
  }
  return null;
}

function whenLabel(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** The connected plugins, as "@" offers them. */
function pluginSection(): MentionSection | null {
  const data = mentionablePlugins().map(
    (p): MentionOption => ({
      key: `p:${p.id}`,
      kind: 'plugin',
      label: p.title,
      title: p.title,
      subtitle: p.summary,
      match: [p.title.toLowerCase(), p.id],
      plugin: p.id,
    })
  );
  return data.length ? { title: 'Plugins', data } : null;
}

/** The skills models may use, as "@" offers them. */
function skillSection(conversationId: string | null): MentionSection | null {
  const data = usableSkills(conversationId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      (s): MentionOption => ({
        key: `s:${s.name}`,
        kind: 'skill',
        label: s.name,
        title: s.name,
        subtitle: oneLine(s.description),
        match: [s.name.toLowerCase()],
        icon: 'zap',
      })
    );
  return data.length ? { title: 'Skills', data } : null;
}

/**
 * A Library file as "@" offers it to a chat working on another computer, which can't read files
 * here: picked, it's mentioned by name and a copy is attached.
 */
function attachedLibraryOption(i: LibraryItem): MentionOption {
  return {
    key: `l:${i.key}`,
    kind: 'library',
    label: i.name,
    title: i.name,
    subtitle: i.chatTitle ? `${KIND_LABEL[i.kind]} · ${oneLine(i.chatTitle)}` : KIND_LABEL[i.kind],
    match: [i.name.toLowerCase()],
    item: i,
    attach: true,
  };
}

/**
 * What "@" offers, in sections: the connected plugins, the skills, what is in the workspace, the
 * Library and earlier chats. The Library, folders and chats with files here can be gone into (see
 * atScope); what is further in is offered once something is typed. A remote chat works on another
 * machine, so it gets only Library files, which go along as attachments.
 */
export function atSections(conversationId: string | null, remote: boolean, paired = false): MentionSection[] {
  if (remote) {
    const data = listedLibrary().map(attachedLibraryOption);
    return data.length ? [{ title: 'Library', data }] : [];
  }
  const sections: MentionSection[] = [];
  for (const section of [pluginSection(), skillSection(conversationId)]) if (section) sections.push(section);

  const ws = paired ? null : workspaceOfChat(conversationId);
  const data = ws ? treeOptions(workspaceTree(ws), '') : [];
  if (data.length) sections.push({ title: 'Workspace', data });

  if (paired) {
    const attachments = listedLibrary().map(attachedLibraryOption);
    if (attachments.length) sections.push({ title: 'Library', data: attachments });
  }
  const library = paired ? [] : libraryTrees();
  if (library.length) sections.push({ title: 'Library', data: [libraryRoot(), ...libraryFiles(library)] });

  const home = projectOf(conversationId)?.id;
  const chats = namedChats(conversationId).map((c): MentionOption => {
    const title = chatName(c.title);
    const project = projectOf(c.id);
    return {
      key: `c:${c.id}`,
      kind: 'chat',
      label: title,
      title,
      subtitle: project && project.id !== home ? `${project.name} · ${whenLabel(c.updatedAt)}` : whenLabel(c.updatedAt),
      match: [title.toLowerCase()],
      icon: 'message-square',
      // Its workspace can be gone into, when it's on this device.
      ...(localChat(c) ? { enter: `${title}/` } : {}),
    };
  });
  if (chats.length) sections.push({ title: 'Chats', data: chats });
  return sections;
}

/** What "/" offers: commands, only at the start of the message, where they work. */
export function slashSections(commands: boolean): MentionSection[] {
  if (!commands) return [];
  return [
    {
      title: 'Commands',
      data: availableCommands().map((c) => ({
        key: `x:${c.name}`,
        kind: 'command',
        label: c.name,
        title: `/${c.name}`,
        subtitle: c.description,
        match: [c.name],
        icon: c.icon,
      })),
    },
  ];
}

/** What the composer's Plugins list offers: the plugins and skills ("@"), then the commands ("/"). */
export function browseSections(conversationId: string | null): MentionSection[] {
  return [pluginSection(), skillSection(conversationId), ...slashSections(true)].filter((s): s is MentionSection => !!s);
}

/**
 * The options a name starts with the query in (case aside), sections that keep none dropped. With
 * nothing typed, only what's right there: not what is further in.
 */
export function filterSections(sections: MentionSection[], query: string): MentionSection[] {
  const q = query.toLowerCase();
  const out: MentionSection[] = [];
  for (const section of sections) {
    const data: MentionOption[] = [];
    for (const option of section.data) {
      if (q ? option.match.some((m) => m.startsWith(q)) : !option.nested) data.push(option);
      if (data.length === MAX_ROWS) break;
    }
    if (data.length) out.push({ ...section, data });
  }
  return out;
}

/**
 * Where what's typed after an "@" looks: inside the folder it names so far (see atScope), with the
 * rest of it to filter on, or everything "@" offers when it names none. `scope` is what goes
 * before the filter ("" for none).
 */
export function splitQuery(query: string): { scope: string; leaf: string } {
  const slash = query.lastIndexOf('/');
  return { scope: query.slice(0, slash + 1), leaf: query.slice(slash + 1) };
}

// ---- resolving a sent message ----------------------------------------------------------------

/** `chat`: the id of a chat only the mention lets this one read (see walledOff). */
type Target = { label: string; describe: (written: string) => string; chat?: string };

const clip = (text: string) => (text.length > MAX_INLINE_CHARS ? `${text.slice(0, MAX_INLINE_CHARS)}\n[…cut short]` : text);

// What may follow a mention: the end, a space, or punctuation closing a sentence or a bracket.
const BOUNDARY = /^($|[\s.,;:!?)\]}'"”’])/;

// An "@" or "/" that starts the text or follows a space, with something after it.
const MARK = /(^|\s)([@/])(?=\S)/g;

/** Where each "@" and "/" that could start a mention is. */
const marksIn = (text: string) =>
  [...text.matchAll(MARK)].map((m) => ({ char: m[2] as '@' | '/', at: (m.index ?? 0) + m[1].length }));

/** Whether `label` is named right at the start of `rest`, case aside, and ends there. */
const namedAt = (rest: string, label: string) =>
  !!label && rest.slice(0, label.length).toLowerCase() === label.toLowerCase() && BOUNDARY.test(rest.slice(label.length));

/** The longest of `items` named right at the start of `rest`. */
function longestAt<T>(rest: string, items: Iterable<T>, labelOf: (item: T) => string): T | undefined {
  let best: T | undefined;
  let length = 0;
  for (const item of items) {
    const label = labelOf(item);
    if (label.length > length && namedAt(rest, label)) {
      best = item;
      length = label.length;
    }
  }
  return best;
}

// How far after an "@" a path on disk is looked for: characters, and spaces in it.
const MAX_PATH = 260;
const MAX_PATH_SPACES = 5;

/**
 * A file or folder of a tree named at the start of `rest`, looked up with `kindAt` (on disk, for a
 * workspace): what the "@" list leaves out (hidden ones like ".dev", ones git ignores, ones past how
 * many it lists) can still be mentioned, from the Files tab or by hand. The longest such path,
 * ending where a mention may end; a folder with or without its slash.
 */
function pathAt(rest: string, kindAt: (path: string) => 'file' | 'folder' | null) {
  // Where it could end, within its first few words; tried longest first.
  const ends: number[] = [];
  let spaces = 0;
  for (let i = 1; i <= Math.min(rest.length, MAX_PATH); i++) {
    if (/\s/.test(rest[i - 1])) {
      if (rest[i - 1] === '\n' || ++spaces > MAX_PATH_SPACES) break;
      continue;
    }
    if (BOUNDARY.test(rest.slice(i))) ends.push(i);
  }
  for (const end of ends.reverse()) {
    const label = rest.slice(0, end);
    const kind = kindAt(label.replace(/\/$/, ''));
    if (kind === 'folder' || (kind === 'file' && !label.endsWith('/'))) return { label, folder: kind === 'folder' };
  }
  return null;
}

/** A file or folder named after an "@": in which tree, at what path in it ("" for all of it). No tree: the whole Library. */
type Place = { label: string; tree?: Tree; path: string; folder: boolean };

/**
 * Finds the file or folder named at the start of what follows an "@", the longest it can be: a
 * path in the chat's workspace, "library/…" or "<chat>/…". What it looks up is kept, so make a new
 * one when files may have changed.
 */
function placeFinder(conversationId: string | null, fresh = false) {
  const ws = workspaceOfChat(conversationId);
  const own = ws ? workspaceTree(ws) : null;
  let others: Tree[] | null = null;
  return (rest: string): Place | null => {
    const found: { best: Place | null } = { best: null };
    const offer = (p: Place) => {
      if (!found.best || p.label.length > found.best.label.length) found.best = p;
    };
    if (own) {
      const at = pathAt(rest, own.kindAt);
      if (at) offer({ label: at.label, tree: own, path: at.label.replace(/\/$/, ''), folder: at.folder });
    }
    const head = rest.slice(0, MAX_PATH).toLowerCase();
    const root = [LIBRARY, LIBRARY.slice(0, -1)].find((l) => namedAt(rest, l));
    if (root) offer({ label: rest.slice(0, root.length), path: '', folder: true });
    // Only what could be another chat's or the Library's has those looked through.
    if (!head.includes('/')) return found.best;
    others ??= [...libraryTrees(fresh), ...chatTrees(conversationId)];
    for (const tree of others) {
      const prefix = tree.prefix;
      if (!head.startsWith(prefix.slice(0, -1).toLowerCase())) continue;
      // All of it: "Trip ideas/"; a Library shelf with or without its slash.
      const whole = (tree.ws ? [prefix] : [prefix, prefix.slice(0, -1)]).find((l) => namedAt(rest, l));
      if (whole) offer({ label: rest.slice(0, whole.length), tree, path: '', folder: true });
      if (!head.startsWith(prefix.toLowerCase())) continue;
      const at = pathAt(rest.slice(prefix.length), tree.kindAt);
      if (at) offer({ label: rest.slice(0, prefix.length) + at.label, tree, path: at.label.replace(/\/$/, ''), folder: at.folder });
    }
    return found.best;
  };
}

// How many of a Library folder's files the model is told of by name.
const MAX_LISTED_FILES = 100;

/** What the model is told a place is, and what of other chats' it may read from then on. */
function describePlace(place: Place, ownKey: string | undefined, attached: string[]): Pick<Target, 'describe'> & { grants: ReadGrant[] } {
  const { tree, path, folder } = place;
  const slash = folder && path ? '/' : '';
  if (tree?.ws) {
    const what = folder ? 'folder' : 'file';
    if (tree.ws.key === ownKey) {
      // Another chat's in the same project shares this chat's workspace.
      return { grants: [], describe: (w) => (path ? `- ${w}: the ${what} "${path}${slash}" in the workspace.` : `- ${w}: the whole workspace.`) };
    }
    const grant: ReadGrant = { workspace: tree.ws.key, path, folder };
    const where = absolutePath(grant.workspace, path);
    const named = path ? `the ${what} "${path}${slash}" in the workspace of the chat "${tree.chat}"` : `the workspace of the chat "${tree.chat}"`;
    return {
      grants: [grant],
      describe: (w) =>
        folder
          ? `- ${w}: ${named}. You may read what is in it, but not change it, under "${where}/".`
          : `- ${w}: ${named}. You may read it, but not change it, at "${where}".`,
    };
  }

  // In the Library: one file, or every file in a folder of it.
  const files = (tree ? [tree] : libraryTrees(true)).flatMap((t) =>
    t
      .nodes()
      .filter((n) => !n.folder && (folder ? !path || n.path.toLowerCase().startsWith(`${path.toLowerCase()}/`) : n.path.toLowerCase() === path.toLowerCase()))
      .map((node) => ({ tree: t, node }))
  );
  const grants: ReadGrant[] = [];
  const whereIs = (n: Node) => {
    const name = n.item?.name ?? baseName(n.path);
    if (!n.at) return attached.includes(name) ? `"${name}", attached to this message` : `"${name}", which can't be read from here`;
    if (n.at.workspace === ownKey) return `"${n.at.path}" in the workspace`;
    grants.push(n.at);
    return `"${absolutePath(n.at.workspace, n.at.path)}"`;
  };
  if (!folder) {
    const hit = files[0];
    if (!hit) return { grants, describe: (w) => `- ${w}: a file from the Library that is no longer there.` };
    const where = whereIs(hit.node);
    const from = `the file "${hit.node.path}" from the Library (from the chat "${hit.tree.chat}")`;
    return {
      grants,
      describe: (w) =>
        hit.node.at && hit.node.at.workspace !== ownKey
          ? `- ${w}: ${from}. You may read it, but not change it, at ${where}.`
          : `- ${w}: ${from}: ${where}.`,
    };
  }
  const lines = files.slice(0, MAX_LISTED_FILES).map(({ node }) => `  - ${whereIs(node)}`);
  if (files.length > MAX_LISTED_FILES) lines.push(`  - and ${files.length - MAX_LISTED_FILES} more not listed here`);
  const named = !tree
    ? 'the Library: the files from the user’s chats'
    : path
      ? `the folder "${path}${slash}" in the Library (files from the chat "${tree.chat}")`
      : `the files in the Library from the chat "${tree.chat}"`;
  return {
    grants,
    describe: (w) =>
      files.length
        ? `- ${w}: ${named}. You may read these, but not change them:\n${lines.join('\n')}`
        : `- ${w}: ${named}, which has no files now.`,
  };
}

/** The names "@", "/" and, at the start of a message, commands can be followed by. */
export type MentionLabels = {
  at: string[];
  slash: string[];
  commands: string[];
  /** A file or folder at the start of what follows an "@", on disk or in the Library (see placeFinder), as written. */
  path?: (rest: string) => string | null;
};

export type MentionSpan = { text: string; mention: boolean };

/** The text cut into plain runs and the mentions in it ("@name", "/name"), for showing them apart. */
export function mentionSpans(text: string, labels: MentionLabels, checkPaths = true): MentionSpan[] {
  const spans: MentionSpan[] = [];
  let last = 0;
  for (const { char, at } of marksIn(text)) {
    if (at < last) continue;
    const rest = text.slice(at + 1);
    const names = char === '@' ? labels.at : atStart(text, at) ? [...labels.slash, ...labels.commands] : labels.slash;
    const listed = longestAt(rest, names, (l) => l);
    const onDisk = checkPaths && char === '@' ? labels.path?.(rest) : null;
    const label = onDisk && onDisk.length > (listed?.length ?? 0) ? onDisk : listed;
    if (!label) continue;
    if (at > last) spans.push({ text: text.slice(last, at), mention: false });
    last = at + 1 + label.length;
    spans.push({ text: text.slice(at, last), mention: true });
  }
  if (last < text.length) spans.push({ text: text.slice(last), mention: false });
  return spans;
}

/** Every name a mention can have in this chat right now, for picking mentions out as they're typed. */
export function mentionLabels(
  conversationId: string | null, remote: boolean, sections = atSections(conversationId, remote), includePaths = true
): MentionLabels {
  // Folders can be written with or without their slash.
  const at = sections.flatMap((s) =>
    s.data.flatMap((o) => (o.kind === 'folder' ? [o.label, o.label.slice(0, -1)] : [o.label]))
  );
  // Looked up as the text changes; each path is checked on disk once per gathering.
  const find = remote || !includePaths ? null : placeFinder(conversationId);
  return {
    at,
    slash: [],
    commands: remote ? [] : availableCommands().map((c) => c.name),
    path: find ? (rest) => find(rest)?.label ?? null : undefined,
  };
}

/** The labels for the mentions a sent message was found to have (see resolveMentions). */
export function sentLabels(mentions: string[]): MentionLabels {
  const of = (char: string) => mentions.filter((m) => m.startsWith(char)).map((m) => m.slice(1));
  return { at: of('@'), slash: of('/'), commands: [] };
}

function chatTarget(fromId: string, c: Conversation): Target {
  const title = oneLine(c.title) || 'Untitled chat';
  return {
    label: title,
    ...(walledOff(fromId, c) ? { chat: c.id } : {}),
    describe: (written) => {
      if (toolOn('read_chat', fromId)) return `- ${written}: the earlier chat "${title}" (chat_id ${c.id}). Read it with read_chat.`;
      // No tool to read it with (memory is off here): it comes along instead.
      try {
        return `- ${written}: the earlier chat "${title}". Its transcript:\n<chat>\n${clip(readChat(fromId, c.id, 0, [c.id]))}\n</chat>`;
      } catch (e) {
        return `- ${written}: the earlier chat "${title}", which can't be read from here (${e instanceof Error ? e.message : String(e)}).`;
      }
    },
  };
}

function skillTarget(fromId: string, name: string): Target {
  return {
    label: name,
    describe: (written) => {
      if (toolOn('skill_view', fromId)) return `- ${written}: use the skill "${name}". Load it with skill_view and follow it.`;
      try {
        return `- ${written}: use the skill "${name}". Its instructions:\n<skill name="${name}">\n${clip(usableSkillMd(name, fromId))}\n</skill>`;
      } catch {
        return `- ${written}: the skill "${name}", which couldn't be read.`;
      }
    },
  };
}

/**
 * What the @mentions and /commands in a message the user is sending refer to: `context` tells the
 * model (undefined when there is nothing to tell), and `mentions` lists them as written, for the chat
 * to show them apart. `attached` names the files sent with the message, which "@" can name too (a
 * Library file that can't be read where it is comes along as one). `grants` are the other chats'
 * files and folders it named, which the chat may read from then on (see lib/grants), and `chats` the
 * chats of a project with its own memory it named, likewise. Kept with the message as it was sent, so the note stays the same in later requests. Without `commands` (a side
 * chat's message), a command in it is only text.
 */
export function resolveMentions(
  conversationId: string,
  text: string,
  attached: string[] = [],
  commands = true
): { context?: string; mentions: string[]; grants: ReadGrant[]; chats?: string[] } {
  const notes: string[] = [];
  const mentions: string[] = [];
  const grants: ReadGrant[] = [];
  const chats: string[] = [];
  const marks = marksIn(text);

  if (marks.length) {
    // Built once, only for a message with something to look up.
    let at: Target[] | null = null;
    const plugins = (): Target[] =>
      mentionablePlugins().map((p) => ({ label: p.title, describe: (w) => `- ${w}: use ${p.title} for this.` }));
    const atTargets = () => {
      if (at) return at;
      at = [];
      try {
        // On the desktop, what "@" listed; what it didn't is still found by its path (placeFinder).
        for (const e of workspaceTree(workspaceFor(conversationId)).nodes()) {
          const kind = e.folder ? 'folder' : 'file';
          const describe = (w: string) => `- ${w}: the ${kind} "${e.path}${e.folder ? '/' : ''}" in the workspace.`;
          at.push({ label: e.path, describe });
          if (e.folder) at.push({ label: `${e.path}/`, describe });
        }
      } catch {
        // Nothing in the workspace to point at.
      }
      at.push(...attached.map((name) => ({ label: name, describe: (w: string) => `- ${w}: the file "${name}" attached to this message.` })));
      at.push(...namedChats(conversationId).map((c) => chatTarget(conversationId, c)));
      at.push(...plugins());
      for (const s of usableSkills(conversationId)) at.push(skillTarget(conversationId, s.name));
      return at;
    };

    let find: ReturnType<typeof placeFinder> | null = null;
    let ownKey: string | undefined;
    try {
      ownKey = workspaceFor(conversationId).key;
    } catch {
      // No workspace of its own: everything named is someone else's.
    }

    const seen = new Set<string>();
    const lines: string[] = [];
    for (const { char, at: index } of marks) {
      // "/" starts only commands, which are read below.
      if (char !== '@') continue;
      const rest = text.slice(index + 1);
      let target = longestAt(rest, atTargets(), (t) => t.label);
      let granted: ReadGrant[] = [];
      // A file or folder by its path: one the listing left out (hidden, ignored, past its limit)
      // that's there on disk, another chat's, or the Library's.
      let place: Place | null = null;
      try {
        place = (find ??= placeFinder(conversationId, true))(rest);
      } catch {
        // Nowhere to look.
      }
      if (place && place.label.length > (target?.label.length ?? 0)) {
        const { describe, grants: more } = describePlace(place, ownKey, attached);
        target = { label: place.label, describe };
        granted = more;
      }
      if (!target) continue;
      const written = `${char}${rest.slice(0, target.label.length)}`;
      if (seen.has(written.toLowerCase())) continue;
      seen.add(written.toLowerCase());
      mentions.push(written);
      lines.push(target.describe(written));
      if (target.chat) chats.push(target.chat);
      for (const g of granted) {
        if (!grants.some((h) => h.workspace === g.workspace && h.path === g.path && h.folder === g.folder)) grants.push(g);
      }
    }
    if (lines.length) notes.push(`[What the user's @mentions in this message refer to:\n${lines.join('\n')}]`);
  }

  const study = commands ? studyCommand(text) : null;
  const studying = !!study && 'start' in study;
  if (studying) {
    notes.push(
      '[/study: Study mode is on for this chat: the user wants to learn, so tutor them rather than hand over answers. Guide them step by step with hints and questions, test one question at a time, help them find their own mistakes, and adapt to how they are doing. The full rules come with the instructions for this chat.]'
    );
  }
  const computer = commands ? computerUseCommand(text) : null;
  const computing = !!computer && 'task' in computer;
  if (computer && 'task' in computer) {
    notes.push(
      `[/computeruse: The user wants this done on their computer with the computer_* tools: "${computer.task}". If asked to stop or exit computer use, call computer_stop immediately. Otherwise start with computer_observe and work in small steps, reading each returned listing before the next step. Use computer_window to bring apps forward. Never use shell commands or scripts for desktop control. If paused, end the turn and wait for Resume in Clanker. The overlay, Stop button and safety rules apply; ask before anything consequential or hard to undo; type a password or one-time code only from text the user wrote in this chat, and never type payment details.]`
    );
  }
  const goal = commands ? goalCommand(text) : null;
  if (goal && 'goal' in goal) {
    notes.push(
      `[/goal: The user set a goal for this chat: "${goal.goal}". Work toward it on your own, step by step, until it is fully achieved; don't stop to ask permission for steps the goal already covers. When it is achieved, call goal_done with a short summary and tell the user the outcome. If it can't be achieved, or only the user can unblock it, call goal_done with achieved: false and explain why. Until goal_done is called, the app keeps the work going with automatic messages.]`
    );
  }
  // Plan mode's own rules come with the context note, so /plan needs no note here.
  const plan = commands ? planCommand(text) : null;
  const planning = !!plan && 'task' in plan;
  // The command too, as written at the start of the message's own text.
  const command = /^\/(goal|plan|study|computeruse)(?=\s|$)/i.exec(splitQuotes(text).text.trimStart())?.[0];
  if (command && (studying || computing || planning || (goal && 'goal' in goal))) mentions.push(command);
  return { context: notes.length ? notes.join('\n\n') : undefined, mentions, grants, ...(chats.length ? { chats } : {}) };
}
