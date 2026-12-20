import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { defaultEffort, isSubscriptionType, type Endpoint } from '@/lib/providers';
import { DEFAULT_SPEECH_MODEL, isSpeechModelId, type SpeechModelId } from '@/lib/speech/models';
import { isDesktop } from '@/platform/desktop';
import { DEFAULT_SWARM_LEAD, SWARM_ROLES, swarmLeadNameError, type SwarmRole } from '@/lib/swarm/core';
import { mirror } from '@/lib/mirror';
import { endpointHeaderSecrets, persistedEndpoint } from '@/lib/secrets';
import { apiKeys, jsonFileStorage } from '@/lib/storage';
import { subscriptionAuth } from '@/lib/subscriptions/credentials';
import { useSubscriptionUsage } from './subscriptionUsage';

export type ThemePreference = 'system' | 'light' | 'dark';

export type ModelRef = { endpointId: string; model: string };

/** When history is compressed on its own, as percentages of the model's context budget. */
export type CompressionConfig = { trigger: number; target: number };

export const COMPRESSION_DEFAULTS: CompressionConfig = { trigger: 60, target: 30 };
export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 4000;

/**
 * Subagent limits as they start. Neither has an upper bound: depth is at least 1 level, and a
 * parallelism limit of 0 turns subagents off.
 */
export const SUBAGENT_DEFAULTS = { depth: 1, parallelism: 5 };
export const SUBAGENT_MIN = { depth: 1, parallelism: 0 };

/** A whole number of at least `min`, or `fallback` for anything that isn't a number. */
export function wholeAtLeast(n: unknown, min: number, fallback: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback;
}

/** What sending does while a reply is running: wait for it to finish, or steer it mid-task. */
export type FollowUpMode = 'queue' | 'steer';

/** When prompt suggestions are written afresh: once a day, each time the app starts, or for every new chat. */
export type SuggestionRefresh = 'daily' | 'launch' | 'chat';

/**
 * Reply work: collapsed (compact), open with folded summaries (normal), open with only
 * the current summary expanded (detailed), or fully open (verbose). At completion all summaries
 * fold, and only verbose keeps the work open.
 */
export type ChatDetail = 'compact' | 'normal' | 'detailed' | 'verbose';

export type SearchProvider = 'firecrawl' | 'duckduckgo' | 'exa' | 'brave' | 'tavily' | 'searxng';

/** Voice mode (dictation): which on-device model, language, and how the transcript is shaped. */
export type VoiceSettings = {
  model: SpeechModelId;
  /** ISO-639-1 code, or 'auto'. */
  language: string;
  /** Words and names the transcriber should get right. */
  vocabulary: string[];
  /** Bias recognition with terms from the chat, project, skills and draft. */
  bias: boolean;
  /** Show text in the composer while still speaking. */
  liveInsert: boolean;
  /** Run the tidy pass over finished transcripts. */
  polish: boolean;
};

export const VOICE_DEFAULTS: VoiceSettings = {
  model: DEFAULT_SPEECH_MODEL,
  language: 'en',
  vocabulary: [],
  bias: true,
  liveInsert: true,
  polish: false,
};

/**
 * Computer use. `off` hides the tools entirely; `observe` only highlights and annotates;
 * `ask` runs navigation and asks before consequential actions; `auto` skips those questions
 * (hard blocks such as password fields and security prompts stay in every mode).
 */
export type ComputerMode = 'off' | 'observe' | 'ask' | 'auto';

/** The realtime model that drives live screen-plus-voice sessions (OpenAI Realtime, Gemini Live). */
export type ComputerLive = { endpointId: string; model: string; speak: boolean; provider: 'openai' | 'gemini' };

export type ComputerSettings = {
  mode: ComputerMode;
  live: ComputerLive | null;
  /** End a run on its own after this many minutes. */
  limitMinutes: number;
  /**
   * Let the model think (reason) before each step while it uses the computer. Off, a chat with a
   * computer session running answers at the model's lowest effort, which is much quicker per step.
   */
  think: boolean;
  /** Hide Clanker's own window while the agent works on the computer. */
  minimize: boolean;
};

export const COMPUTER_DEFAULTS: ComputerSettings = {
  mode: 'off',
  live: null,
  limitMinutes: 10,
  think: false,
  minimize: false,
};

/** Where web_search sends queries. Keys live in SecureStore under `search-<provider>`. */
export type SearchConfig = { provider: SearchProvider; /** SearXNG instance URL. */ url?: string };

