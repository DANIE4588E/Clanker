import { isAgent, mergeAgents, type Agent } from '@/lib/agent/core';
import { useAgent } from '@/store/agent';
import { useWorkflows } from '@/store/workflows';
import type { Workflow } from '@/lib/workflows/types';
import { validateGraph } from '@/lib/workflows/graph';
import { checkNames } from '@/lib/workflows/inputs';
import { Directory, File } from 'expo-file-system';
import { deleteProject } from '@/lib/projects';
import { slot as pluginSlot } from '@/lib/plugins/auth';
import { pluginById } from '@/lib/plugins/catalog';
import { PROVIDERS, type ProviderId } from '@/lib/plugins/providers';
import { isSubscriptionType, type Endpoint } from '@/lib/providers';
import type { RemoteBackend } from '@/lib/remote/types';
import { sha256Hex } from '@/lib/remote/signing';
import { checkName, deleteSkill, listSkillFiles, readSkillMd, skillDir, skillFile, skillPath, SKILL_FILE } from '@/lib/skills';
import { apiKeys, loadStub } from '@/lib/storage';
import { subscriptionAuth, type SubscriptionCredentials } from '@/lib/subscriptions/credentials';
import { base64EncodeBytes } from '@/lib/subscriptions/pkce';
import { SEARCH_PROVIDERS, searchKeyId } from '@/lib/tools/web';
import { useBackends } from '@/store/backends';
import { isColumn, isModelRef, isTaskImage, mergeBoards, useBoards, type Board } from '@/store/boards';
import { isWorking, useChats, type Conversation } from '@/store/chats';
import { normalize, useMemory, type Memory } from '@/store/memory';
import { usePlugins, type InstalledPlugin, type McpConnection, type PluginAccount, type PluginClient } from '@/store/plugins';
import { useProjects, type Project } from '@/store/projects';
import { mergeSchedules, useSchedules, type Schedule } from '@/store/schedules';
import { useSettings, sanitizeOrchestrator, type OrchestratorPair, type SearchProvider } from '@/store/settings';
import { useSkills, type Skill } from '@/store/skills';
import { useUsageLedger, type LedgerChat } from '@/store/usageLedger';
import { useWidgetState, WIDGET_STATE_MAX, type SavedWidget } from '@/store/widgets';
import { canonical, mergeChats } from './merge';
import { projectHost, staysHere } from './owner';

/**
 * What syncs between paired devices, by kind (workspace files are in ./files). Each kind says what
 * items there are now, how one is sent, and how one that arrives is put in place.
 *
 * Never synced: models on this device, sign-ins (subscriptions, and plugins with an account: each
 * device signs in itself, as a refreshed token would sign the other out), how the app looks, side
 * chats and temporary chats. What chats that don't sync used does, as bare token counts.
 */
export type Source = {
  store?: { subscribe: (fn: () => void) => () => void; persist: { hasHydrated: () => boolean; onFinishHydration: (fn: () => void) => () => void } };
  /** The items now. A value is replaced when its item changes, never changed in place. */
  items: () => Record<string, unknown>;
  /** An item that stays on this device. */
  held?: (id: string) => boolean;
  /** An item in the middle of changing. */
  busy?: (id: string) => boolean;
  /** When an item from before it was tracked last changed. */
  changedAt?: (id: string) => number | undefined;
  /** The secret that goes with an item, whose changes the store doesn't show. */
  secret?: (id: string) => Promise<string | null | undefined>;
  read: (id: string) => unknown;
  write: (id: string, value: any) => unknown;
  remove: (id: string) => unknown;
  /** One item from two that changed separately; without this the newer is kept. */
  merge?: (here: any, there: any, newer: 'here' | 'there') => unknown;
};

const json = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// ---- Chats and projects ----------------------------------------------------------------------

const chatOf = (id: string) => useChats.getState().conversations[id];

/** A chat as another device gets it: without what only means something here. The parts are shared
 * with the store, which never changes an item in place; the request serializes them as they are. */
export function exportChat(c: Conversation): Conversation {
  loadStub(c);
  const { observed: _o, queue: _q, snapshot: _s, ...rest } = c;
  return rest;
}

