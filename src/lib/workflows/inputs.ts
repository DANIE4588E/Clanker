import type { Values, Workflow } from './types';

export const reserved = new Set(['goal', 'plan', 'model', 'study', 'computeruse', 'compact', 'btw', 'megaswarm']);
export function checkNames(w: Workflow) {
  if (!w.name?.trim() || !/^[a-z][a-z0-9-]{0,63}$/.test(w.slug) || reserved.has(w.slug))
    throw Error('Choose a name and a unique lowercase slash command, e.g. update-and-push.');
  if (typeof w.name !== 'string' || typeof w.slug !== 'string' || !Array.isArray(w.inputs) || w.inputs.length > 64)
    throw Error('Use a text name, slash command and at most 64 inputs.');
  const seen = new Set<string>();
  for (const input of w.inputs) {
    if (
      typeof input.name !== 'string' ||
      (input.label != null && typeof input.label !== 'string') ||
      (input.default != null && typeof input.default !== 'string') ||
      (input.required != null && typeof input.required !== 'boolean')
    )
      throw Error('Use text input names, labels and defaults, and boolean required flags.');
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(input.name) || input.name in Object.prototype || seen.has(input.name))
      throw Error(`Invalid or duplicate input: ${input.name}`);
    seen.add(input.name);
  }
}
export function normalizeInputs(w: Workflow, values: Values = {}): Values {
  checkNames(w);
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.values(values).some((v) => typeof v !== 'string'))
    throw Error('Provide input names mapped to text values.');
  for (const k of Object.keys(values)) if (k !== 'prompt' && !w.inputs.some((i) => i.name === k)) throw Error(`Unknown input: ${k}`);
  const out: Values = { prompt: values.prompt ?? '' };
  for (const i of w.inputs) {
    let v = (values[i.name] || i.default || '').trim();
    if (!v && i.required) throw Error(`Missing ${i.label || i.name}. Use ${i.name}=value.`);
    out[i.name] = v;
  }
  if (Object.values(out).some((v) => typeof v !== 'string' || v.length > 16000))
    throw Error('Inputs must be text up to 16,000 characters.');
  return out;
}
export function parseArgs(w: Workflow, raw: string): Values {
  const fields = w.inputs.length ? w.inputs : [{ name: 'prompt' }];
  if (fields.length === 1 && fields[0].name === 'prompt') return normalizeInputs(w, { prompt: raw.replace(/^prompt=/, '') });
  const values: Values = {};
  const parts = raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  for (const [index, p] of parts.entries()) {
    if (!p.trim()) continue;
    const named = /^(\w+)\s*=\s*([\s\S]*)$/.exec(p.trim());
    const name = named?.[1] ?? fields[index]?.name;
    if (!name || name in values) throw Error('Extra or repeated input. Use name=value, name=value.');
    values[name] = (named?.[2] ?? p.trim()).replace(/^"([\s\S]*)"$/, '$1');
  }
  return normalizeInputs(w, values);
}
