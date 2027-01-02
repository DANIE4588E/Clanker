import Feather from '@expo/vector-icons/Feather';
import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider, useNavigation, type NativeStackNavigationOptions } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SystemUI from 'expo-system-ui';
import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Asks } from '@/components/Asks';
import { DialogHost } from '@/components/Dialogs';
import { liquidGlass } from '@/components/Glass';
import { GoalSheetHost } from '@/components/GoalSheet';
import { SwarmSetupSheetHost } from '@/components/SwarmSetupSheet';
import { OverlayHost } from '@/components/OverlayHost';
import { ReplyNotifications } from '@/components/ReplyNotifications';
import { WorkflowNotices } from '@/components/WorkflowNotices';
import { PageCheckHost } from '@/components/PageCheckHost';
import { ScriptRuntime } from '@/components/ScriptRuntime';
import { RouteDialog } from '@/components/desktop/DesktopDialog';
import { DesktopShell } from '@/components/desktop/DesktopShell';
import { SelectionMenu } from '@/components/desktop/SelectionMenu';
import { SidebarHeaderButton } from '@/components/SidebarDrawer';
import { MermaidHost } from '@/components/study/mermaid';
import { TabFrame } from '@/components/TabFrame';
import { TabPreload } from '@/components/TabPreload';
import { UpdateCheck } from '@/components/Updates';
import { resumeInterruptedReplies } from '@/lib/chat';
import { startChatMemory } from '@/lib/chatMemory';
import { startDevices } from '@/lib/devices/start';
import '@/lib/engineModules';
// Keeps the On-device endpoint in step with downloaded models.
import '@/lib/local/endpoint';
import { DIALOG_ROUTES, useWideLayout } from '@/lib/layout';
import { startPresence } from '@/lib/presence';
import { isTabRoot, type TabId } from '@/lib/sections';
import { startFoundSkills } from '@/lib/skills/found';
import { installWorkflowSkill } from '@/lib/skills/workflowCreation';
import { applyTheme, useTheme } from '@/lib/theme';
import { isWebClient } from '@/platform/desktop';
import { startLink } from '@/platform/link';
import { useNav } from '@/store/nav';
import { useSettings } from '@/store/settings';

const RUNTIME_DELAY = 600;

/** The web's header puts its buttons right against the window's edge; a phone's own header has a margin there. */
const HEADER_END = Platform.OS === 'web' ? { headerRightContainerStyle: { paddingEnd: 16 } } : null;

/**
 * An iPhone's page headers: the page scrolls under the bar, whose buttons are glass on iOS 26 (a
 * blurred bar before that). The screen's scroller needs `contentInsetAdjustmentBehavior="automatic"`
 * to start below the bar; one that doesn't scroll pads itself by `useHeaderHeight()`.
 *
 * Every tab with the stack's header needs this: a solid header's space is measured as the page is
 * attached, which comes out as none for the pages TabPreload builds unseen, leaving them under it.
 */
const bar = Platform.OS === 'ios' ? ({ headerTransparent: true, scrollEdgeEffects: { top: 'soft' }, ...(liquidGlass ? null : { headerBlurEffect: 'systemChromeMaterial' as const }) } as const) : null;
/** The same with a large title, for the first page of a section. */
const largeBar = bar && ({ ...bar, headerLargeTitleEnabled: true, headerLargeTitleShadowVisible: false } as const);

/**
 * The settings tabs' way back to the Settings list, for the desktop window: the tabs are opened
 * from the section panel in place of whatever was open, so the stack's own back button would
 * leave settings behind entirely.
 */
function SettingsBack() {
  const navigation = useNavigation();
  return (
    <HeaderBack
      label="Back to Settings"
      onPress={() => {
        const state = navigation.getState();
        if (state?.routes[(state.index ?? 0) - 1]?.name === 'settings/index') navigation.goBack();
        else router.replace('/settings');
      }}
    />
  );
}

/** The agent's page opens from its chat, so for the desktop window it has a way back there. */
const agentBack = () => <HeaderBack label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />;

function HeaderBack({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 6, marginStart: 4, opacity: pressed ? 0.4 : 1 })}
    >
      <Feather name="chevron-left" size={22} color={colors.text} />
    </Pressable>
  );
}

/** A sheet's way out on an iPhone, beside dragging it down. The bar puts its own glass around it. */
function SheetClose() {
  const { colors } = useTheme();
  const navigation = useNavigation();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Close"
      onPress={() => (navigation.canGoBack() ? navigation.goBack() : router.replace('/'))}
      hitSlop={8}
      style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
    >
      <Feather name="x" size={20} color={colors.text} />
    </Pressable>
  );
}
const sheet = bar && ({ ...bar, headerLeft: () => <SheetClose /> } as const);