/** Puts a chat from another device in place, keeping what only means something here. */
export function putChat(c: Conversation, extra: Partial<Conversation> = {}) {
  const local = chatOf(c.id);
  const endpoint = resolveEndpoint(c.endpointId);
  useChats.getState().insert({
    ...c,
    ...(endpoint !== c.endpointId ? { endpointId: endpoint } : {}),
    ...(local?.observed ? { observed: local.observed } : {}),
    ...(local?.queue ? { queue: local.queue } : {}),
    ...extra,
  });
}

const chats: Source = {
  store: useChats,
  items: () => useChats.getState().conversations,
  held: (id) => staysHere(chatOf(id)),
  busy: (id) => isWorking(chatOf(id)),
  changedAt: (id) => chatOf(id).updatedAt,
  read: (id) => exportChat(chatOf(id)),
  write: (_, c: Conversation) => putChat(c),
  remove: (id) => useChats.getState().remove(id),
  merge: (here: Conversation, there: Conversation, newer) => mergeChats(here, there, newer === 'here' ? 'a' : 'b'),
};

const projects: Source = {
  store: useProjects,
  items: () => useProjects.getState().projects,
  held: (id) => !!projectHost(useProjects.getState().projects[id]),
  changedAt: (id) => useProjects.getState().projects[id].updatedAt,
  read: (id) => useProjects.getState().projects[id],
  write: (id, p: Project) => useProjects.setState((s) => ({ projects: { ...s.projects, [id]: p } })),
  // Its chats went on their own; this clears its files and its own memories.
  remove: (id) => deleteProject(id),
};

const flowOf = (id: string) => useWorkflows.getState().workflows[id];
const workflows: Source = {
  store: useWorkflows,
  items: () => useWorkflows.getState().workflows,
  // A folder project's sync too (it's used from every device, and runs only where the folder is).
  // Approval to run one is each device's own.
  changedAt: id => flowOf(id)?.updatedAt,
  read: flowOf,
  write: (id, w: Workflow) => {
    const incoming = { ...w, id };
    checkNames(incoming);
    validateGraph(incoming);
    useWorkflows.getState().put(incoming);
  },
  remove: id => useWorkflows.getState().remove(id),
};

// ---- Usage of chats that stay put -------------------------------------------------------------

const usage: Source = {
  store: useUsageLedger,
  items: () => useUsageLedger.getState().chats,
  read: (id) => useUsageLedger.getState().chats[id],
  write: (id, entry: LedgerChat) => {
    // From outside: only what a ledger entry could be.
    if (typeof entry?.chat !== 'string' || typeof entry.model !== 'string' || typeof entry.provider !== 'string') return;
    if (!Array.isArray(entry.u) || !entry.u.every((b) => Array.isArray(b) && b.length === 7 && [0, 2, 3, 4, 5, 6].every((i) => Number.isFinite(b[i])))) return;
    useUsageLedger.setState((s) => ({ chats: { ...s.chats, [id]: entry } }));
  },
  remove: (id) =>
    useUsageLedger.setState((s) => {
      const { [id]: _gone, ...chats } = s.chats;
      return { chats };
    }),
};

// ---- Schedules -------------------------------------------------------------------------------

const scheduleOf = (id: string) => useSchedules.getState().schedules[id];

const schedules: Source = {
  store: useSchedules,
  items: () => useSchedules.getState().schedules,
  // One in a folder project stays with the project, on its computer.
  held: (id) => {
    const projectId = scheduleOf(id)?.projectId;
    return !!projectId && !!projectHost(useProjects.getState().projects[projectId]);
  },
  changedAt: (id) => scheduleOf(id)?.updatedAt,
  read: (id) => scheduleOf(id),
  write: (id, s: Schedule) =>
    useSchedules.setState((st) => ({ schedules: { ...st.schedules, [id]: { ...s, endpointId: resolveEndpoint(s.endpointId) } } })),
  remove: (id) => useSchedules.getState().remove(id),
  // Settings from the one changed last; the run, and the count of runs, from whichever ran later, so
  // one device editing a schedule while another runs it keeps both.
  merge: (here: Schedule, there: Schedule, newer) => mergeSchedules(here, there, newer),
};

// ---- The always-on agent ----------------------------------------------------------------------

const agentOf = (id: string) => useAgent.getState().agents[id];

