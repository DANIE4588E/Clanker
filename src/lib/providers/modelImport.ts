import type { Endpoint, ModelInfo, ModelOptions } from './types';

export function newModels(models: string[], fetched: ModelInfo[]): ModelInfo[] {
  const seen = new Set(models);
  return fetched.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

type ModelSettings = Required<Pick<Endpoint, 'models' | 'efforts' | 'contexts'>> & Pick<Endpoint, 'modelOptions'>;

/** The per-model options a fetched model brings with it: media inputs, output cap and effort wire values. */
function fetchedOptions(info: ModelInfo): ModelOptions {
  return {
    ...(info.mediaInputs ? { mediaInputs: info.mediaInputs } : {}),
    ...(info.maxOutputTokens ? { maxOutputTokens: info.maxOutputTokens } : {}),
    ...(info.effortValues && Object.keys(info.effortValues).length ? { effortValues: info.effortValues } : {}),
  };
}

export function appendFetchedModels(current: ModelSettings, selected: ModelInfo[]): ModelSettings {
  const additions = newModels(current.models, selected);
  if (!additions.length) return current;

  const options = Object.fromEntries(
    additions.flatMap((info) => {
      const fetched = fetchedOptions(info);
      return Object.keys(fetched).length ? [[info.id, fetched]] : [];
    })
  );
  return {
    ...current,
    models: [...current.models, ...additions.map(({ id }) => id)],
    efforts: {
      ...current.efforts,
      ...Object.fromEntries(additions.flatMap(({ id, efforts }) => (efforts?.length ? [[id, efforts]] : []))),
    },
    contexts: {
      ...current.contexts,
      ...Object.fromEntries(
        additions.flatMap(({ id, contextLength }) => (contextLength && contextLength > 0 ? [[id, contextLength]] : []))
      ),
    },
    ...(Object.keys(options).length ? { modelOptions: { ...current.modelOptions, ...options } } : {}),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Applies what the server now reports to models already added: context window, effort levels
 * (only ones the server reported, not ones guessed from the name), media inputs and output cap.
 * Budgets and anything the server doesn't report stay as the user set them. `updated` lists the
 * models that changed; `current` comes back unchanged when none did.
 */
export function refreshFetchedModels(current: ModelSettings, fetched: ModelInfo[]): { next: ModelSettings; updated: string[] } {
  const added = new Set(current.models);
  const byId = new Map(fetched.filter(({ id }) => added.has(id)).map((info) => [info.id, info]));
  const efforts = { ...current.efforts };
  const contexts = { ...current.contexts };
  const modelOptions = { ...current.modelOptions };
  const updated: string[] = [];

  for (const [id, info] of byId) {
    let changed = false;
    if (info.contextLength && info.contextLength > 0 && contexts[id] !== info.contextLength) {
      contexts[id] = info.contextLength;
      changed = true;
    }
    const options: ModelOptions = { ...modelOptions[id] };
    if (info.efforts?.length && !info.effortsGuessed && !same(efforts[id], info.efforts)) {
      efforts[id] = info.efforts;
      // Wire values for levels the model no longer has go with them.
      const kept = Object.entries(options.effortValues ?? {}).filter(([level]) => info.efforts!.includes(level));
      options.effortValues = Object.fromEntries(kept);
      changed = true;
    }
    const fetchedOpts = fetchedOptions(info);
    if (fetchedOpts.effortValues && info.efforts?.length && !info.effortsGuessed) {
      options.effortValues = { ...options.effortValues, ...fetchedOpts.effortValues };
    }
    if (fetchedOpts.mediaInputs && !same(options.mediaInputs, fetchedOpts.mediaInputs)) {
      options.mediaInputs = fetchedOpts.mediaInputs;
    }
    if (fetchedOpts.maxOutputTokens && options.maxOutputTokens !== fetchedOpts.maxOutputTokens) {
      options.maxOutputTokens = fetchedOpts.maxOutputTokens;
    }
    if (!same(options, modelOptions[id] ?? {})) {
      modelOptions[id] = options;
      changed = true;
    }
    if (changed) updated.push(id);
  }

  if (!updated.length) return { next: current, updated };
  return { next: { ...current, efforts, contexts, modelOptions }, updated };
}