// Hosted APIs whose current models all have windows of 128K tokens or more, though not every one reports it.
const LARGE_CONTEXT_HOSTS =
  /api\.openai\.com|chatgpt\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.deepseek\.com|api\.mistral\.ai|api\.x\.ai/i;

const DEFAULT_BUDGET = 32_000;

const effortKey = (ref: ModelRef) => `${ref.endpointId}/${ref.model}`;

interface SettingsState {
  endpoints: Endpoint[];
  active: ModelRef | null;
  theme: ThemePreference;
  /** Chosen effort level per model, keyed by `endpointId/model`. */
  efforts: Record<string, string>;
  /** Whether models get the file, script and shell tools. */
  tools: boolean;
  /** Tools the user turned off one by one, by name. */
  disabledTools: string[];
  /** Rounds of tool calls a reply may make before it is stopped, or null for no limit. */
  maxSteps: number | null;
  /** Turns in a row the app sends by itself to keep a goal going before it waits for the user. */
  goalMaxTurns: number;
  /** Whether the composer shows a context usage meter while typing. */
  contextUsage: boolean;
  /** Whether replies show the model's decode speed over the chat's last 10 responses. */
  decodeSpeed: boolean;
  /** Whether replies show how much of the prompt the server had cached over the chat's last 10 responses. */
  cacheHits: boolean;
  /** Whether a new chat shows the activity calendar of recent token use. */
  activityCalendar: boolean;
  /** Whether models with tools also get web search and fetch. */
  web: boolean;
  search: SearchConfig;
  compression: CompressionConfig;
  /** User-written defaults for chat replies. */
  customInstructions: string;
  /** Whether chats use and save memories about the user. */
  memory: boolean;
  /** Whether a short request after each reply saves anything worth remembering from it. */
  memoryAuto: boolean;
  /** Whether models create and improve skills from their work: skill_manage, and a review after long tasks. */
  skillsAuto: boolean;
  /** Whether the chat lists show archived chats. */
  showArchived: boolean;
  /** Whether a short request after the first reply names the chat. */
  titleGeneration: boolean;
  /** Whether new chats show automatically generated prompt suggestions. */
  suggestions: boolean;
  /** Whether chat text can be selected by holding it (to copy it or ask about it). */
  textSelection: boolean;
  /** Whether replies that finish, or stop to ask something, while the app is out of sight are announced (lib/notifications). */
  notifications: boolean;
  /** The model that names chats, or null for the chat's own model. */
  titleModel: ModelRef | null;
  /** The model that writes prompt suggestions, or null for the selected model. */
  suggestionModel: ModelRef | null;
  /** The model that saves memories after each reply, or null for the chat's own model. */
  memoryModel: ModelRef | null;
  /** The model that reviews long tasks for skills to save, or null for the chat's own model. */
  skillModel: ModelRef | null;
  suggestionRefresh: SuggestionRefresh;
  /**
   * How deep subagents may nest: 1 lets the chat's model start subagents that can't start their
   * own, 2 lets those start one more level, and so on (see lib/subagents).
   */
  subagentMaxDepth: number;
  /** Subagents that may work at once, across the whole app. */
  subagentParallelism: number;
  /** The model subagents use unless they pick another, or null for the chat's own model. */
  subagentModel: ModelRef | null;
  /** Models agents may pick for a subagent; empty means they always get the default. */
  subagentModels: ModelRef[];
  /** The model the side chat answers with, or null for the one picked for the chat (see lib/sideChat). */
  sideModel: ModelRef | null;
  swarmLeadName: string;
  /** Where a swarm board shows: docked in a column beside the chat, or as a popup. A window too
   * narrow for the column shows the popup whatever this says (see SwarmPanel). */
  swarmBoardPlacement: 'popup' | 'side';
  /** Models the three swarm roles use unless the setup form changes them; null follows the chat's model (workers follow the subagent model). */
  swarmRoleModels: Record<SwarmRole, ModelRef | null>;
  /** Reasoning levels saved per swarm role; null keeps each model's own setting. */
  swarmRoleEfforts: Record<SwarmRole, string | null>;
  /** Whether providers and models show as brand marks with tidied names instead of raw ids. */
  friendlyModelNames: boolean;
  /** Starry, glowing backgrounds behind the chat and effort picker while effort is at its highest. */
  specialEffects: boolean;
  chatDetail: ChatDetail;
  followUp: FollowUpMode;
  voice: VoiceSettings;
  computer: ComputerSettings;
  upsertEndpoint: (endpoint: Endpoint) => void;
  removeEndpoint: (id: string) => void;
  setActive: (ref: ModelRef) => void;
  setTheme: (theme: ThemePreference) => void;
  setEffort: (ref: ModelRef, level: string) => void;
  setTools: (on: boolean) => void;
  setToolsEnabled: (names: string[], on: boolean) => void;
  setMaxSteps: (steps: number | null) => void;
  setGoalMaxTurns: (turns: number) => void;
  setContextUsage: (on: boolean) => void;
  setDecodeSpeed: (on: boolean) => void;
  setCacheHits: (on: boolean) => void;
  setActivityCalendar: (on: boolean) => void;
  setWeb: (on: boolean) => void;
  setSearch: (search: SearchConfig) => void;
  setCompression: (compression: CompressionConfig) => void;
  setCustomInstructions: (instructions: string) => void;
  setMemory: (on: boolean) => void;
  setMemoryAuto: (on: boolean) => void;
  setSkillsAuto: (on: boolean) => void;
  setShowArchived: (on: boolean) => void;
  setTitleGeneration: (on: boolean) => void;
  setSuggestions: (on: boolean) => void;
  setTextSelection: (on: boolean) => void;
  setNotifications: (on: boolean) => void;
  setTitleModel: (ref: ModelRef | null) => void;
  setSuggestionModel: (ref: ModelRef | null) => void;
  setMemoryModel: (ref: ModelRef | null) => void;
  setSkillModel: (ref: ModelRef | null) => void;
  setSuggestionRefresh: (when: SuggestionRefresh) => void;
  setSubagentMaxDepth: (depth: number) => void;
  setSubagentParallelism: (n: number) => void;
  setSubagentModel: (ref: ModelRef | null) => void;
  setSubagentModels: (refs: ModelRef[]) => void;
  setSideModel: (ref: ModelRef | null) => void;
  setSwarmLeadName: (name: string) => void;
  setSwarmBoardPlacement: (placement: 'popup' | 'side') => void;
  setSwarmRoleModel: (role: SwarmRole, ref: ModelRef | null) => void;
  setSwarmRoleEffort: (role: SwarmRole, level: string | null) => void;
  setFriendlyModelNames: (on: boolean) => void;
  setSpecialEffects: (on: boolean) => void;
  setChatDetail: (detail: ChatDetail) => void;
  setFollowUp: (mode: FollowUpMode) => void;
  setVoice: (patch: Partial<VoiceSettings>) => void;
  setComputer: (patch: Partial<ComputerSettings>) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      endpoints: [],
      active: null,
      theme: 'system',
      efforts: {},
      tools: true,
      disabledTools: [],
      maxSteps: null,
      goalMaxTurns: 20,
      // The context ring takes little room in a desktop composer, so it shows by default there; on a phone it stays off.
      contextUsage: isDesktop(),
      decodeSpeed: false,
      cacheHits: false,
      activityCalendar: true,
      web: true,
      search: { provider: 'firecrawl' },
      compression: COMPRESSION_DEFAULTS,
      customInstructions: '',
      memory: true,
      memoryAuto: true,
      skillsAuto: true,
      showArchived: false,
      titleGeneration: true,
      suggestions: true,
      textSelection: true,
      notifications: true,
      titleModel: null,
      suggestionModel: null,
      memoryModel: null,
      skillModel: null,
      suggestionRefresh: 'launch',
      subagentMaxDepth: SUBAGENT_DEFAULTS.depth,
      subagentParallelism: SUBAGENT_DEFAULTS.parallelism,
      subagentModel: null,
      subagentModels: [],
      sideModel: null,
      swarmLeadName: DEFAULT_SWARM_LEAD,
      swarmBoardPlacement: 'side',
      swarmRoleModels: { planner: null, worker: null, verifier: null },
      swarmRoleEfforts: { planner: null, worker: null, verifier: null },
      friendlyModelNames: true,
      specialEffects: true,
      chatDetail: 'normal',
      followUp: 'queue',
      voice: VOICE_DEFAULTS,
      computer: COMPUTER_DEFAULTS,
      upsertEndpoint: (next) => {
        const existing = get().endpoints.find((e) => e.id === next.id);
        // No headers means "unchanged" (an endpoint read before its headers were loaded from the
        // keychain); the editor always passes them, as an empty set when there are none.
        const endpoint = next.headers === undefined && existing?.headers ? { ...next, headers: existing.headers } : next;
        const endpoints = existing
          ? get().endpoints.map((e) => (e.id === endpoint.id ? endpoint : e))
          : [...get().endpoints, endpoint];
        let active = get().active;
        // Pick a model for the user if nothing usable is selected yet.
        const activeValid = active && endpoints.some((e) => e.id === active!.endpointId && e.models.includes(active!.model));
        if (!activeValid && endpoint.models.length) active = { endpointId: endpoint.id, model: endpoint.models[0] };
        set({ endpoints, active });
      },
      removeEndpoint: (id) => {
        const target = get().endpoints.find((e) => e.id === id);
        apiKeys.remove(id);
        if (target && isSubscriptionType(target.type)) {
          const ids = target.subscriptionAccounts?.map((a) => a.id) ?? [];
          void subscriptionAuth.removeAll(id, ids);
          useSubscriptionUsage.getState().removeEndpointUsage(id);
        }
        const endpoints = get().endpoints.filter((e) => e.id !== id);
        let active = get().active;
        if (active?.endpointId === id) {
          const next = endpoints.find((e) => e.models.length);
          active = next ? { endpointId: next.id, model: next.models[0] } : null;
        }
        const efforts = Object.fromEntries(Object.entries(get().efforts).filter(([k]) => !k.startsWith(`${id}/`)));
        // Side tasks that used the removed endpoint go back to the chat's model.
        const titleModel = get().titleModel?.endpointId === id ? null : get().titleModel;
        const suggestionModel = get().suggestionModel?.endpointId === id ? null : get().suggestionModel;
        const memoryModel = get().memoryModel?.endpointId === id ? null : get().memoryModel;
        const skillModel = get().skillModel?.endpointId === id ? null : get().skillModel;
        const subagentModel = get().subagentModel?.endpointId === id ? null : get().subagentModel;
        const subagentModels = get().subagentModels.filter((r) => r.endpointId !== id);
        const sideModel = get().sideModel?.endpointId === id ? null : get().sideModel;
        // Swarm roles that used it follow the chat's model again.
        const swarmRoleModels = Object.fromEntries(
          SWARM_ROLES.map((role) => [role, get().swarmRoleModels[role]?.endpointId === id ? null : get().swarmRoleModels[role]]),
        ) as Record<SwarmRole, ModelRef | null>;
        set({ endpoints, active, efforts, titleModel, suggestionModel, memoryModel, skillModel, subagentModel, subagentModels, sideModel, swarmRoleModels });
      },
      setActive: (active) => set({ active }),
      setTheme: (theme) => set({ theme }),
      setEffort: (ref, level) => set({ efforts: { ...get().efforts, [effortKey(ref)]: level } }),
      setTools: (tools) => set({ tools }),
      setToolsEnabled: (names, on) => {
        const rest = get().disabledTools.filter((n) => !names.includes(n));
        set({ disabledTools: on ? rest : [...rest, ...names] });
      },
      setMaxSteps: (maxSteps) => set({ maxSteps }),
      setGoalMaxTurns: (goalMaxTurns) => set({ goalMaxTurns }),
      setContextUsage: (contextUsage) => set({ contextUsage }),
      setDecodeSpeed: (decodeSpeed) => set({ decodeSpeed }),
      setCacheHits: (cacheHits) => set({ cacheHits }),
      setActivityCalendar: (activityCalendar) => set({ activityCalendar }),
      setWeb: (web) => set({ web }),
      setSearch: (search) => set({ search }),
      setCompression: (compression) => set({ compression }),
      setCustomInstructions: (instructions) => set({ customInstructions: instructions.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS) }),
      setMemory: (memory) => set({ memory }),
      setMemoryAuto: (memoryAuto) => set({ memoryAuto }),
      setSkillsAuto: (skillsAuto) => set({ skillsAuto }),
      setShowArchived: (showArchived) => set({ showArchived }),
      setTitleGeneration: (titleGeneration) => set({ titleGeneration }),
      setSuggestions: (suggestions) => set({ suggestions }),
      setTextSelection: (textSelection) => set({ textSelection }),
      setNotifications: (notifications) => set({ notifications }),
      setTitleModel: (titleModel) => set({ titleModel }),
      setSuggestionModel: (suggestionModel) => set({ suggestionModel }),
      setMemoryModel: (memoryModel) => set({ memoryModel }),
      setSkillModel: (skillModel) => set({ skillModel }),
      setSuggestionRefresh: (suggestionRefresh) => set({ suggestionRefresh }),
      setSubagentMaxDepth: (depth) =>
        set({ subagentMaxDepth: wholeAtLeast(depth, SUBAGENT_MIN.depth, SUBAGENT_DEFAULTS.depth) }),
      setSubagentParallelism: (n) =>
        set({ subagentParallelism: wholeAtLeast(n, SUBAGENT_MIN.parallelism, SUBAGENT_DEFAULTS.parallelism) }),
      setSubagentModel: (subagentModel) => set({ subagentModel }),
      setSubagentModels: (subagentModels) => set({ subagentModels }),
      setSideModel: (sideModel) => set({ sideModel }),
      setSwarmLeadName: (name) => {
        if (swarmLeadNameError(name)) return;
        set({ swarmLeadName: name.trim().normalize('NFKC') });
      },
      setSwarmBoardPlacement: (swarmBoardPlacement) => set({ swarmBoardPlacement }),
      setSwarmRoleModel: (role, ref) => set({ swarmRoleModels: { ...get().swarmRoleModels, [role]: ref } }),
      setSwarmRoleEffort: (role, level) => set({ swarmRoleEfforts: { ...get().swarmRoleEfforts, [role]: level } }),
      setFriendlyModelNames: (friendlyModelNames) => set({ friendlyModelNames }),
      setSpecialEffects: (specialEffects) => set({ specialEffects }),
      setChatDetail: (chatDetail) => set({ chatDetail }),
      setFollowUp: (followUp) => set({ followUp }),
      setVoice: (patch) => {
        const next = { ...VOICE_DEFAULTS, ...get().voice, ...patch };
        if (!isSpeechModelId(next.model)) next.model = DEFAULT_SPEECH_MODEL;
        next.vocabulary = (next.vocabulary ?? []).map((w) => w.trim()).filter(Boolean).slice(0, 300);
        set({ voice: next });
      },
      setComputer: (patch) => {
        const next = { ...COMPUTER_DEFAULTS, ...get().computer, ...patch };
        if (!['off', 'observe', 'ask', 'auto'].includes(next.mode)) next.mode = 'off';
        next.limitMinutes = wholeAtLeast(next.limitMinutes, 1, COMPUTER_DEFAULTS.limitMinutes);
        set({ computer: next });
      },
    }),
    {
      name: 'settings',
      storage: jsonFileStorage,
      version: 7,
      // Endpoint headers are kept in the keychain (lib/secrets), and left out here once they're there.
      partialize: (s) => ({ ...s, endpoints: s.endpoints.map(persistedEndpoint) }),
      migrate: (persisted, version) => {
        const state = persisted as SettingsState & { contextBudget?: number };
        // v0 had one budget for every model whose window wasn't known; keep it on those models.
        const old = state.contextBudget;
        if (version < 1 && old && old !== DEFAULT_BUDGET) {
          state.endpoints = state.endpoints.map((e) => {
            if (LARGE_CONTEXT_HOSTS.test(e.baseUrl)) return e;
            const unknown = e.models.filter((m) => !e.contexts?.[m] && !e.budgets?.[m]);
            if (!unknown.length) return e;
            return { ...e, budgets: { ...e.budgets, ...Object.fromEntries(unknown.map((m) => [m, old])) } };
          });
        }
        delete state.contextBudget;
        // v1 defaulted to compressing at 90% down to 60%; settings left at that move to the new defaults.
        if (version < 2 && state.compression?.trigger === 90 && state.compression.target === 60) {
          state.compression = COMPRESSION_DEFAULTS;
        }
        // v2 could contain removed Gemini subscription endpoints; drop them and clean up their tokens.
        if (version < 3 && Array.isArray(state.endpoints)) {
          const removed = state.endpoints.filter((e) => (e.type as string) === 'gemini-sub');
          if (removed.length) {
            for (const ep of removed) {
              const ids = ep.subscriptionAccounts?.map((a) => a.id) ?? [];
              void subscriptionAuth.removeAll(ep.id, ids);
              useSubscriptionUsage.getState().removeEndpointUsage(ep.id);
            }
            const removedIds = new Set(removed.map((e) => e.id));
            state.endpoints = state.endpoints.filter((e) => !removedIds.has(e.id));
            if (state.active && removedIds.has(state.active.endpointId)) {
              const next = state.endpoints.find((e) => e.models.length);
              state.active = next ? { endpointId: next.id, model: next.models[0] } : null;
            }
          }
        }
        // v3 had text selection off by default; it's on by default now.
        if (version < 4) state.textSelection = true;
        // v4 had the context meter off by default everywhere; on a desktop it's on by default now.
        if (version < 5 && isDesktop()) state.contextUsage = true;
        // v5 let up to 3 subagents run by default and turned them off as a tool; now 5 run by default
        // and a parallelism limit of 0 is the off switch.
        if (version < 6) {
          if (state.subagentParallelism === 3) state.subagentParallelism = SUBAGENT_DEFAULTS.parallelism;
          if (Array.isArray(state.disabledTools) && state.disabledTools.includes('spawn_agent')) {
            state.disabledTools = state.disabledTools.filter((t) => t !== 'spawn_agent');
            state.subagentParallelism = 0;
          }
        }
        // v6 had no voice or computer settings; defaults apply when they're missing.
        if (version < 7) {
          state.voice = { ...VOICE_DEFAULTS, ...(state.voice ?? {}) };
          state.computer = { ...COMPUTER_DEFAULTS, ...(state.computer ?? {}) };
        }
        return state;
      },
    }
  )
);