/** Its settings and what it has going on, each from where it changed last (see mergeAgents). Only the device it lives on runs it. */
const agents: Source = {
  store: useAgent,
  items: () => useAgent.getState().agents,
  changedAt: (id) => {
    const a = agentOf(id);
    return a && Math.max(a.configAt, a.stateAt);
  },
  read: (id) => agentOf(id),
  write: (id, a: Agent) => {
    if (!isAgent(a) || a.id !== id) return;
    const put = { ...a, config: { ...a.config, endpointId: resolveEndpoint(a.config.endpointId) } };
    useAgent.setState((s) => ({ agents: { ...s.agents, [id]: put } }));
  },
  remove: (id) => useAgent.getState().remove(id),
  merge: (here: Agent, there: Agent) => mergeAgents(here, there),
};

// ---- Providers -------------------------------------------------------------------------------

const endpointOf = (id: string) => useSettings.getState().endpoints.find((e) => e.id === id);

/** The endpoint an id stands for now: one set up twice was made one (see below). */
export function resolveEndpoint(id: string) {
  const { endpoints } = useSettings.getState();
  if (endpoints.some((e) => e.id === id)) return id;
  return endpoints.find((e) => e.mergedFrom?.includes(id))?.id ?? id;
}

type SentEndpoint = { endpoint: Endpoint; key: string | null };

const address = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase();
/** Every address a server was given: its main one and others, such as a LAN IP and a public one. */
const addressesOf = (e: Endpoint) => [e.baseUrl, ...(e.altBaseUrls ?? [])].map(address).filter(Boolean);
const headersOf = (e: Endpoint) => JSON.stringify(Object.entries(e.headers ?? {}).sort());

/**
 * Whether two endpoints are the same one, set up on each device before they were paired: the same
 * kind of service with the same key and headers, at an address they share. One device may reach the
 * server at its LAN address and another at its public one, and either may list the other as an
 * alternative.
 */
async function sameEndpoint(a: Endpoint, aKey: () => Promise<string | null>, b: Endpoint, bKey: () => Promise<string | null>) {
  if (a.type !== b.type) return false;
  if (isSubscriptionType(a.type)) return true;
  if (headersOf(a) !== headersOf(b)) return false;
  const there = new Set(addressesOf(b));
  if (!addressesOf(a).some((u) => there.has(u))) return false;
  return ((await aKey()) ?? '') === ((await bKey()) ?? '');
}

const endpoints: Source = {
  store: useSettings,
  items: () => Object.fromEntries(useSettings.getState().endpoints.filter((e) => e.type !== 'local').map((e) => [e.id, e])),
  secret: (id) => apiKeys.get(id),
  read: async (id): Promise<SentEndpoint> => {
    const { subscriptionAccount: _a, subscriptionAccounts: _b, accountMode: _m, activeAccountId: _i, subscriptionPlan: _p, ...endpoint } = endpointOf(id)!;
    return { endpoint: { ...(json(endpoint) as Endpoint), headers: endpoint.headers ?? {} }, key: isSubscriptionType(endpoint.type) ? null : await apiKeys.get(id) };
  },
  write: async (id, { endpoint, key }: SentEndpoint) => {
    const own = endpointOf(id);
    if (!own) {
      for (const e of useSettings.getState().endpoints) {
        if (e.type === 'local' || !(await sameEndpoint(e, () => apiKeys.get(e.id), endpoint, async () => key))) continue;
        return combine(e, endpoint, key);
      }
    }
    if (key !== null) await apiKeys.set(id, key);
    const { subscriptionAccount, subscriptionAccounts, accountMode, activeAccountId, subscriptionPlan } = own ?? ({} as Partial<Endpoint>);
    useSettings.getState().upsertEndpoint({
      ...endpoint,
      headers: endpoint.headers ?? {},
      ...(subscriptionAccounts ? { subscriptionAccount, subscriptionAccounts, accountMode, activeAccountId, subscriptionPlan } : {}),
    });
    for (const other of endpoint.mergedFrom ?? []) if (endpointOf(other)) await repoint(other, id);
  },
  remove: (id) => useSettings.getState().removeEndpoint(id),
};

/**
 * Makes one endpoint of two that are the same. Both devices do this on their own when they first
 * sync, so it goes the same way on each: the lower id stays, and remembers the other's, which
 * chats still to come may be using.
 */
