export type SubscriptionType = 'codex' | 'claude' | 'antigravity';

export type SubscriptionRouting = 'auto' | 'manual';

export type SubscriptionAccount = {
  id: string;
  label: string;
  email?: string;
  plan?: string;
  addedAt: number;
};

/** `local` runs downloaded GGUF models on the phone itself. */
export type ProviderType = 'openai' | 'anthropic' | 'ollama' | 'gemini' | 'local' | SubscriptionType;

export function isSubscriptionType(type: ProviderType): type is SubscriptionType {
  return type === 'codex' || type === 'claude' || type === 'antigravity';
}

export type ImagePart = {
  type: 'image';
  /** File name inside the attachments directory (see lib/attachments). */
  file: string;
  mimeType: string;
  width?: number;
  height?: number;
  /** Where the image was copied in the agent workspace, when tools were on. */
  path?: string;
};

/** A non-image attachment. Text-like files carry `text`; binaries are stored and sent base64 where the provider takes them. */
export type FilePart = {
  type: 'file';
  /**
   * File name inside the attachments directory. Omitted for text files, whose content is inlined,
   * unless the inline copy was truncated.
   */
  file?: string;
  /** Original name as the user sees it. */
  name: string;
  /** Where the file was copied in the agent workspace, when tools were on. */
  path?: string;
  mimeType: string;
  /** Extracted text for text-like files; omitted for binary. */
  text?: string;
  size?: number;
  /** Stands for files still uploading: the upload's id (see lib/uploads). They take its place once they're in. */
  uploading?: string;
};

/** A web page a tool found or read, shown with the reply as a source. */
export type Source = {
  url: string;
  title?: string;
  /** A short excerpt, for the sources list. */
  snippet?: string;
  date?: string;
};

/** A tool call the model made inside an assistant reply, with its result once it ran. */
export type ToolPart = {
  /** Endpoint/model that owns private replay metadata in a mixed-model chat. */
  orchestratorSource?: string;
  /** The role that made the call in an orchestrated chat (see lib/orchestration). Shown only, in the Details tab. */
  role?: 'planner' | 'executor';
  type: 'tool';
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * `writing` while the model is still streaming the call: `input` is what it has written so far.
   * Such parts are replaced by the finished calls when the response ends, and dropped if it fails.
   */
  status: 'writing' | 'running' | 'done' | 'error';
  /** What the model sees as the result. */
  output?: string;
  /**
   * Set when the app put a long output aside to free context: the model is sent a short placeholder
   * and gets the output back with retrieve_output (see lib/context). `output` itself stays whole.
   */
  aside?: true;
  /** Images returned to the model (e.g. read_file on a photo), stored in the attachments dir. */
  images?: ImagePart[];
  /** Workspace files the call created or changed, shown as chips the user can open. */
  files?: string[];
  /** Web pages the call searched up or read. */
  sources?: Source[];
  durationMs?: number;
  /** How much of `durationMs` it spent waiting for the user to allow it. */
  waitedMs?: number;
  /**
   * Set when the call started a background job. Shown in the UI only: the model saw the
   * "started" output and collects the result with job_output.
   */
  background?: {
    job: string;
    status: 'running' | 'done' | 'error' | 'killed' | 'lost';
    output?: string;
  };
  /**
   * Set while the call waits for the user to allow it in Accept edits mode (see lib/permissions):
   * why it stopped, and the word an "always allow" answer grants for the chat (`once`: there's no such answer).
   */
  approval?: { reason: string; key: string; id?: string; what?: string; once?: true };
  /** Identifies the model response that made this call; calls from one response replay together. */
  step?: string;
  /** Gemini's thought signature for this call; must be sent back with it. */
  signature?: string;
  /**
   * Anthropic thinking blocks from the step that made this call, set on the step's first call.
   * With thinking on, the API rejects a tool_use turn replayed without them.
   */
  thinking?: unknown[];
  /**
   * On a step's first call: the message field its reasoning streamed in (`reasoning_content`,
   * `reasoning`, Ollama's `thinking`). The step's thought parts go back in that field.
   */
  reasoningField?: string;
  /**
   * On a spawn_agent call: the subagent's work as it goes (see lib/subagents). Shown only: the model
   * that made the call gets the subagent's report as the call's output.
   */
  agent?: AgentRun;
};