endpointHeaderSecrets.attach(useSettings);

/** The first model there is, for when the one picked is gone. */
function firstModel(endpoints: Endpoint[]): ModelRef | null {
  const e = endpoints.find((e) => e.models.length);
  return e ? { endpointId: e.id, model: e.models[0] } : null;
}

// The model picked is each page's own, so picking one in a browser doesn't change the window's.
mirror('settings', useSettings, {
  own: ['active'],
  ownActions: ['setActive'],
  settle: ({ active, endpoints }: SettingsState) => {
    const valid = active && endpoints.some((e) => e.id === active.endpointId && e.models.includes(active.model));
    return valid ? null : { active: firstModel(endpoints) };
  },
});

/** The model's effort levels and the one to use, or null when it has no effort control. */
export function resolveEffort(state: Pick<SettingsState, 'endpoints' | 'efforts'>, ref: ModelRef | null) {
  if (!ref) return null;
  const endpoint = state.endpoints.find((e) => e.id === ref.endpointId);
  if (endpoint?.modelOptions?.[ref.model]?.reasoningDisabled) return null;
  const levels = endpoint?.efforts?.[ref.model];
  if (!levels?.length) return null;
  const chosen = state.efforts[effortKey(ref)];
  return { levels, level: chosen && levels.includes(chosen) ? chosen : defaultEffort(levels) };
}

