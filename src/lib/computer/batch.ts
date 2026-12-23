import { parseListing, type ComputerAction, type ComputerObservation, type ListedElement } from './types';

/**
 * Several actions from one tool call (computer_batch). Each still goes through the session's safety
 * gate; what is saved is the model's turn between them. The model chose all of them from one look at
 * the screen, so the run ends as soon as that look no longer holds: another window came to the
 * front, or an element to click is no longer there.
 */

export type BatchSession = {
  current(): ComputerObservation | null;
  observe(screenshot: boolean): Promise<ComputerObservation>;
  run(action: ComputerAction, opts: { screenshot: boolean; light: boolean }): Promise<{ status: string; observation: ComputerObservation }>;
};

/** Where `target` is in a newer listing: in its old place, or the only one of its role and name in both. */
export function findAgain(target: ListedElement, before: ListedElement[], now: ListedElement[]): ListedElement | null {
  const same = (e: ListedElement) => e.role === target.role && e.name === target.name;
  const matches = now.filter(same);
  const inPlace = matches.find((e) => Math.abs(e.x - target.x) <= 3 && Math.abs(e.y - target.y) <= 3);
  if (inPlace) return inPlace;
  return target.name && matches.length === 1 && before.filter(same).length === 1 ? matches[0] : null;
}

const switches = (a: ComputerAction) => a.kind === 'open_app' || a.kind === 'focus';

/** Runs the steps in order. A failure of the first is thrown; after that it's reported with what was done. */
export async function runBatch(
  steps: ComputerAction[],
  session: BatchSession,
  opts: { screenshot: boolean; signal?: AbortSignal }
): Promise<{ status: string; observation: ComputerObservation }> {
  const start = session.current();
  const listed = start ? parseListing(start.listing) : [];
  let windowId = start?.app.windowId;
  const done: string[] = [];
  let stopped = '';
  let seen: ComputerObservation | null = null;

  for (const [i, step] of steps.entries()) {
    const last = i === steps.length - 1;
    try {
      if (opts.signal?.aborted) throw new Error('Stopped.');
      let action = step;
      if (i && step.kind === 'click' && step.element != null) {
        // The step before may have moved things: look again and click the same element, wherever it is.
        const target = listed.find((e) => e.index === step.element);
        const now = await session.observe(false);
        if (now.app.windowId !== windowId) throw new Error(`another window came to the front (${now.app.title || now.app.process})`);
        const found = target && findAgain(target, listed, parseListing(now.listing));
        if (!found) throw new Error(`element ${step.element}${target?.name ? ` (${target.role} "${target.name}")` : ''} is no longer where it was listed`);
        if (opts.signal?.aborted) throw new Error('Stopped.');
        action = { ...step, element: found.index };
      }
      const res = await session.run(action, { screenshot: last && opts.screenshot, light: !last });
      done.push(res.status);
      if (last) seen = res.observation;
      const front = res.observation.app;
      if (!last && !switches(step) && windowId !== undefined && front.windowId !== windowId) {
        throw new Error(`another window came to the front (${front.title || front.process})`);
      }
      windowId = front.windowId;
    } catch (e) {
      if (!done.length) throw e;
      stopped = e instanceof Error ? e.message : String(e);
      break;
    }
  }

  const lines = done.map((s, i) => `${i + 1}. ${s}`);
  if (stopped) lines.push(`Stopped before step ${done.length + 1} of ${steps.length}: ${stopped.replace(/[.]$/, '')}. The steps from there on were not done.`);
  const status = lines.join('\n');
  if (opts.signal?.aborted) throw new Error(status);
  if (!seen) {
    try {
      seen = await session.observe(opts.screenshot);
    } catch (e) {
      // The session ended (Stop button): still say what was done.
      throw new Error(`${status}\n${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { status, observation: seen };
}

// ---- Listings the model already has ------------------------------------------------------------

const NUMBERED = /^\[\d+\] /;
/** Fewer than this is short enough as it is. */
const MIN_ELEMENTS = 10;

/**
 * The listing with only the numbered lines that changed since `before`, or null when that isn't
 * worth it (another window, or much of it changed). Whatever is left out has the same number, name
 * and place as in the listing the model saw last.
 */
export function changedListing(before: ComputerObservation, now: ComputerObservation): string | null {
  if (before.app.windowId !== now.app.windowId || now.locked || before.truncated || now.truncated) return null;
  const numbered = (o: ComputerObservation) => o.listing.split('\n').filter((l) => NUMBERED.test(l));
  const [old, fresh] = [numbered(before), numbered(now)];
  if (old.length < MIN_ELEMENTS || fresh.length < MIN_ELEMENTS) return null;
  const changed = fresh.filter((line, i) => line !== old[i]);
  const gone = Math.max(0, old.length - fresh.length);
  if (changed.length + gone > Math.max(3, fresh.length / 4)) return null;
  const head = now.listing.split('\n').filter((l) => !NUMBERED.test(l));
  const same = `same number and place as in the last listing`;
  return [
    ...head,
    changed.length ? `[Changed or new elements; the other ${fresh.length - changed.length} have the ${same}.]` : `[All ${fresh.length} elements have the ${same}.]`,
    ...changed,
    ...(gone ? [`[Gone: ${gone === 1 ? old.length : `${fresh.length + 1} to ${old.length}`}.]`] : []),
  ].join('\n');
}
