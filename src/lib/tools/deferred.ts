import type { ToolSpec } from '../providers';

/**
 * Tools loaded on demand. Connected MCP servers can bring dozens of tools each, and offering every
 * definition on every request filled tens of thousands of tokens before the chat began. Instead the
 * model gets three tools, as in Hermes Agent: tool_search, whose description names every deferred
 * tool with a line on what it does; tool_describe, for the full descriptions and parameters of the
 * ones it picks; and tool_call, to run one. The offered list only changes when the deferred tools
 * do, so the prompt cache holds from step to step.
 */

export const TOOL_SEARCH = 'tool_search';
export const TOOL_DESCRIBE = 'tool_describe';
export const TOOL_CALL = 'tool_call';
export const DEFERRAL_TOOLS = [TOOL_SEARCH, TOOL_DESCRIBE, TOOL_CALL];

/** A tool offered on demand, with the app it belongs to. */
export type DeferredTool = ToolSpec & { group: string };

// Catalog lines keep this much of a description's first sentence; search results this much of it.
const CATALOG_SUMMARY = 100;
const SEARCH_DESCRIPTION = 600;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

const clipText = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The first sentence of a description, cut to `max` characters. */
export function summaryOf(description: string, max = CATALOG_SUMMARY) {
  const flat = description.replace(/\s+/g, ' ').trim();
  return clipText(flat.split(/(?<=[.!?])\s/)[0], max);
}

/** Every deferred tool by app: its name and what it does, one line each. */
export function catalogText(tools: DeferredTool[]) {
  const groups = new Map<string, DeferredTool[]>();
  for (const t of tools) groups.set(t.group, [...(groups.get(t.group) ?? []), t]);
  return [...groups]
    .map(([group, list]) =>
      [`${group} (${list.length}):`, ...list.map((t) => `- ${t.name}${summaryOf(t.description) ? `: ${summaryOf(t.description)}` : ''}`)].join('\n')
    )
    .join('\n');
}

/** The three tools that stand in for `tools`. */
export function deferralSpecs(tools: DeferredTool[]): ToolSpec[] {
  const argumentsDescription = "The tool's arguments, following the parameters tool_describe gave for it.";
  const callParameters = (args: Record<string, unknown>) => ({
    type: 'object',
    properties: {
      name: { type: 'string', description: `A tool name from the ${TOOL_SEARCH} catalog.` },
      arguments: args,
    },
    required: ['name'],
  });
  return [
    {
      name: TOOL_SEARCH,
      description:
        `Search the tools of the user's connected apps that are loaded on demand. They are not in your tool list; the catalog below names every one. ` +
        'Pass one query per capability you need (app, action and object, e.g. "notion create page"); matching tools come back with their full descriptions. ' +
        `Then get the parameters of the ones you will use with ${TOOL_DESCRIBE} and run them with ${TOOL_CALL}. ` +
        `When the catalog already names the tool you need, skip the search and go straight to ${TOOL_DESCRIBE}.\n\n` +
        `Tools loaded on demand:\n${catalogText(tools)}`,
      parameters: {
        type: 'object',
        properties: {
          queries: { type: 'array', items: { type: 'string' }, description: 'One query per capability, as keywords.' },
          limit: { type: 'integer', description: `Most matches per query, 1-${MAX_LIMIT}. Default ${DEFAULT_LIMIT}.` },
        },
        required: ['queries'],
      },
    },
    {
      name: TOOL_DESCRIBE,
      description:
        `Get the full descriptions and parameter schemas of tools from the ${TOOL_SEARCH} catalog. Do this before running one with ${TOOL_CALL}, ` +
        'unless its parameters are already in this chat. Ask for every tool you need in one call.',
      parameters: {
        type: 'object',
        properties: { names: { type: 'array', items: { type: 'string' }, description: 'Exact tool names.' } },
        required: ['names'],
      },
    },
    {
      name: TOOL_CALL,
      description:
        `Run one tool from the ${TOOL_SEARCH} catalog with the arguments its ${TOOL_DESCRIBE} schema asks for. ` +
        `To run several tools, make several ${TOOL_CALL} calls.`,
      parameters: callParameters({ type: 'object', description: argumentsDescription }),
      // Gemini has no schema for an object of any shape; it sends the arguments as JSON text instead.
      geminiParameters: callParameters({ type: 'string', description: `${argumentsDescription} A JSON object, as text.` }),
    },
  ];
}

