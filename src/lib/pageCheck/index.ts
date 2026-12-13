import { writeAttachmentBase64 } from '../attachments';
import type { ImagePart } from '../providers';
import { uid } from '../storage';
import { workspaceFilesChanged, type Workspace } from '../workspace';
import { preparePage } from './prepare';
import { pageProbe } from './probe';

/** One action in the page, as check_page takes them. */
export type CheckAction = {
  wait?: number;
  key?: string;
  hold_ms?: number;
  tap?: [number, number];
  click?: string | [number, number];
  type?: string;
  eval?: string;
  screenshot?: boolean;
};

export type CheckPlan = {
  wait_ms: number;
  actions: CheckAction[];
  screenshot: boolean;
  max_edge: number;
  budget_ms: number;
};

type ReportError = { kind: string; message: string; where: string; stack: string; count: number; at: number };
type Shot = { data: string; kind: string; after: number; w: number; h: number };

export type CheckReport = {
  type: 'report';
  id: string;
  fatal?: string;
  ms?: number;
  title?: string;
  viewport?: string;
  scroll?: { width: number; height: number };
  errors: ReportError[];
  failed: { tag: string; url: string }[];
  logs: { level: string; text: string; at: number }[];
  dialogs?: string[];
  steps?: { label: string; result: string }[];
  canvases?: { name: string; width: number; height: number; shown: string; note?: string; content?: string }[];
  text?: string;
  shots?: Shot[];
};

/** The check the host is showing, if any. */
export type ActiveCheck = { id: string; uri: string; readAccess: string; width: number; height: number };

type Waiting = {
  id: string;
  loaded: () => void;
  report: (r: CheckReport) => void;
  fail: (e: Error) => void;
};

let active: ActiveCheck | null = null;
let waiting: Waiting | null = null;
let inject: ((js: string) => void) | null = null;
let hostMounted = false;
const listeners = new Set<() => void>();
// Checks run one at a time, each in a fresh WebView.
let queue: Promise<unknown> = Promise.resolve();

export const activeCheck = () => active;

export function subscribeChecks(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function setActive(next: ActiveCheck | null) {
  active = next;
  listeners.forEach((fn) => fn());
}

/** Called by the host component: whether it is mounted, and how to run JS in the page it shows. */
export function attachCheckHost(fn: ((js: string) => void) | null) {
  hostMounted = !!fn;
  inject = fn;
  if (!fn) waiting?.fail(new Error('The page checker closed.'));
}

export function checkLoaded(id: string) {
  if (waiting?.id === id) waiting.loaded();
}

export function checkCrashed(id: string, reason: string) {
  if (waiting?.id === id) waiting.fail(new Error(reason));
}

export function handleCheckMessage(data: string) {
  let msg: CheckReport;
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  if (msg?.type === 'report' && waiting?.id === msg.id) waiting.report(msg);
}

const LOAD_TIMEOUT = 20_000;
/** Beyond the time the plan may take: for the page to report, and for slow phones. */
const REPORT_SLACK = 20_000;

export type CheckResult = { report: CheckReport; images: ImagePart[]; inlined: string[]; originalLine: (line: number) => number };

/**
 * Opens `pagePath` in a hidden WebView the size of a phone screen, runs the plan in it and
 * returns what the probe saw. The page runs from a copy beside it (so its files load as they
 * do for the user); the copy is removed afterwards.
 */
export function checkPage(ws: Workspace, pagePath: string, plan: CheckPlan, size: { width: number; height: number }, signal: AbortSignal) {
  const run = queue.then(() => runCheck(ws, pagePath, plan, size, signal));
  queue = run.catch(() => {});
  return run;
}

async function runCheck(
  ws: Workspace,
  pagePath: string,
  plan: CheckPlan,
  size: { width: number; height: number },
  signal: AbortSignal
): Promise<CheckResult> {
  if (!hostMounted) throw new Error('The page checker is not running. Turn tools on in Settings and try again.');
  if (signal.aborted) throw new Error('Stopped.');
  const id = uid();
  const slash = pagePath.lastIndexOf('/');
  const dir = slash >= 0 ? pagePath.slice(0, slash + 1) : '';
  const name = pagePath.slice(slash + 1);
  const tempName = `.clanker-check-${id}.html`;
  const probeName = `.clanker-check-${id}.js`;
  const page = ws.fileAt(pagePath);
  const html = await page.text();
  const prepared = preparePage(html, pagePath, `<script src="${probeName}"></script>`, (path) => {
    try {
      const f = ws.fileAt(path);
      return f.exists ? f.textSync() : null;
    } catch {
      return null;
    }
  });
  const temp = ws.fileAt(dir + tempName);
  const probe = ws.fileAt(dir + probeName);
  probe.writeSync(pageProbe({ id, page: name, temp: tempName, dir }));
  temp.writeSync(prepared.html);

  try {
    const report = await new Promise<CheckReport>((resolve, reject) => {
      let loadTimer: ReturnType<typeof setTimeout> | undefined;
      let reportTimer: ReturnType<typeof setTimeout> | undefined;
      let started = false;
      const finish = () => {
        clearTimeout(loadTimer);
        clearTimeout(reportTimer);
        signal.removeEventListener('abort', onAbort);
        waiting = null;
      };
      const onAbort = () => {
        finish();
        reject(new Error('Stopped.'));
      };
      const start = () => {
        if (started) return;
        started = true;
        clearTimeout(loadTimer);
        // The probe is the page's first script; without it the page's own HTML didn't load.
        inject?.(
          `(function(){if(window.__clankerCheck){window.__clankerCheck.run(${JSON.stringify(plan)})}else{window.ReactNativeWebView.postMessage(JSON.stringify({type:'report',id:${JSON.stringify(id)},fatal:'The checker could not start in the page (its first script did not load).',errors:[],failed:[],logs:[]}))}})();true;`
        );
        reportTimer = setTimeout(() => {
          finish();
          reject(
            new Error(
              `The page did not finish within ${Math.round((plan.budget_ms + REPORT_SLACK) / 1000)} s of loading. ` +
                'It may be stuck in an endless loop, or busy for too long on the main thread.'
            )
          );
        }, plan.budget_ms + REPORT_SLACK);
      };
      waiting = {
        id,
        // A page whose loading never ends (a script from a slow server) still gets checked.
        loaded: start,
        report: (r) => {
          finish();
          resolve(r);
        },
        fail: (e) => {
          finish();
          reject(e);
        },
      };
      loadTimer = setTimeout(start, LOAD_TIMEOUT);
      signal.addEventListener('abort', onAbort);
      setActive({ id, uri: temp.uri, readAccess: ws.dir.uri, width: size.width, height: size.height });
    });
    const images: ImagePart[] = [];
    for (const shot of report.shots ?? []) {
      const match = /^data:image\/jpeg;base64,(.*)$/.exec(shot.data);
      if (!match) continue;
      const file = `${uid()}.jpg`;
      writeAttachmentBase64(file, match[1]);
      images.push({ type: 'image', file, mimeType: 'image/jpeg', width: shot.w, height: shot.h });
    }
    return { report, images, inlined: prepared.inlined, originalLine: prepared.originalLine };
  } finally {
    setActive(null);
    for (const f of [temp, probe]) {
      try {
        if (f.exists) f.delete();
      } catch {
        // Gone already.
      }
    }
    workspaceFilesChanged();
  }
}
