import { Platform } from 'react-native';
import { usePathname } from 'expo-router';
import { useEffect, useMemo } from 'react';
import { useDialogOpen } from '@/components/Dialogs';
import { isDialogPath } from '@/lib/layout';
import { projectHost } from '@/lib/devices/owner';
import { runOf } from '@/lib/devices/runs';
import { workspaceKeyOf } from '@/lib/projects';
import { closeTerminal } from '@/lib/terminals';
import { Workspace } from '@/lib/workspace';
import { invoke } from '@/platform/tauri';
import { useChats } from '@/store/chats';
import { selfDeviceId, useDevices } from '@/store/devices';
import { useProjects } from '@/store/projects';
import { useUI } from '@/store/ui';
import { panesOf, useWorkbench, type WorkbenchTab } from '@/store/workbench';

/**
 * The workspace of what's on screen: the open chat's, or on a project page or a new chat in a
 * project, the project's. Null for a new chat outside a project, which has no files yet.
 */
export function useScreenWorkspace(): ShownWorkspace | null {
  const currentId = useUI((s) => s.currentId);
  const newProject = useUI((s) => s.newChatProjectId);
  const key = useChats((s) => {
    const c = currentId ? s.conversations[currentId] : undefined;
    return c ? workspaceKeyOf(c) : newProject ? `project:${newProject}` : null;
  });
  const chatId = useChats((s) => (currentId ? s.conversations[currentId]?.id : undefined));
  return useWorkspace(key, chatId);
}

export type HostedWorkspace = { deviceId: string; chatId: string; name: string };
export type ShownWorkspace = { workspace: Workspace; label: string; projectId?: string; host?: HostedWorkspace };

/** A workspace by its key ("chat:<id>", "project:<id>", see Workspace), with what to call it. */
export function useWorkspace(key: string | null, chatId?: string): ShownWorkspace | null {
  const [kind, id] = key?.split(':') ?? [];
  const label = useChats((s) => (kind === 'chat' ? s.conversations[id]?.title : undefined));
  const projectName = useProjects((s) => (kind === 'project' ? s.projects[id]?.name : undefined));
  // The folder is part of the identity: a project given a folder shows the new one.
  const folder = useProjects((s) => (kind === 'project' ? JSON.stringify(s.projects[id]?.folders ?? {}) : ''));
  const hostChat = useChats((s) => {
    const conversationId = chatId ?? (kind === 'chat' ? id : undefined);
    return conversationId ? s.conversations[conversationId] : undefined;
  });
  const project = useProjects((s) => (kind === 'project' ? s.projects[id] : undefined));
  const devices = useDevices((s) => s.devices);
  const host = useMemo((): HostedWorkspace | undefined => {
    if (!key) return undefined;
    const run = hostChat ? runOf(hostChat) : undefined;
    const projectHostId = kind === 'project' ? projectHost(project) : undefined;
    const deviceId = run?.id ?? projectHostId;
    // projectHost also returns the local id for a project linked to a folder here.
    if (!deviceId || deviceId === selfDeviceId()) return undefined;
    const device = devices.find((d) => d.id === deviceId);
    // A project screen without a chat still has a workspace: address it by the project, not a
    // nonexistent conversation. A specific chat uses its own id, including for shared workspaces.
    const target = hostChat && (kind === 'chat' || kind === 'shared' || chatId) ? hostChat.id : key;
    return { deviceId, chatId: target, name: device?.name ?? run?.name ?? 'another device' };
  }, [key, kind, chatId, hostChat, project, devices]);
  return useMemo(() => {
    if (!key) return null;
    const workspace = new Workspace(key);
    return {
      workspace,
      label: projectName ?? label ?? (kind === 'shared' ? 'Older chats' : 'This chat'),
      projectId: kind === 'project' ? id : undefined,
      host,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, label, projectName, folder, host]);
}

/** Ends what a tab runs (its shell, its browser) and takes it away. */
export function closeTab(tab: WorkbenchTab) {
  if (tab.kind === 'terminal' && tab.session) void closeTerminal(tab.session);
  if (tab.kind === 'browser') void invoke('browser_close', { label: browserLabel(tab.id) }).catch(() => {});
  useWorkbench.getState().removeTab(tab.id);
}

/** Closes a pane of a split with everything in it. */
export function closePane(paneId: string) {
  const pane = panesOf(useWorkbench.getState().root).find((p) => p.id === paneId);
  if (!pane) return;
  for (const tab of pane.tabs) {
    if (tab.kind === 'terminal' && tab.session) void closeTerminal(tab.session);
    if (tab.kind === 'browser') void invoke('browser_close', { label: browserLabel(tab.id) }).catch(() => {});
  }
  useWorkbench.getState().removePane(paneId);
}

/** Height of the toolbar under each tab's title (the Files tree, a file's viewer, a browser). */
export const TOOLBAR = Platform.OS === 'web' ? 36 : 46;

export const browserLabel = (tabId: string) => `browser-${tabId.replace(/[^A-Za-z0-9_-]/g, '')}`;

/** While `on`, the browsers (native views above the page) step aside for something drawn over them. */
export function useCover(on: boolean) {
  useEffect(() => {
    if (!on) return;
    return useWorkbench.getState().cover();
  }, [on]);
}

/** Whether something covers the window that the browsers would hide: a dialog, a page shown as one, a menu. */
export function useCovered() {
  const covers = useWorkbench((s) => s.covers > 0);
  const dialog = useDialogOpen();
  const path = usePathname();
  return covers || dialog || isDialogPath(path);
}

/** A file's name, from its URI. */
export const nameOf = (uri: string) => decodeURIComponent(uri.replace(/\/+$/, '').split('/').pop() ?? uri);

/** A file URI as the path people know, "C:\\Users\\..." on Windows. */
export function displayPath(uri: string) {
  const path = decodeURIComponent(uri.replace(/^file:\/\//, '')).replace(/\/+$/, '');
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1).replace(/\//g, '\\') : path;
}

/** A tab's file path: a relative workspace path for a hosted file, a local URI otherwise. */
export function tabFilePath(tab: WorkbenchTab) {
  if (tab.deviceId) return tab.path ?? tab.uri ?? '';
  return decodeURIComponent((tab.uri ?? '').replace(/^file:\/\/\/?/, ''));
}

/** A tab's file name, without decoding a hosted path's literal percent signs. */
export function tabFileName(tab: WorkbenchTab) {
  if (!tab.deviceId) return nameOf(tab.uri ?? '');
  const path = tabFilePath(tab).replace(/\/+$/, '');
  return path.split('/').pop() ?? path;
}