const textOf = (t: DeferredTool) => `${t.name.replace(/[_-]+/g, ' ')} ${t.group} ${t.description}`.toLowerCase();

/** The tools matching each query, best first: every word of a query must match, or else as many as can. */
export function searchTools(tools: DeferredTool[], queries: string[], limit = DEFAULT_LIMIT) {
  const max = Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit) || DEFAULT_LIMIT));
  const sections = queries.map((query) => {
    const terms = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (!terms.length) return `"${query}": no words to search for.`;
    const hits = tools
      .map((t) => {
        const head = `${t.name.replace(/[_-]+/g, ' ')} ${t.group}`.toLowerCase();
        const all = textOf(t);
        // Words in the tool's name or app count for more than words in its description.
        const matched = terms.filter((w) => all.includes(w)).length;
        const score = terms.reduce((n, w) => n + (head.includes(w) ? 2 : all.includes(w) ? 1 : 0), 0);
        return { t, matched, score };
      })
      .filter((h) => h.matched > 0)
      .sort((a, b) => b.matched - a.matched || b.score - a.score)
      .slice(0, max);
    if (!hits.length) return `"${query}": no tools match. The ${TOOL_SEARCH} catalog lists every one.`;
    const partial = hits[0].matched < terms.length ? ' (no tool matches every word; closest first)' : '';
    return [
      `"${query}"${partial}:`,
      ...hits.map(({ t }) => `- ${t.name} (${t.group}): ${clipText(t.description.replace(/\s+/g, ' ').trim(), SEARCH_DESCRIPTION)}`),
    ].join('\n');
  });
  return `${sections.join('\n\n')}\n\nGet their parameters with ${TOOL_DESCRIBE} before running them with ${TOOL_CALL}.`;
}

/** The full definitions of the named tools, as JSON, one per paragraph. */
export function describeTools(tools: DeferredTool[], names: string[]): { output: string; isError?: boolean } {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  const found = wanted.flatMap((n) => byName.get(n) ?? []);
  const missing = wanted.filter((n) => !byName.has(n));
  const notFound = missing.length ? `No tool named ${missing.join(', ')}; the ${TOOL_SEARCH} catalog lists every one.` : '';
  if (!found.length) return { output: notFound || 'Pass the names of the tools to describe.', isError: true };
  const body = found.map((t) => JSON.stringify({ name: t.name, description: t.description, parameters: t.parameters })).join('\n\n');
  return { output: `${body}\n\nRun them with ${TOOL_CALL}.${notFound ? `\n\n${notFound}` : ''}` };
}

/**
 * The tool a tool_call call asks for and its arguments. Arguments may come as JSON text (Gemini
 * sends them that way), and a call that left out the `arguments` wrapper passes its other fields.
 */
export function callTarget(input: Record<string, unknown>): { name: string; input: Record<string, unknown> } | { error: string } {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) return { error: `Pass "name": the tool to run, from the ${TOOL_SEARCH} catalog.` };
  const { name: _, arguments: raw, ...rest } = input;
  let args: unknown = raw ?? rest;
  if (typeof args === 'string') {
    const text = args.trim();
    try {
      args = text ? JSON.parse(text) : {};
    } catch {
      return { error: '"arguments" must be a JSON object; this one is not valid JSON.' };
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: `"arguments" must be an object of the tool's parameters.` };
  return { name, input: args as Record<string, unknown> };
}

/** The search queries of a tool_search call, however the model passed them. */
export function queriesOf(input: Record<string, unknown>) {
  const raw = input.queries ?? input.query;
  const list = Array.isArray(raw) ? raw : raw != null ? [raw] : [];
  return list.filter((q): q is string => typeof q === 'string' && !!q.trim());
}

/** The tool names of a tool_describe call, however the model passed them. */
export function namesOf(input: Record<string, unknown>) {
  const raw = input.names ?? input.name;
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  return list.filter((n): n is string => typeof n === 'string' && !!n.trim()).map((n) => n.trim());
}