async function combine(own: Endpoint, theirs: Endpoint, key: string | null) {
  const [stays, goes] = own.id < theirs.id ? [own, theirs] : [theirs, own];
  const { subscriptionAccount, subscriptionAccounts, accountMode, activeAccountId, subscriptionPlan } = own;
  const one: Endpoint = {
    ...goes,
    ...stays,
    headers: stays.headers ?? goes.headers ?? {},
    models: [...new Set([...stays.models, ...goes.models])],
    efforts: { ...goes.efforts, ...stays.efforts },
    contexts: { ...goes.contexts, ...stays.contexts },
    budgets: { ...goes.budgets, ...stays.budgets },
    modelOptions: { ...goes.modelOptions, ...stays.modelOptions },
    mergedFrom: [...new Set([...(stays.mergedFrom ?? []), ...(goes.mergedFrom ?? []), goes.id])].sort(),
    ...(subscriptionAccounts ? { subscriptionAccount, subscriptionAccounts, accountMode, activeAccountId, subscriptionPlan } : {}),
  };
  // Both addresses are kept, so a device that reached it one way still can.
  const seen = new Set([address(stays.baseUrl)]);
  const alts = [...(stays.altBaseUrls ?? []), goes.baseUrl, ...(goes.altBaseUrls ?? [])].filter((u) => {
    const a = address(u);
    if (!a || seen.has(a)) return false;
    seen.add(a);
    return true;
  });
  if (alts.length) one.altBaseUrls = alts;
  else if (stays.altBaseUrls) one.altBaseUrls = stays.altBaseUrls;
  else delete one.altBaseUrls;
  if (key) await apiKeys.set(stays.id, key);
  if (stays.id !== own.id) {
    for (const account of [undefined, ...(own.subscriptionAccounts ?? []).map((a) => a.id)]) {
      const creds = await subscriptionAuth.get(own.id, account);
      if (creds) await subscriptionAuth.set(stays.id, creds, account);
    }
  }
  // Already one: left as it is, so it doesn't count as changed again. Otherwise every sync that
  // brought the other copy in would change it, and it would never be sent back.
  if (stays.id !== own.id || canonical(one) !== canonical(own)) useSettings.getState().upsertEndpoint(one);
  if (goes.id === own.id) await repoint(goes.id, stays.id);
}

/**
 * Makes one of endpoints on this device that are the same server, which syncing made before it
 * knew them for the same (a LAN address on one device, a public one on the other). Every device
 * does the same, so they agree: the lower id stays. Subscriptions are left alone: two of one kind on
 * a device can be different accounts.
 */
export async function joinSameEndpoints() {
  const keys = new Map<string, Promise<string | null>>();
  const keyOf = (id: string) => () => {
    if (!keys.has(id)) keys.set(id, apiKeys.get(id));
    return keys.get(id)!;
  };
  for (;;) {
    const list = useSettings
      .getState()
      .endpoints.filter((e) => e.type !== 'local' && !isSubscriptionType(e.type))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let pair: [Endpoint, Endpoint] | undefined;
    search: for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (await sameEndpoint(list[i], keyOf(list[i].id), list[j], keyOf(list[j].id))) {
          pair = [list[i], list[j]];
          break search;
        }
      }
    }
    if (!pair) return;
    const [stays, goes] = pair;
    await combine(goes, stays, null);
  }
}

/** An orchestrator pair whose provider became another one, told to use the endpoint that took its place. */
function movePair(pair: OrchestratorPair, from: string, to: string): OrchestratorPair {
  const planner = pair.planner.endpointId === from ? { ...pair.planner, endpointId: to } : pair.planner;
  const executor = pair.executor.endpointId === from ? { ...pair.executor, endpointId: to } : pair.executor;
  return planner === pair.planner && executor === pair.executor ? pair : { ...pair, planner, executor };
}