/** The app: its navigator, the desktop shell and the services the main window runs (see app/_layout). */
export function AppRoot() {
  const themePreference = useSettings((s) => s.theme);
  const toolsOn = useSettings((s) => s.tools);
  const { scheme, colors } = useTheme();

  // Creating or tearing down the runtime's WebView stalls the UI thread, so when the setting
  // changes it waits until the switch in Settings has finished animating.
  const [runtimeOn, setRuntimeOn] = useState(toolsOn);
  useEffect(() => {
    const timer = setTimeout(() => setRuntimeOn(toolsOn), RUNTIME_DELAY);
    return () => clearTimeout(timer);
  }, [toolsOn]);

  // The desktop app's page and the web version's in browsers, which show what it does.
  useEffect(() => {
    startLink();
    startPresence();
  }, []);

  useEffect(() => {
    if (!isWebClient()) return installWorkflowSkill();
  }, []);

  useEffect(() => startFoundSkills(), []);

  useEffect(() => startChatMemory(), []);

  // Replies cut off when the app was last closed carry on where they stopped, once the first frame
  // is up and the app is idle: picking one up reads its chat and starts a request. The web version
  // leaves all of this to the desktop app's page.
  useEffect(() => {
    if (isWebClient()) return;
    let idle: number | undefined;
    let begun = false;
    const begin = () => {
      if (begun) return;
      begun = true;
      resumeInterruptedReplies();
      void startDevices();
    };
    const frame = requestAnimationFrame(() => {
      idle = requestIdleCallback(begin, { timeout: 1500 });
    });
    // Started in the background, the desktop app's window draws no frames.
    const hidden = Platform.OS === 'web' ? setTimeout(begin, 3000) : undefined;
    return () => {
      cancelAnimationFrame(frame);
      cancelIdleCallback(idle);
      clearTimeout(hidden);
    };
  }, []);

  useEffect(() => applyTheme(themePreference), [themePreference]);

  useEffect(() => {
    SystemUI.setBackgroundColorAsync(colors.background);
  }, [colors.background]);

  const navTheme = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        background: colors.background,
        card: colors.background,
        text: colors.text,
        border: colors.border,
        primary: colors.text,
      },
    };
  }, [scheme, colors]);

  // On a desktop the rail and section panel open these pages in place of whatever was open, so
  // they have no page to go back to.
  const wide = useWideLayout();
  const top = wide ? { headerBackVisible: false, headerLeft: () => null } : null;
  // The settings tabs instead get a back button of their own: the stack's would leave settings
  // for whichever page the panel replaced, so this one goes to the Settings list.
  const settings = wide ? { headerLeft: () => <SettingsBack /> } : null;
  // Settings-style pages read best in a centred column on a desktop; screens that lay themselves
  // out for a desktop (the chat, Library, the Plugins and Skills indexes) take the whole width.
  const column = wide ? { contentStyle: { width: '100%', maxWidth: 820, alignSelf: 'center' } as const } : null;
  const full = wide ? { contentStyle: {} } : null;
  // Pages that slide up over the app on a phone open as dialogs over a desktop window instead
  // (screenLayout frames them), with the page underneath still showing behind the dimming.
  const dialog = wide ? ({ presentation: 'transparentModal', headerShown: false, contentStyle: {} } as const) : null;

  // One opened as a tab swaps in place, with the sidebar's button where a page has its back button.
  // The tabs are read as the stack asks, not followed: every screen would be drawn again for each drop.
  const tab =
    (id: TabId, options: NativeStackNavigationOptions) =>
    ({ route, navigation }: { route: { key?: string }; navigation: { getState: () => { routes: readonly { key: string; isPreloaded?: boolean }[] } } }): NativeStackNavigationOptions =>
      !wide && useNav.getState().tabs.includes(id) && isTabRoot(navigation.getState().routes, route.key)
        ? { ...options, animation: 'none', headerBackVisible: false, headerLeft: () => <SidebarHeaderButton id={id} /> }
        : options;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* Moves content for the keyboard itself rather than leaning on the window resize, which
          stops happening on Android once Appearance.setColorScheme changes the night mode. Its
          edge-to-edge detection misses this build, so the bars are flagged translucent here;
          otherwise it pushes the content down by the status bar height on first launch. */}
      <KeyboardProvider statusBarTranslucent navigationBarTranslucent preserveEdgeToEdge>
        <SafeAreaProvider>
          <ThemeProvider value={navTheme}>
            <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
            {/* Screens under the top one stay mounted, and Expo Router doesn't freeze them: each has
                to hold off its own work while it's covered (see ChatScreen's `paused`). */}
            <DesktopShell>
            <Stack
              screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: 'minimal', ...HEADER_END, ...column }}
              screenLayout={({ route, options, navigation, children }) =>
                wide && DIALOG_ROUTES.includes(route.name) ? (
                  // With a title bar of the frame's own, as `dialog` hides the stack's; Connect draws its own.
                  <RouteDialog
                    options={{ ...options, headerShown: route.name !== 'plugins/connect' }}
                    // The project form is short: name, folder and memory.
                    height={route.name === 'projects/edit' ? 640 : undefined}
                    onClose={() => (navigation.canGoBack() ? navigation.goBack() : router.replace('/'))}
                  >
                    {children}
                  </RouteDialog>
                ) : (
                  // A phone has the tab bar under every screen.
                  <TabFrame name={route.name} root={isTabRoot(navigation.getState().routes, route.key)}>
                    {children}
                  </TabFrame>
                )
              }
            >
              <Stack.Screen name="(drawer)" options={{ headerShown: false, ...full }} />
              <Stack.Screen name="more" options={{ title: 'More', headerShown: false, ...full, ...(wide ? null : { animation: 'none' }) }} />
              <Stack.Screen name="settings/index" options={{ ...largeBar, title: 'Settings', ...top }} />
              <Stack.Screen name="settings/general" options={{ ...bar, title: 'General', ...top, ...settings }} />
              <Stack.Screen name="settings/custom-instructions" options={{ title: 'Custom instructions' }} />
              <Stack.Screen name="settings/providers" options={{ ...bar, title: 'Providers', ...top, ...settings }} />
              <Stack.Screen name="settings/agent" options={{ ...bar, title: 'Agent', ...top, ...settings }} />
              <Stack.Screen name="settings/voice" options={{ ...bar, title: 'Voice', ...settings }} />
              <Stack.Screen name="settings/computer" options={{ ...bar, title: 'Computer', ...settings }} />
              <Stack.Screen name="settings/appearance" options={{ ...bar, title: 'Appearance', ...top, ...settings }} />
              <Stack.Screen name="settings/updates" options={{ ...bar, title: 'Updates', ...top, ...settings }} />
              <Stack.Screen name="settings/devices" options={{ ...bar, title: 'Devices', ...top, ...settings }} />
              <Stack.Screen name="settings/desktop" options={{ title: 'Desktop', ...top, ...settings }} />
              <Stack.Screen name="settings/backend" options={{ ...sheet, presentation: 'modal', title: 'Backend', ...dialog }} />
              <Stack.Screen name="settings/endpoint" options={{ ...sheet, presentation: 'modal', title: 'Endpoint', ...dialog }} />
              <Stack.Screen name="settings/subscription" options={{ ...sheet, presentation: 'modal', title: 'Subscription', ...dialog }} />
              <Stack.Screen name="settings/local" options={{ title: 'On-device models' }} />
              <Stack.Screen name="settings/local-browse" options={{ ...bar, title: 'Hugging Face' }} />
              <Stack.Screen name="settings/local-repo" options={{ ...bar, title: '' }} />
              <Stack.Screen name="settings/local-model" options={{ ...bar, title: '' }} />
              <Stack.Screen name="pair" options={{ headerShown: false, animation: 'none' }} />
              {/* The computer-use overlay windows: see-through, no header, no scene background. */}
              <Stack.Screen name="overlay" options={{ headerShown: false, animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
              <Stack.Screen name="settings/workspace" options={{ ...bar, title: 'Workspace files' }} />
              <Stack.Screen name="settings/tools" options={{ ...bar, title: 'Files & code' }} />
              <Stack.Screen name="settings/subagents" options={{ ...bar, title: 'Subagents' }} />
              <Stack.Screen name="settings/subagent-models" options={{ ...bar, title: '' }} />
              <Stack.Screen name="settings/orchestrators" options={{ ...bar, title: 'Orchestrator pairs' }} />
              <Stack.Screen name="settings/orchestrator-editor" options={{ title: '' }} />
              <Stack.Screen name="settings/context" options={{ ...bar, title: 'Auto-compression' }} />
              <Stack.Screen name="settings/task-model" options={{ ...bar, title: '' }} />
              <Stack.Screen name="settings/search" options={{ title: 'Web access' }} />
              <Stack.Screen name="settings/memory" options={{ ...bar, title: 'Memory' }} />
              <Stack.Screen name="settings/memory-search" options={{ title: 'Search by meaning' }} />
              <Stack.Screen name="settings/files" options={{ title: 'Files' }} />
              <Stack.Screen name="usage" options={tab('usage', { ...largeBar, title: 'Usage', ...top })} />
              <Stack.Screen name="chats/files" options={{ ...bar, title: 'Uploaded files', ...top }} />
              <Stack.Screen name="chats/agents" options={{ title: 'Subagents' }} />
              <Stack.Screen name="library/index" options={tab('library', { headerShown: false, ...full })} />
              <Stack.Screen name="library/file" options={{ headerShown: false, ...full }} />
              <Stack.Screen name="library/deleted" options={{ title: 'Deleted', ...top }} />
              <Stack.Screen name="projects/index" options={tab('projects', { ...bar, title: 'Projects', ...top })} />
              <Stack.Screen name="projects/[id]" options={{ title: '' }} />
              <Stack.Screen name="projects/chat" options={{ headerShown: false, ...full }} />
              {/* A popup on a desktop, as its form is short; a page on a phone. */}
              <Stack.Screen name="projects/edit" options={{ title: 'Edit project', ...dialog }} />
              <Stack.Screen name="projects/instructions" options={{ title: 'Instructions' }} />
              <Stack.Screen name="agent/index" options={tab('agent', { ...bar, title: 'Agent', ...(wide ? { headerBackVisible: false, headerLeft: agentBack } : null) })} />
              <Stack.Screen name="agent/edit" options={{ title: 'Agent settings', ...dialog }} />
              <Stack.Screen name="schedules/index" options={tab('schedules', { ...bar, title: 'Schedules', ...top })} />
              {/* A popup on a desktop, as the project form is. */}
              <Stack.Screen name="schedules/edit" options={{ title: 'New schedule', ...dialog }} />
              <Stack.Screen name="schedules/[id]" options={{ ...bar, title: '' }} />
              {/* Workflows: the runs of the saved step plans, as the workbench's Workflows tab has them. */}
              {/* Full width: the workflow editor is a canvas; the list pages centre themselves. */}
              <Stack.Screen name="workflows/index" options={tab('workflows', { ...bar, title: 'Workflows', ...top, ...full })} />
              <Stack.Screen name="skills/index" options={tab('skills', { ...largeBar, title: 'Skills', headerShown: !wide, ...full })} />
              <Stack.Screen name="skills/skill" options={{ ...bar, title: '' }} />
              <Stack.Screen name="skills/found" options={{ title: '' }} />
              <Stack.Screen name="skills/edit" options={{ title: '' }} />
              <Stack.Screen name="skills/install" options={{ ...sheet, presentation: 'modal', title: 'Install skills', ...dialog }} />
              <Stack.Screen name="plugins/index" options={tab('plugins', { headerShown: false, ...full })} />
              <Stack.Screen name="plugins/list" options={{ headerShown: false }} />
              <Stack.Screen name="plugins/plugin" options={{ headerShown: false }} />
              <Stack.Screen name="plugins/settings" options={{ headerShown: false }} />
              <Stack.Screen name="plugins/connect" options={{ headerShown: false, presentation: 'modal', ...dialog }} />
              {/* Sign-in redirects that slip past +native-intent close themselves at once, unseen. */}
              <Stack.Screen name="oauth/[provider]" options={{ headerShown: false, presentation: 'transparentModal', animation: 'none' }} />
              <Stack.Screen name="oauth2redirect" options={{ headerShown: false, presentation: 'transparentModal', animation: 'none' }} />
            </Stack>
            </DesktopShell>
            <TabPreload />
            <OverlayHost />
            <GoalSheetHost />
            <SwarmSetupSheetHost />
            <DialogHost />
            <Asks />
            <UpdateCheck />
            <ReplyNotifications />
            <WorkflowNotices />
            {runtimeOn && !isWebClient() && <ScriptRuntime />}
            {/* Runs pages for check_page, unseen; nothing until a check runs. */}
            {runtimeOn && Platform.OS !== 'web' && <PageCheckHost />}
            {/* Draws Mermaid diagrams for every chat, unseen; nothing until one needs drawing. */}
            <MermaidHost />
            {/* Copy, Ask Clanker and Ask in side chat over text selected in the chat (the desktop app only). */}
            <SelectionMenu />
          </ThemeProvider>
        </SafeAreaProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