/** A subagent's run, kept on the spawn_agent call that started it. */
export type AgentRun = {
  endpointId: string;
  model: string;
  /** 1 for a subagent the chat's model started, 2 for one that subagent started, and so on. */
  depth: number;
  description: string;
  /** queued: waiting for a free slot (see the parallelism setting). */
  status: 'queued' | 'running' | 'done' | 'error' | 'stopped';
  /** Its thoughts, text and tool calls; tool outputs are clipped for keeping. */
  content: ContentPart[];
  /** Its responses' numbers, counted in Usage under its model. */
  steps?: { tokens: number; ms: number; input?: number; cached?: number; at?: number; wait?: number; took?: number }[];
  startedAt: number;
  finishedAt?: number;
  error?: string;
  /** Set while "Answer now" asked it to wrap up. */
  answerNow?: boolean;
  /**
   * Started by its parent to work in the background: its spawn_agent call returned at once
   * (with `handle`, the id the model messages it by), and its report reached its parent as a message.
   */
  background?: true;
  handle?: string;
  /** What it reported (or why it has no report), once it's finished. */
  report?: string;
  /** Messages from its parent or children while it worked; `at` is how many content parts came before each. */
  messages?: { at: number; text: string; sentAt: number; fromChild?: string }[];
};

/**
 * Streamed thinking/reasoning from one stretch of a model response. OpenAI-compatible and Ollama
 * endpoints get a step's reasoning back with its tool calls (WireMessage.reasoning).
 */
export type ThoughtPart = {
  type: 'thought';
  text: string;
  /** How long this stretch of thinking took, in ms; set once the model moves on. */
  ms?: number;
};

export type TextPart = {
  type: 'text';
  text: string;
  /** When a reply's text part started streaming, in ms since the epoch. */
  at?: number;
  /**
   * On a user's message: what its @mentions and /commands refer to, worked out when it was sent
   * (see lib/mentions). It goes to the model after the text; the chat shows the text alone.
   */
  context?: string;
  /** On a user's message: its @mentions and /commands as written, which the chat shows in color. */
  mentions?: string[];
  /**
   * On a user's message: files and folders of other chats' workspaces it mentioned, which the
   * chat's tools may read from then on (and never change).
   */
  grants?: ReadGrant[];
  /** On a user's message: ids of chats it mentioned that a project's own memory would hide, which read_chat may open from then on. */
  chats?: string[];
};

/** A file or folder in a workspace (by its key, see Workspace) that a chat may read. */
export type ReadGrant = { workspace: string; path: string; folder: boolean };

export type ContentPart = TextPart | ImagePart | FilePart | ToolPart | ThoughtPart;

export type AttachmentPart = ImagePart | FilePart;

export type Role = 'user' | 'assistant';

export type WireImage = { base64: string; mimeType: string };

export type ToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /**
   * Gemini's thought signature for this call, which its API asks for back with it. It comes from the
   * model that made the call, so buildWire only carries it for a step the asking model wrote.
   */
  signature?: string;
};

/** A tool call as far as the model has streamed it. `index` tells the calls of one response apart. */
export type ToolCallDraft = {
  index: number;
  id: string;
  name: string;
  /** The JSON arguments so far, likely cut off partway. */
  args: string;
};

export type WireToolResult = {
  callId: string;
  name: string;
  output: string;
  isError?: boolean;
  images?: WireImage[];
};

/**
 * Message shape handed to provider adapters, with attachments already resolved to base64/text.
 * An assistant turn may end in `toolCalls`; the `tool` turn after it carries their `results`.
 */
export type WireMessage = {
  role: Role | 'tool';
  text: string;
  images: WireImage[];
  /** Binary non-image attachments; text-like files are merged into `text` before this point. */
  files?: { name: string; mimeType: string; base64: string }[];
  toolCalls?: ToolCall[];
  /**
   * Anthropic thinking blocks that preceded `toolCalls`, whole and in their original order — Claude
   * takes the set back complete or not at all. Only a step the asking model wrote carries them:
   * another model's reasoning is not Claude's to read, and it checks the signature on it.
   */
  thinking?: unknown[];
  /**
   * The reasoning that preceded `toolCalls`, and the field it streamed in. Reasoning models served
   * over chat completions (DeepSeek, Qwen, GLM, Kimi...) expect it back while they work through a
   * task's tool calls; without it every step starts its thinking from scratch. Only ever the asking
   * model's own: a server that never served the field answers it with a 400.
   */
  reasoning?: { field: string; text: string };
  results?: WireToolResult[];
};

/** A tool offered to the model; `parameters` is a JSON Schema object. */
export type ToolSpec = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** What Gemini is sent instead, for parameters its schema subset can't express. */
  geminiParameters?: Record<string, unknown>;
};

export type ModelMediaInput = 'image' | 'video';

export type ModelOptions = {
  maxOutputTokens?: number;
  /** Text is always available. An absent list uses the provider's existing media behavior. */
  mediaInputs?: ModelMediaInput[];
  reasoningDisabled?: boolean;
  /** Optional wire values keyed by the levels in Endpoint.efforts. */
  effortValues?: Record<string, string>;
};

