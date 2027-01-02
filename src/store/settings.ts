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
import type { PermissionMode } from './chats';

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

/** When starter prompts are written afresh: once a day, each time the app starts, or for every new chat. */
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
 * (hard blocks such as security prompts stay in every mode, and a password field only takes text
 * the user wrote in that chat).
 */
export type ComputerMode = 'off' | 'observe' | 'ask' | 'auto';

/** Speech-to-speech model shared by voice chat and live computer use on this device. */
export type ComputerLive = { endpointId: string; model: string; speak: boolean; provider: 'openai' | 'gemini' | 'minicpm' | 'vllm' };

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

/**
 * A named pair that runs one chat with two models: the planner reads the task, decides, reads back
 * what the executor reports and gives the final answer; the executor runs the tools and reports what
 * it did. Pairs live in Settings so one can be picked in the model selector from any chat, and so
 * they travel to paired devices with the rest of the provider setup.
 */
export type OrchestratorPair = {
  id: string;
  /** What the model selector calls it. */
  name: string;
  /** Plans, checks what comes back and answers the user. `effort` is the pair's own, so a chat's
   * slider never moves this one. */
  planner: ModelRef & { effort?: string };
  /** Runs the tools and reports back to the planner. */
  executor: ModelRef & { effort?: string };
};

/** Which half of a pair is meant: the one that plans, or the one that does the work. */
export type OrchestratorSide = 'planner' | 'executor';

/** How long a pair's name gets, as the model selector shows it on one line. */
export const ORCHESTRATOR_NAME_MAX = 40;

const orchestratorName = (name: unknown) => (typeof name === 'string' ? name.trim().normalize('NFKC') : '').slice(0, ORCHESTRATOR_NAME_MAX);

/** The list with one item moved to another's place, or the same list when either isn't in it. */
function moved<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || to < 0 || from === to) return list;
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

const sameModelRef = (a: ModelRef, b: ModelRef) => a.endpointId === b.endpointId && a.model === b.model;

/**
 * The picked model follows the planner of the pair in use when that pair is edited, here or on
 * another device, to another model (another model on the same provider counts). Nothing else moves
 * it: a pair that lost its models stays unusable and says so, rather than quietly becoming some
 * other pair's.
 */
function plannerMove(state: Pick<SettingsState, 'active' | 'activeOrchestratorId'>, was: OrchestratorPair, next: OrchestratorPair) {
  if (state.activeOrchestratorId !== was.id || sameModelRef(was.planner, next.planner)) return {};
  return { active: { endpointId: next.planner.endpointId, model: next.planner.model } };
}

/** One side of a pair, as something outside the app wrote it. */
function orchestratorRef(value: unknown): (ModelRef & { effort?: string }) | null {
  if (!value || typeof value !== 'object') return null;
  const { endpointId, model, effort } = value as Record<string, unknown>;
  if (typeof endpointId !== 'string' || !endpointId || typeof model !== 'string' || !model) return null;
  return typeof effort === 'string' && effort ? { endpointId, model, effort } : { endpointId, model };
}

/**
 * A pair written by something other than the editor — a saved file, another device — or null when it
 * isn't one. Nothing from outside is trusted: unknown keys are dropped and the name and effort
 * tidied, so a bad item can't put the app in a state the screens can't show.
 */