/** Moves everything that uses one endpoint to another, and removes it. */
async function repoint(from: string, to: string) {
  const s = useSettings.getState();
  const move = <T extends { endpointId: string } | null>(ref: T): T => (ref?.endpointId === from ? { ...ref, endpointId: to } : ref);
  const efforts = Object.fromEntries(
    Object.entries(s.efforts).map(([k, v]) => (k.startsWith(`${from}/`) ? [`${to}${k.slice(from.length)}`, v] : [k, v]))
  );
  useSettings.setState({
    active: move(s.active),
    titleModel: move(s.titleModel),
    suggestionModel: move(s.suggestionModel),
    followUpSuggestionModel: move(s.followUpSuggestionModel),
    memoryModel: move(s.memoryModel),
    embeddingModel: move(s.embeddingModel),
    skillModel: move(s.skillModel),
    sideModel: move(s.sideModel),
    ...(s.computer?.live?.endpointId === from ? { computer: { ...s.computer, live: move(s.computer.live) } } : {}),
    subagentModel: move(s.subagentModel),
    subagentModels: s.subagentModels
      .map(move)
      .filter((r, i, all) => all.findIndex((o) => o.endpointId === r.endpointId && o.model === r.model) === i),
    favoriteModels: [...new Set(s.favoriteModels.map((k) => (k.startsWith(`${from}/`) ? `${to}${k.slice(from.length)}` : k)))],
    // Both sides of every pair that named it, so a pair keeps working instead of showing as broken.
    orchestrators: s.orchestrators.map((p) => movePair(p, from, to)),
    efforts,
  });
  // The other device does the same to its copies, so these don't count as changes to sync.
  quietly(() => {
    const { conversations, setModel } = useChats.getState();
    // A chat's pair rides along with the move: left out, the last argument would clear it.
    for (const c of Object.values(conversations)) if (c.endpointId === from) setModel(c.id, to, c.model, c.orchestratorId);
    const { schedules: all } = useSchedules.getState();
    if (Object.values(all).some((x) => x.endpointId === from)) {
      useSchedules.setState({
        schedules: Object.fromEntries(Object.entries(all).map(([id, x]) => [id, x.endpointId === from ? { ...x, endpointId: to } : x])),
      });
    }
    const { agents: living } = useAgent.getState();
    if (Object.values(living).some((a) => a.config.endpointId === from)) {
      useAgent.setState({
        agents: Object.fromEntries(Object.entries(living).map(([id, a]) => [id, a.config.endpointId === from ? { ...a, config: { ...a.config, endpointId: to } } : a])),
      });
    }
  });
  if (endpointOf(from)) s.removeEndpoint(from);
}

let quiet = false;
export const isQuiet = () => quiet;
function quietly(fn: () => void) {
  quiet = true;
  try {
    fn();
  } finally {
    quiet = false;
  }
}

const bridges: Source = {
  store: useBackends,
  items: () => Object.fromEntries(useBackends.getState().remotes.map((b) => [b.id, b])),
  secret: (id) => apiKeys.get(`bridge_${id}`),
  read: async (id) => ({ backend: useBackends.getState().remotes.find((b) => b.id === id), token: await apiKeys.get(`bridge_${id}`) }),
  write: async (id, { backend, token }: { backend: RemoteBackend; token: string | null }) => {
    if (token) await apiKeys.set(`bridge_${id}`, token);
    useBackends.getState().save(backend);
  },
  remove: (id) => useBackends.getState().remove(id),
};

/** API keys of web search services, which belong to no setting of their own. */
const searchKeys: Source = {
  items: () => ({}),
  read: (id) => apiKeys.get(searchKeyId(id as SearchProvider)),
  write: (id, key: string) => apiKeys.set(searchKeyId(id as SearchProvider), key),
  remove: (id) => apiKeys.remove(searchKeyId(id as SearchProvider)),
};
export const searchKeyIds = Object.keys(SEARCH_PROVIDERS).filter((p) => SEARCH_PROVIDERS[p as SearchProvider].key !== 'none');

// ---- Settings --------------------------------------------------------------------------------

/** How chats and the agent work. How the app looks is each device's own. */
const SETTINGS = [
  'efforts', 'tools', 'disabledTools', 'maxSteps', 'goalMaxTurns', 'web', 'search', 'compression', 'customInstructions', 'memory',
  'memoryAuto', 'memoryAll', 'skillsAuto', 'titleGeneration', 'suggestions', 'titleModel', 'suggestionModel', 'memoryModel', 'embeddingModel', 'skillModel',
  'suggestionRefresh', 'followUpSuggestions', 'followUpSuggestionModel', 'followUp', 'subagentMaxDepth', 'subagentParallelism', 'subagentModel', 'subagentModels',
  'voice', 'favoriteModels',
] as const;
type SettingKey = (typeof SETTINGS)[number];

const isSetting = (id: string): id is SettingKey => (SETTINGS as readonly string[]).includes(id);
const usual = () => useSettings.getInitialState();