/** Token counts the server reported for a response, as far as it reports them. */
export type StreamUsage = {
  /** Tokens the model generated, thinking included. */
  output?: number;
  /** Prompt tokens, cached ones included. */
  input?: number;
  /** Prompt tokens read from the server's cache. */
  cached?: number;
  /** How long the server took to generate `output`, in ms. */
  decodeMs?: number;
};

export type StreamResult = {
  toolCalls: ToolCall[];
  /** Anthropic thinking blocks (with signatures) from this response, to replay with its tool calls. */
  thinking?: unknown[];
  /** The message field reasoning streamed in, when it came as plain text in a field. */
  reasoningField?: string;
  usage?: StreamUsage;
  /**
   * Set when a limit cut the response off before the model finished: `context` when the context
   * window filled up, `output` at the cap on output tokens, `length` when the server didn't say which.
   */
  truncated?: Truncation;
};

export type Truncation = 'context' | 'output' | 'length';

export interface Endpoint {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  /** Other addresses for the same server, such as a LAN IP and a public one; requests use whichever answers first. */
  altBaseUrls?: string[];
  models: string[];
  /** Reasoning effort levels each model accepts, lowest first. Models missing here have no effort control. */
  efforts?: Record<string, string[]>;
  /** Context window in tokens per model, where the API reports it. */
  contexts?: Record<string, number>;
  /** History budget in tokens per model, set by the user; overrides the one derived from `contexts`. */
  budgets?: Record<string, number>;
  modelOptions?: Record<string, ModelOptions>;
  /** How OpenAI-compatible servers take the effort level; detected when fetching models. */
  effortParam?: EffortParam;
  /** Extra HTTP headers sent with every request, e.g. OpenRouter's HTTP-Referer. */
  headers?: Record<string, string>;
  /** Signed-in account label (e.g. email) for subscription endpoints. */
  subscriptionAccount?: string;
  /** Detected subscription plan/tier label (e.g. Plus, Pro, Max). */
  subscriptionPlan?: string;
  /** Signed-in accounts for a subscription endpoint (supports multiple accounts per provider). */
  subscriptionAccounts?: SubscriptionAccount[];
  /** How requests pick among multiple signed-in accounts: auto load-balance or manual. */
  accountMode?: SubscriptionRouting;
  /** Account id selected when `accountMode === 'manual'`. */
  activeAccountId?: string;
  /** Endpoints that became this one when devices that each had it were paired (see lib/devices/sources). */
  mergedFrom?: string[];
}

export interface StreamOptions {
  endpoint: Endpoint;
  apiKey?: string;
  model: string;
  messages: WireMessage[];
  system?: string;
  /** One of the model's levels from `Endpoint.efforts`; omitted to use the provider default. */
  effort?: string;
  /** Tools the model may call; when it does, the calls come back in the StreamResult. */
  tools?: ToolSpec[];
  /**
   * The same for every request that continues one chat, so a server that routes by it (Codex) sends
   * them where the chat's prompt is already cached. Left out for one-off requests.
   */
  cacheKey?: string;
  /** The next request may be minutes away (a planner waiting on its executor): cache for longer, where that can be asked for. */
  longCache?: boolean;
  signal: AbortSignal;
  onToken: (text: string) => void;
  /** Streams the model's reasoning/thinking output, when the provider exposes it. */
  onReasoning?: (text: string) => void;
  /** Reports each tool call as it streams in, before the response ends; called again as it grows. */
  onToolDraft?: (draft: ToolCallDraft) => void;
}

/**
 * `reasoning_effort` is OpenAI's field, `reasoning` is OpenRouter's `reasoning.effort`, and
 * `chat_template_kwargs` passes it to the chat template, which is all llama.cpp (and llama-swap) reads.
 */
export type EffortParam = 'reasoning_effort' | 'reasoning' | 'chat_template_kwargs';

export type ModelInfo = {
  id: string;
  efforts?: string[];
  /** True when `efforts` was guessed from the model name rather than reported by the server. */
  effortsGuessed?: boolean;
  /** Wire values for levels whose name differs from what the server takes (see ModelOptions.effortValues). */
  effortValues?: Record<string, string>;
  contextLength?: number;
  /** Image and video input, where the server lists the model's input modalities; [] for text only. */
  mediaInputs?: ModelMediaInput[];
  /** Output cap the server's config sets for the model. */
  maxOutputTokens?: number;
};

export type ModelList = { models: ModelInfo[]; effortParam?: EffortParam };

export interface ProviderAdapter {
  listModels(endpoint: Endpoint, apiKey?: string): Promise<ModelList>;
  stream(opts: StreamOptions): Promise<StreamResult>;
}
