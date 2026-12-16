/**
 * What the desktop app's engine and its web version add to the app's modules, as it is on a phone:
 * one page that does its own work, with nobody to keep in step. For tests that load those modules
 * with their imports answered by hand.
 */
const nothing = () => {};

export const onePage = {
  '@/platform/desktop': { isDesktop: () => false, isWebClient: () => false, desktopConfig: () => null },
  '@/platform/link': {
    isEngine: () => false,
    engineSync: (_name, fn) => fn,
    engineAsync: (_name, fn) => fn,
    handle: nothing,
    onMessage: nothing,
    post: nothing,
    setViews: nothing,
    toClients: nothing,
  },
  '@/lib/mirror': { mirror: nothing, onClientGone: nothing, onResynced: nothing, sendChanges: nothing, revision: () => 0 },
  '@/lib/chatWire': { chatWire: () => ({}) },
  // No paired devices: every chat and project is this one's own.
  '@/lib/devices/passing': { tellOwner: nothing, setTelling: nothing, CHAT_ACTIONS: [], PROJECT_ACTIONS: [] },
  '@/lib/devices/runs': {
    runOf: () => undefined,
    newChatRun: () => undefined,
    newChatModel: () => null,
    setRunsHere: nothing,
    chatActions: new Map(),
    whereItRuns: (_name, fn) => fn,
    whereCallRuns: (_name, fn) => fn,
  },
  '@/lib/devices/hosted': { needReachable: nothing, sendThere: nothing },
};