const settings: Source = {
  store: useSettings,
  // One still as it comes isn't an item, so a new device doesn't reset what was set up on another.
  items: () => {
    const now = useSettings.getState();
    return Object.fromEntries(SETTINGS.filter((k) => !same(now[k], usual()[k])).map((k) => [k, now[k]]));
  },
  read: (id) => ({ value: useSettings.getState()[id as SettingKey] }),
  write: (id, { value }: { value: unknown }) => {
    if (isSetting(id)) useSettings.setState({ [id]: value });
  },
  remove: (id) => {
    if (isSetting(id)) useSettings.setState({ [id]: usual()[id] });
  },
  merge: (here: { value: any }, there: { value: any }, newer) => {
    const [top, under] = newer === 'here' ? [here.value, there.value] : [there.value, here.value];
    // Effort levels are per model, so both devices' choices fit together.
    const perModel = [top, under].every((v) => v && typeof v === 'object' && !Array.isArray(v)) && Object.keys({ ...top, ...under }).every((k) => k.includes('/'));
    return { value: perModel ? { ...under, ...top } : top };
  },
};

/** A pair that names a provider this device merged into another one while it was on its way. */
function resettlePair(pair: OrchestratorPair): OrchestratorPair {
  const side = (ref: OrchestratorPair['planner']) => {
    const endpointId = resolveEndpoint(ref.endpointId);
    return endpointId === ref.endpointId ? ref : { ...ref, endpointId };
  };
  const planner = side(pair.planner);
  const executor = side(pair.executor);
  return planner === pair.planner && executor === pair.executor ? pair : { ...pair, planner, executor };
}

/**
 * The named planner/executor pairs from Settings, one item each so two devices that made different
 * pairs keep both. They go after the endpoints, since a pair is only usable once the provider it
 * names is here. Which pair a device is on stays that device's own, like the model it picked.
 */
const orchestratorOf = (id: string) => useSettings.getState().orchestrators.find((p) => p.id === id);

const orchestrators: Source = {
  store: useSettings,
  items: () => Object.fromEntries(useSettings.getState().orchestrators.map((p) => [p.id, p])),
  read: (id) => orchestratorOf(id),
  write: (id, pair: unknown) => {
    // From outside: only what a pair could be, and only under the key it came in under.
    const kept = sanitizeOrchestrator(pair);
    if (!kept || kept.id !== id) return;
    useSettings.getState().putOrchestrator(resettlePair(kept));
  },
  remove: (id) => useSettings.getState().removeOrchestrator(id),
};

const memories: Source = {
  store: useMemory,
  items: () => Object.fromEntries(useMemory.getState().memories.map((m) => [m.id, m])),
  held: (id) => {
    const m = useMemory.getState().memories.find((x) => x.id === id);
    return !!m?.projectId && !!projectHost(useProjects.getState().projects[m.projectId]);
  },
  changedAt: (id) => useMemory.getState().memories.find((m) => m.id === id)?.updatedAt,
  read: (id) => useMemory.getState().memories.find((m) => m.id === id),
  write: (id, memory: Memory) =>
    useMemory.setState((s) => {
      const others = s.memories.filter((m) => m.id !== id);
      // The same fact noted on both devices is kept once, whichever came first.
      const twin = others.find((m) => m.projectId === memory.projectId && normalize(m.text) === normalize(memory.text));
      if (twin && twin.id < id) return memory.sensitive && !twin.sensitive ? { memories: s.memories.map((m) => (m === twin ? { ...m, sensitive: true } : m)) } : s;
      const kept = others.filter((m) => m !== twin);
      // Judged differently on the two, it stays between the user and their own chats.
      if (twin?.sensitive && !memory.sensitive) memory = { ...memory, sensitive: true };
      return { memories: [...kept, memory].sort((a, b) => a.createdAt - b.createdAt) };
    }),
  remove: (id) => useMemory.setState((s) => ({ memories: s.memories.filter((m) => m.id !== id) })),
};

const skills: Source = {
  store: useSkills,
  items: () => useSkills.getState().skills,
  changedAt: (name) => useSkills.getState().skills[name].updatedAt,
  read: (name) => ({
    skill: useSkills.getState().skills[name],
    md: readSkillMd(name),
    files: Object.fromEntries(listSkillFiles(name).map((f) => [f.path, base64EncodeBytes(skillFile(name, f.path).bytesSync())])),
  }),
  write: (name, { skill, md, files }: { skill: Skill; md: string; files: Record<string, string> }) => {
    // Both are checked before anything is deleted: they come from outside.
    const dir = skillDir(checkName(name));
    const paths = Object.entries(files).map(([path, data]): [string, string] => [skillPath(path), data]);
    if (dir.exists) dir.delete();
    dir.create({ intermediates: true });
    new File(dir, SKILL_FILE).writeSync(md);
    for (const [path, data] of paths) {
      const parent = path.split('/').slice(0, -1);
      const folder = parent.length ? new Directory(dir, ...parent) : dir;
      if (!folder.exists) folder.create({ intermediates: true });
      skillFile(name, path).writeSync(data, { encoding: 'base64' });
    }
    useSkills.getState().put(skill);
  },
  remove: (name) => deleteSkill(name),
};