/**
 * The effort level for a side task that should think: the user's level for the model when it
 * thinks, otherwise the lowest level that does. Undefined for models without effort control.
 */
export function thinkingEffort(state: Pick<SettingsState, 'endpoints' | 'efforts'>, ref: ModelRef) {
  const resolved = resolveEffort(state, ref);
  if (!resolved) return undefined;
  const thinks = (level: string) => level !== 'off' && level !== 'none';
  return thinks(resolved.level) ? resolved.level : resolved.levels.find(thinks);
}

/**
 * Tokens of history to aim for: the budget the user set for the model; otherwise its reported
 * context window (compressionLimits still keeps room in the window for the reply, and counts the
 * system prompt and tool definitions as part of the request);
 * 96K on large-context hosted APIs that don't report one; otherwise 32K, which suits most local servers.
 */
export function resolveBudget(endpoint: Pick<Endpoint, 'baseUrl' | 'contexts' | 'budgets'>, model: string) {
  const set = endpoint.budgets?.[model];
  if (set) return set;
  const window = endpoint.contexts?.[model];
  if (window) return window;
  return LARGE_CONTEXT_HOSTS.test(endpoint.baseUrl) ? 96_000 : DEFAULT_BUDGET;
}

/**
 * The endpoint and model a side task (titles, suggestions, memory, skills) should use: its own choice while that
 * model still exists, otherwise null so the caller falls back to the chat's model.
 */
export function resolveTaskModel(endpoints: Endpoint[], ref: ModelRef | null) {
  if (!ref) return null;
  const endpoint = endpoints.find((e) => e.id === ref.endpointId);
  return endpoint?.models.includes(ref.model) ? { endpoint, model: ref.model } : null;
}

/** The model the side chat answers with: its own choice while that model is still here, else the one picked for the chat. */
export function sideModelRef(state: Pick<SettingsState, 'endpoints' | 'active' | 'sideModel'>): ModelRef | null {
  return resolveTaskModel(state.endpoints, state.sideModel) ? state.sideModel : state.active;
}

export function useEndpoint(id: string | undefined) {
  return useSettings((s) => s.endpoints.find((e) => e.id === id));
}