export function sanitizeOrchestrator(value: unknown): OrchestratorPair | null {
  if (!value || typeof value !== 'object') return null;
  const { id, name, planner, executor } = value as Record<string, unknown>;
  // The sync key is `o:<id>`, so an id of its own never carries the separator.
  if (typeof id !== 'string' || !id || id.includes(':')) return null;
  const plans = orchestratorRef(planner);
  const works = orchestratorRef(executor);
  if (!plans || !works) return null;
  return { id, name: orchestratorName(name), planner: plans, executor: works };
}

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
  /** The permission mode new chats start in; the Opening screen's mode button cycles it (see lib/permissions). */
  newChatMode: PermissionMode;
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
  /** Send every memory to every chat, rather than looking up those that aren't meant for all of them. */
  memoryAll: boolean;
  /** Whether models create and improve skills from their work: skill_manage, and a review after long tasks. */
  skillsAuto: boolean;
  /** Whether the chat lists show archived chats. */
  showArchived: boolean;
  /** Whether a short request after the first reply names the chat. */
  titleGeneration: boolean;
  /** Whether new chats show automatically generated starter prompts. */
  suggestions: boolean;
  /** Whether the composer offers a next message after each completed reply. */
  followUpSuggestions: boolean;
  /** Whether chat text can be selected by holding it (to copy it or ask about it). */
  textSelection: boolean;
  /** Whether replies that finish, or stop to ask something, while the app is out of sight are announced (lib/notifications). */
  notifications: boolean;
  /** The model that names chats, or null for the chat's own model. */
  titleModel: ModelRef | null;
  /** The model that writes starter prompts for new chats, or null for the selected model. */
  suggestionModel: ModelRef | null;
  /** The model that writes the next message offered after a reply, or null for the chat's own model. */
  followUpSuggestionModel: ModelRef | null;
  /** The model that saves memories after each reply, or null for the chat's own model. */
  memoryModel: ModelRef | null;
  /** The embedding model that finds memories by meaning, or null to find them by words alone (see lib/memoryIndex). */
  embeddingModel: ModelRef | null;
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
  /** Models and pairs listed first in the model selector, in order, by their keys in lib/favoriteModels. */
  favoriteModels: string[];
  /** Named planner/executor pairs a chat can run on (see resolveOrchestrator). */
  orchestrators: OrchestratorPair[];
  /**
   * The pair the picked model comes from, or undefined when the model was picked on its own. Kept
   * even when the pair's models are gone: it then shows as needing a model rather than quietly
   * becoming some other pair's.
   */
  activeOrchestratorId?: string;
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
  /** Puts a provider where another one is in the lists, pushing that one along. Each device has its own order. */
  moveEndpoint: (id: string, target: string) => void;
  /** Puts a model where another of its provider's is in the lists. The order syncs with the provider. */
  moveModel: (endpointId: string, model: string, target: string) => void;
  setFavoriteModel: (key: string, on: boolean) => void;
  /** Puts a favorite where another one is. */
  moveFavoriteModel: (key: string, target: string) => void;
  setActive: (ref: ModelRef) => void;
  setTheme: (theme: ThemePreference) => void;
  setEffort: (ref: ModelRef, level: string) => void;
  setTools: (on: boolean) => void;
  setToolsEnabled: (names: string[], on: boolean) => void;
  setMaxSteps: (steps: number | null) => void;
  setGoalMaxTurns: (turns: number) => void;
  setNewChatMode: (mode: PermissionMode) => void;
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
  setMemoryAll: (on: boolean) => void;
  setSkillsAuto: (on: boolean) => void;
  setShowArchived: (on: boolean) => void;
  setTitleGeneration: (on: boolean) => void;
  setSuggestions: (on: boolean) => void;
  setFollowUpSuggestions: (on: boolean) => void;
  setTextSelection: (on: boolean) => void;
  setNotifications: (on: boolean) => void;
  setTitleModel: (ref: ModelRef | null) => void;
  setSuggestionModel: (ref: ModelRef | null) => void;
  setFollowUpSuggestionModel: (ref: ModelRef | null) => void;
  setMemoryModel: (ref: ModelRef | null) => void;
  setEmbeddingModel: (ref: ModelRef | null) => void;
  setSkillModel: (ref: ModelRef | null) => void;
  setSuggestionRefresh: (when: SuggestionRefresh) => void;
  setSubagentMaxDepth: (depth: number) => void;
  setSubagentParallelism: (n: number) => void;
  setSubagentModel: (ref: ModelRef | null) => void;
  setSubagentModels: (refs: ModelRef[]) => void;
  setSideModel: (ref: ModelRef | null) => void;
  /** Adds a pair and returns its id. A given `id` is kept while it's free, for a pair from another device. */
  addOrchestrator: (pair: Omit<OrchestratorPair, 'id'> & { id?: string }) => string;
  /** Puts a pair from outside the app in place by its id, added or replaced; ignored when it isn't one. */
  putOrchestrator: (pair: unknown) => void;
  updateOrchestrator: (id: string, patch: Partial<Omit<OrchestratorPair, 'id'>>) => void;
  removeOrchestrator: (id: string) => void;
  /** Puts a pair where another one is in the lists. */
  moveOrchestrator: (id: string, target: string) => void;
  /** Runs the app on the pair: the picked model becomes its planner. Undefined goes back to a plain model. */
  setActiveOrchestrator: (id: string | undefined) => void;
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
      newChatMode: 'accept',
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
      memoryAll: false,
      skillsAuto: true,
      showArchived: false,
      titleGeneration: true,
      suggestions: true,
      followUpSuggestions: true,
      textSelection: true,
      notifications: true,
      titleModel: null,
      suggestionModel: null,
      followUpSuggestionModel: null,
      memoryModel: null,
      embeddingModel: null,
      skillModel: null,
      suggestionRefresh: 'launch',
      subagentMaxDepth: SUBAGENT_DEFAULTS.depth,
      subagentParallelism: SUBAGENT_DEFAULTS.parallelism,
      subagentModel: null,
      subagentModels: [],
      sideModel: null,
      favoriteModels: [],
      orchestrators: [],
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
        const followUpSuggestionModel = get().followUpSuggestionModel?.endpointId === id ? null : get().followUpSuggestionModel;
        const memoryModel = get().memoryModel?.endpointId === id ? null : get().memoryModel;
        const embeddingModel = get().embeddingModel?.endpointId === id ? null : get().embeddingModel;
        const skillModel = get().skillModel?.endpointId === id ? null : get().skillModel;
        const subagentModel = get().subagentModel?.endpointId === id ? null : get().subagentModel;
        const subagentModels = get().subagentModels.filter((r) => r.endpointId !== id);
        const sideModel = get().sideModel?.endpointId === id ? null : get().sideModel;
        const favoriteModels = get().favoriteModels.filter((k) => !k.startsWith(`${id}/`));
        // Swarm roles that used it follow the chat's model again.
        const swarmRoleModels = Object.fromEntries(
          SWARM_ROLES.map((role) => [role, get().swarmRoleModels[role]?.endpointId === id ? null : get().swarmRoleModels[role]]),
        ) as Record<SwarmRole, ModelRef | null>;
        // Orchestrator pairs keep the models they lost: a pair is something the user named and set up,
        // so it stays on the list showing which side needs a new model, rather than disappearing or
        // being moved to another model behind their back.
        const computer = get().computer;
        set({ computer: computer.live?.endpointId === id ? { ...computer, live: null } : computer, endpoints, active, efforts, titleModel, suggestionModel, followUpSuggestionModel, memoryModel, embeddingModel, skillModel, subagentModel, subagentModels, sideModel, favoriteModels, swarmRoleModels });
      },
      moveEndpoint: (id, target) => {
        const { endpoints } = get();
        const next = moved(endpoints, endpoints.findIndex((e) => e.id === id), endpoints.findIndex((e) => e.id === target));
        if (next !== endpoints) set({ endpoints: next });
      },
      moveModel: (endpointId, model, target) => {
        const endpoint = get().endpoints.find((e) => e.id === endpointId);
        if (!endpoint) return;
        const models = moved(endpoint.models, endpoint.models.indexOf(model), endpoint.models.indexOf(target));
        if (models !== endpoint.models) set({ endpoints: get().endpoints.map((e) => (e === endpoint ? { ...e, models } : e)) });
      },
      setFavoriteModel: (key, on) => {
        const { favoriteModels } = get();
        if (favoriteModels.includes(key) !== on) set({ favoriteModels: on ? [...favoriteModels, key] : favoriteModels.filter((k) => k !== key) });
      },
      moveFavoriteModel: (key, target) => {
        const { favoriteModels } = get();
        const next = moved(favoriteModels, favoriteModels.indexOf(key), favoriteModels.indexOf(target));
        if (next !== favoriteModels) set({ favoriteModels: next });
      },
      // Picking a model of the user's own leaves the pair mode: the id goes with it, not silently kept.
      setActive: (active) => set({ active, activeOrchestratorId: undefined }),
      setTheme: (theme) => set({ theme }),
      setEffort: (ref, level) => set({ efforts: { ...get().efforts, [effortKey(ref)]: level } }),
      setTools: (tools) => set({ tools }),
      setToolsEnabled: (names, on) => {
        const rest = get().disabledTools.filter((n) => !names.includes(n));
        set({ disabledTools: on ? rest : [...rest, ...names] });
      },
      setMaxSteps: (maxSteps) => set({ maxSteps }),
      setGoalMaxTurns: (goalMaxTurns) => set({ goalMaxTurns }),
      setNewChatMode: (newChatMode) => set({ newChatMode }),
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
      setMemoryAll: (memoryAll) => set({ memoryAll }),
      setSkillsAuto: (skillsAuto) => set({ skillsAuto }),
      setShowArchived: (showArchived) => set({ showArchived }),
      setTitleGeneration: (titleGeneration) => set({ titleGeneration }),
      setSuggestions: (suggestions) => set({ suggestions }),
      setFollowUpSuggestions: (followUpSuggestions) => set({ followUpSuggestions }),
      setTextSelection: (textSelection) => set({ textSelection }),
      setNotifications: (notifications) => set({ notifications }),
      setTitleModel: (titleModel) => set({ titleModel }),
      setSuggestionModel: (suggestionModel) => set({ suggestionModel }),
      setFollowUpSuggestionModel: (followUpSuggestionModel) => set({ followUpSuggestionModel }),
      setMemoryModel: (memoryModel) => set({ memoryModel }),
      setEmbeddingModel: (embeddingModel) => set({ embeddingModel }),
      setSkillModel: (skillModel) => set({ skillModel }),
      setSuggestionRefresh: (suggestionRefresh) => set({ suggestionRefresh }),
      setSubagentMaxDepth: (depth) =>
        set({ subagentMaxDepth: wholeAtLeast(depth, SUBAGENT_MIN.depth, SUBAGENT_DEFAULTS.depth) }),
      setSubagentParallelism: (n) =>
        set({ subagentParallelism: wholeAtLeast(n, SUBAGENT_MIN.parallelism, SUBAGENT_DEFAULTS.parallelism) }),
      setSubagentModel: (subagentModel) => set({ subagentModel }),
      setSubagentModels: (subagentModels) => set({ subagentModels }),
      setSideModel: (sideModel) => set({ sideModel }),
      addOrchestrator: (input) => {
        const taken = get().orchestrators.map((p) => p.id);
        const id = input.id && !taken.includes(input.id) ? input.id : newOrchestratorId(taken);
        // Scrubbed like anything from outside, so an empty level isn't saved as a level.
        const pair = sanitizeOrchestrator({ ...input, id });
        // The model picked doesn't move: a pair the user made isn't the one they're using until they pick it.
        if (pair) set({ orchestrators: [...get().orchestrators, pair] });
        return id;
      },
      putOrchestrator: (raw) => {
        const pair = sanitizeOrchestrator(raw);
        if (!pair) return;
        const here = get().orchestrators;
        const was = here.find((p) => p.id === pair.id);
        set({
          orchestrators: was ? here.map((p) => (p.id === pair.id ? pair : p)) : [...here, pair],
          // A pair changed on another device moves the model in use the same way an edit here does.
          ...(was ? plannerMove(get(), was, pair) : {}),
        });
      },
      updateOrchestrator: (id, patch) => {
        const pair = get().orchestrators.find((p) => p.id === id);
        if (!pair) return;
        // Each side is taken as it could be, and a side that isn't one is left as it was.
        const next: OrchestratorPair = {
          id: pair.id,
          name: patch.name === undefined ? pair.name : orchestratorName(patch.name),
          planner: patch.planner === undefined ? pair.planner : (orchestratorRef(patch.planner) ?? pair.planner),
          executor: patch.executor === undefined ? pair.executor : (orchestratorRef(patch.executor) ?? pair.executor),
        };
        set({
          orchestrators: get().orchestrators.map((p) => (p.id === id ? next : p)),
          ...plannerMove(get(), pair, next),
        });
      },
      removeOrchestrator: (id) => {
        const wasActive = get().activeOrchestratorId === id;
        // The picked model stays exactly where it is: chats keep running the model they were on
        // rather than being moved to another pair they didn't choose.
        set({
          orchestrators: get().orchestrators.filter((p) => p.id !== id),
          favoriteModels: get().favoriteModels.filter((k) => k !== `orchestrator/${id}`),
          ...(wasActive ? { activeOrchestratorId: undefined } : {}),
        });
      },
      moveOrchestrator: (id, target) => {
        const { orchestrators } = get();
        const next = moved(orchestrators, orchestrators.findIndex((p) => p.id === id), orchestrators.findIndex((p) => p.id === target));
        if (next !== orchestrators) set({ orchestrators: next });
      },
      setActiveOrchestrator: (id) => {
        if (id === undefined) return set({ activeOrchestratorId: undefined });
        const pair = get().orchestrators.find((p) => p.id === id);
        // An id with no pair behind it is kept as it is, so the screen can say which model is missing
        // instead of switching to a pair the user didn't choose.
        if (!pair) return set({ activeOrchestratorId: id });
        set({ activeOrchestratorId: id, active: { endpointId: pair.planner.endpointId, model: pair.planner.model } });
      },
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
      version: 8,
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
        // v7 had one switch and model for starters and follow-ups; follow-ups keep what was chosen.
        if (version < 8) {
          state.followUpSuggestions = state.suggestions ?? true;
          state.followUpSuggestionModel = state.suggestionModel ?? null;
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
  own: ['active', 'activeOrchestratorId'],
  ownActions: ['setActive', 'setActiveOrchestrator'],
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

// ---- Orchestrator pairs ------------------------------------------------------------------------

/** One side of a pair as a chat needs it to make a request. */
export type OrchestratorModel = {
  endpoint: Endpoint;
  model: string;
  /** The level to ask for: the pair's own while the model still takes it, otherwise its default. */
  effort?: string;
};

/** A pair whose models are both still here. */
export type ResolvedOrchestrator = { pair: OrchestratorPair; planner: OrchestratorModel; executor: OrchestratorModel };

/** A pair by id, whether or not its models are still here. */
export function findOrchestrator(orchestrators: OrchestratorPair[], id: string | null | undefined) {
  return id ? orchestrators.find((p) => p.id === id) : undefined;
}

/** The endpoint a pair's side uses, or undefined when that endpoint or model is gone. */
function orchestratorEndpoint(endpoints: Endpoint[], ref: ModelRef) {
  const endpoint = endpoints.find((e) => e.id === ref.endpointId);
  return endpoint?.models.includes(ref.model) ? endpoint : undefined;
}

/** The sides of a pair that have no model here any more, so a screen can ask for a new one. */
export function missingOrchestratorSides(endpoints: Endpoint[], pair: OrchestratorPair | undefined): OrchestratorSide[] {
  if (!pair) return [];
  return (['planner', 'executor'] as OrchestratorSide[]).filter((side) => !orchestratorEndpoint(endpoints, pair[side]));
}

/**
 * The pair to run a chat on: its own models and effort levels, or null when the pair is gone or lost
 * a model. Nothing is substituted for a missing model — the caller says which one needs choosing.
 */
export function resolveOrchestrator(
  state: Pick<SettingsState, 'endpoints' | 'orchestrators'>,
  id: string | null | undefined
): ResolvedOrchestrator | null {
  const pair = findOrchestrator(state.orchestrators, id);
  if (!pair) return null;
  const planner = orchestratorEndpoint(state.endpoints, pair.planner);
  const executor = orchestratorEndpoint(state.endpoints, pair.executor);
  if (!planner || !executor) return null;
  return {
    pair,
    planner: { endpoint: planner, model: pair.planner.model, effort: resolveOrchestratorEffort(state.endpoints, pair.planner)?.level },
    executor: { endpoint: executor, model: pair.executor.model, effort: resolveOrchestratorEffort(state.endpoints, pair.executor)?.level },
  };
}

/** The pair the app is running on, when one is picked and both of its models are here. */
export function activeOrchestrator(state: Pick<SettingsState, 'endpoints' | 'orchestrators' | 'activeOrchestratorId'>) {
  return resolveOrchestrator(state, state.activeOrchestratorId);
}

/**
 * What a chat's pair is doing, so a screen can name the model that needs choosing instead of
 * quietly running something else: no pair, one ready to run, one that lost a model, or one deleted.
 */
export type OrchestratorStatus =
  | { kind: 'none' }
  | { kind: 'ready'; pair: OrchestratorPair; planner: OrchestratorModel; executor: OrchestratorModel }
  | { kind: 'incomplete'; pair: OrchestratorPair; missing: OrchestratorSide[] }
  | { kind: 'gone'; id: string };

export function orchestratorStatus(
  state: Pick<SettingsState, 'endpoints' | 'orchestrators'>,
  id: string | null | undefined
): OrchestratorStatus {
  if (!id) return { kind: 'none' };
  const pair = findOrchestrator(state.orchestrators, id);
  if (!pair) return { kind: 'gone', id };
  const missing = missingOrchestratorSides(state.endpoints, pair);
  if (missing.length) return { kind: 'incomplete', pair, missing };
  const ready = resolveOrchestrator(state, id)!;
  return { kind: 'ready', pair, planner: ready.planner, executor: ready.executor };
}

/**
 * The effort levels a pair's side accepts and the level to use: its own while the model still takes
 * it, otherwise that model's default. Null for models with no effort control.
 */
export function resolveOrchestratorEffort(endpoints: Endpoint[], ref: ModelRef & { effort?: string }) {
  const endpoint = endpoints.find((e) => e.id === ref.endpointId);
  if (!endpoint || endpoint.modelOptions?.[ref.model]?.reasoningDisabled) return null;
  const levels = endpoint.efforts?.[ref.model];
  if (!levels?.length) return null;
  return { levels, level: ref.effort && levels.includes(ref.effort) ? ref.effort : defaultEffort(levels) };
}

/** Whether a pair's two models are with the same provider. When they aren't, both see the chat. */
export function orchestratorSharesProvider(pair: OrchestratorPair) {
  return pair.planner.endpointId === pair.executor.endpointId;
}

/** An id for a new pair, avoiding the ones in use. */
function newOrchestratorId(taken: string[]) {
  let id: string;
  do id = `o${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  while (taken.includes(id));
  return id;
}

export function useEndpoint(id: string | undefined) {
  return useSettings((s) => s.endpoints.find((e) => e.id === id));
}