// ---- Plugins ---------------------------------------------------------------------------------

/**
 * "i:<plugin>" that it's added, "c:<provider>" one's own OAuth client, "t:<provider>" a pasted token,
 * "m:<provider>" an MCP server that needs no account. The ones with an account are connected on
 * each device.
 *
 * One linked by a code (WhatsApp) stays out of it: adding and removing it is linking and unlinking
 * this device, so taking it off a phone mustn't take it off the computer the agent answers from.
 */
const linkedHere = (id: string) => {
  const plugin = id.startsWith('i:') ? pluginById(id.slice(2)) : undefined;
  return !!plugin && plugin.provider !== 'none' && PROVIDERS[plugin.provider].auth.kind === 'qr';
};
const tokenProviders = () =>
  (Object.entries(usePlugins.getState().accounts) as [ProviderId, PluginAccount][]).filter(([p]) => PROVIDERS[p]?.auth.kind === 'token');
const openServers = () =>
  (Object.entries(usePlugins.getState().mcp) as [ProviderId, McpConnection][]).filter(([p]) => {
    const auth = PROVIDERS[p]?.auth;
    return auth?.kind === 'mcp' && auth.open;
  });

const plugins: Source = {
  store: usePlugins,
  items: () => {
    const s = usePlugins.getState();
    return Object.fromEntries([
      ...Object.entries(s.installed).map(([k, v]) => [`i:${k}`, v]),
      ...Object.entries(s.clients).map(([k, v]) => [`c:${k}`, v]),
      ...tokenProviders().map(([k, v]) => [`t:${k}`, v]),
      ...openServers().map(([k, v]) => [`m:${k}`, v]),
    ]);
  },
  held: linkedHere,
  changedAt: (id) => (id.startsWith('i:') ? usePlugins.getState().installed[id.slice(2) as keyof ReturnType<typeof usePlugins.getState>['installed']]?.installedAt : undefined),
  secret: async (id) => (id.startsWith('t:') ? (await subscriptionAuth.get(pluginSlot(id.slice(2) as ProviderId)))?.accessToken : undefined),
  read: async (id) => {
    const name = id.slice(2);
    const s = usePlugins.getState();
    if (id.startsWith('i:')) return s.installed[name as keyof typeof s.installed];
    const provider = name as ProviderId;
    if (id.startsWith('c:')) return s.clients[provider];
    if (id.startsWith('t:')) return { account: s.accounts[provider], creds: await subscriptionAuth.get(pluginSlot(provider)) };
    return { mcp: s.mcp[provider], account: s.accounts[provider] };
  },
  write: async (id, value: any) => {
    const s = usePlugins.getState();
    const name = id.slice(2);
    const provider = name as ProviderId;
    if (id.startsWith('i:')) usePlugins.setState({ installed: { ...s.installed, [name]: value as InstalledPlugin } });
    else if (id.startsWith('c:')) s.setClient(provider, value as PluginClient);
    else if (id.startsWith('t:')) {
      const { account, creds } = value as { account: PluginAccount; creds: SubscriptionCredentials | null };
      if (creds) await subscriptionAuth.set(pluginSlot(provider), creds);
      s.setAccount(provider, account);
    } else {
      s.setMcp(provider, (value as { mcp: McpConnection }).mcp);
      s.setAccount(provider, (value as { account?: PluginAccount }).account ?? null);
    }
  },
  remove: async (id) => {
    const s = usePlugins.getState();
    const provider = id.slice(2) as ProviderId;
    if (id.startsWith('i:')) s.uninstall([id.slice(2) as Parameters<typeof s.uninstall>[0][number]]);
    else if (id.startsWith('c:')) s.setClient(provider, null);
    else {
      if (id.startsWith('t:')) await subscriptionAuth.remove(pluginSlot(provider));
      else s.setMcp(provider, null);
      s.setAccount(provider, null);
    }
  },
};

// ---- Widgets ---------------------------------------------------------------------------------

const widgetOf = (key: string) => useWidgetState.getState().saved[key];

