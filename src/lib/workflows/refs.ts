import type { StepContext } from './types';

/**
 * The `{{...}}` references a workflow graph is written with. They are read three ways: the editor
 * and `validateGraph` check them against what the graph defines (see graph.ts), `runGraph`
 * interpolates an agent step's text with them before calling `execute`, and a script step reads the
 * same data as its `workflow` / `$workflow` / `$WORKFLOW_JSON` object instead (see data.ts).
 */

/** A step id: it goes inside `{{steps.id.output}}`, so no dots and no spaces. */
export const STEP_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** A workflow input name: same, and it can't start with a digit (`{{inputs.name}}`). */
export const INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;

/** One `{{ ... }}` hole, with anything but `{` or `}` inside. */
const REF_HOLE = /\{\{([^{}]*)\}\}/g;

export type RefTarget =
  | { kind: 'input'; name: string }
  | { kind: 'output'; step: string }
  | { kind: 'exitCode'; step: string }
  | { kind: 'json'; step: string; path: string[] }
  | { kind: 'loop'; field: 'item' | 'index' };

/** `{{inputs.name}}`, `{{steps.id.output}}`, `{{steps.id.json}}`, `{{steps.id.json.a.0}}`, `{{steps.id.exitCode}}`, `{{loop.item}}`, `{{loop.index}}`. */
export function parseRef(raw: string): RefTarget | null {
  const parts = raw.trim().split('.');
  if (!parts.length || parts.some((p) => !p)) return null;
  if (parts[0] === 'inputs') return parts.length === 2 && INPUT_NAME.test(parts[1]) ? { kind: 'input', name: parts[1] } : null;
  if (parts[0] === 'steps') {
    if (parts.length < 3 || !STEP_ID.test(parts[1])) return null;
    const rest = parts.slice(2);
    if (rest.join('.') === 'output') return { kind: 'output', step: parts[1] };
    if (rest.join('.') === 'exitCode') return { kind: 'exitCode', step: parts[1] };
    if (rest[0] === 'json') return { kind: 'json', step: parts[1], path: rest.slice(1) };
    return null;
  }
  if (parts[0] === 'loop')
    return parts.length === 2 && (parts[1] === 'item' || parts[1] === 'index') ? { kind: 'loop', field: parts[1] } : null;
  return null;
}

/** What a step's text refers to, in order, as written (for validation and messages). */
export function findRefs(text: string): string[] {
  return [...text.matchAll(REF_HOLE)].map((m) => m[1].trim());
}

/** The whole string is exactly one reference and nothing else. */
export function singleRef(text: string): RefTarget | null {
  const m = /^\{\{([^{}]*)\}\}$/.exec(text.trim());
  return m ? parseRef(m[1]) : null;
}

/** The value a reference points at: a string, a parsed step result, a loop item, or undefined. */
export function resolveRef(ref: RefTarget, context: StepContext): unknown {
  if (ref.kind === 'input') return context.inputs?.[ref.name];
  if (ref.kind === 'loop') return ref.field === 'item' ? context.loop?.item : context.loop?.index;
  const result = context.steps?.[ref.step];
  if (!result) return undefined;
  if (ref.kind === 'output') return result.output;
  if (ref.kind === 'exitCode') return result.exitCode;
  let value: unknown = result.json;
  for (const key of ref.path) {
    if (value == null) return undefined;
    if (Array.isArray(value)) {
      const at = Number(key);
      if (!Number.isInteger(at) || at < 0 || at >= value.length) return undefined;
      value = value[at];
    } else if (typeof value === 'object') {
      value = (value as Record<string, unknown>)[key];
    } else {
      return undefined;
    }
  }
  return value;
}

/** A value as it reads in a prompt or a comparison: text stays text, anything else goes as JSON. */
export function renderValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The text of an expression: its value when the whole thing is one reference, else it is filled in. */
export function resolveExpr(expr: string, context: StepContext): unknown {
  const one = singleRef(expr);
  if (one) return resolveRef(one, context);
  return renderTemplate(expr, context);
}

/** Fills every `{{...}}` in `text` with what it points at; a reference to nothing is empty. */
export function renderTemplate(text: string, context: StepContext): string {
  if (!text.includes('{{')) return text;
  return text.replace(REF_HOLE, (hole, inner: string) => {
    const ref = parseRef(inner);
    return ref ? renderValue(resolveRef(ref, context)) : hole;
  });
}