/**
 * What the user put into the chats' widgets (clanker.save: a quiz's answers, a checklist's ticks), by
 * widget key. One saved in a temporary chat, a side chat or outside a chat stays here, as does one
 * from before widgets synced (it can't say which chat it's from), and one whose chat doesn't sync.
 * A folder project's chats don't sync but are used from every device (see ./hosted), so what's put
 * into their widgets does.
 */
const widgets: Source = {
  store: useWidgetState,
  items: () => useWidgetState.getState().saved,
  held: (key) => {
    const w = widgetOf(key);
    if (!w) return false;
    if (w.local || !w.chat) return true;
    const c = chatOf(w.chat);
    return !!c && (c.memory === false || !!c.sync?.off);
  },
  changedAt: (key) => widgetOf(key)?.at,
  read: (key) => {
    const { local: _l, ...w } = widgetOf(key);
    return w;
  },
  write: (key, w: SavedWidget) => {
    // From outside: only what a widget could have saved here.
    if (typeof w?.json !== 'string' || w.json.length > WIDGET_STATE_MAX || typeof w.at !== 'number') return;
    useWidgetState.getState().put(key, { json: w.json, at: w.at, ...(typeof w.chat === 'string' ? { chat: w.chat } : {}) });
  },
  remove: (key) => useWidgetState.getState().remove(key),
};

// ---- Task boards -----------------------------------------------------------------------------

const boardOf = (key: string) => useBoards.getState().boards[key];

/**
 * The task boards (store/boards), by board key: a project's, which syncs also for a folder project
 * (its chats don't, but are used from every device, like its widgets), or a chat's own, which stays
 * here when its chat does. Two devices' changes come together task by task.
 */
const boards: Source = {
  store: useBoards,
  items: () => useBoards.getState().boards,
  held: (key) => {
    if (!key.startsWith('chat:')) return false;
    const c = chatOf(key.slice('chat:'.length));
    return !!c && staysHere(c);
  },
  changedAt: (key) => boardOf(key)?.updatedAt,
  read: (key) => boardOf(key),
  write: (key, b: Board) => {
    // From outside: only what a board could be.
    if (!b || typeof b !== 'object' || typeof b.updatedAt !== 'number' || !b.tasks || typeof b.tasks !== 'object') return;
    const tasks = Object.fromEntries(
      Object.entries(b.tasks)
        .filter(([id, t]) => t && t.id === id && typeof t.title === 'string' && isColumn(t.column) && typeof t.updatedAt === 'number')
        .map(([id, t]) => {
          const { images, model, ...rest } = t;
          const good = Array.isArray(images) ? images.filter(isTaskImage) : [];
          return [id, { ...rest, ...(good.length ? { images: good } : {}), ...(isModelRef(model) ? { model: { endpointId: model.endpointId, model: model.model } } : {}) }];
        })
    );
    useBoards.getState().put(key, { ...b, tasks });
  },
  remove: (key) => useBoards.getState().removeBoard(key),
  merge: (here: Board, there: Board, newer) => mergeBoards(here, there, newer),
};

// ----------------------------------------------------------------------------------------------

/** In the order they're put in place: what others refer to comes first. */
export const SOURCES: Record<string, Source> = {
  e: endpoints,
  // The pairs name endpoints, so they come after them (and before the chats that name a pair).
  o: orchestrators,
  b: bridges,
  k: searchKeys,
  s: settings,
  l: plugins,
  y: skills,
  p: projects,
  m: memories,
  c: chats,
  // Token counts of the chats that don't sync.
  u: usage,
  // After the projects and chats they point at.
  f: workflows,
  j: schedules,
  // Not "w": that's workspaces' files (see ./sync).
  g: widgets,
  n: boards,
  // After its chats.
  a: agents,
};

export const kindOf = (key: string) => key.slice(0, key.indexOf(':'));
export const idOf = (key: string) => key.slice(key.indexOf(':') + 1);
export const sourceOf = (key: string): Source | undefined => SOURCES[kindOf(key)];

/** Keys in the order their kinds are put in place. */
export const inOrder = (keys: string[]) => {
  const order = Object.keys(SOURCES);
  return [...keys].sort((a, b) => order.indexOf(kindOf(a)) - order.indexOf(kindOf(b)));
};

export const fingerprint = (secret: string | null | undefined) => (secret ? sha256Hex(secret).slice(0, 16) : '');
