/**
 * check_page's report as the model reads it: what went wrong first, then what the actions did,
 * what the canvases hold, the console and the page's text. No app imports, so it can be tested.
 */

type Report = {
  fatal?: string;
  ms?: number;
  title?: string;
  viewport?: string;
  metaViewport?: boolean;
  scroll?: { width: number; height: number };
  errors: { kind: string; message: string; where: string; stack: string; count: number; at: number }[];
  failed: { tag: string; url: string }[];
  logs: { level: string; text: string; at: number }[];
  dialogs?: string[];
  steps?: { label: string; result: string }[];
  canvases?: { name: string; width: number; height: number; shown: string; note?: string; content?: string }[];
  text?: string;
  shots?: { kind: string; after: number }[];
};

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function formatReport(
  report: Report,
  opts: { path: string; inlined: string[]; originalLine: (line: number) => number; screenshots: number; screenWidth: number }
) {
  const { path } = opts;
  // Errors in the page's own inline scripts are counted in the prepared copy's lines; give the original's.
  const pageLine = new RegExp(`(^|[\\s(])${escapeRe(path)}:(\\d+)`, 'g');
  const fix = (s: string) => s.replace(pageLine, (_, pre: string, n: string) => `${pre}${path}:${opts.originalLine(Number(n))}`);
  const out: string[] = [];

  if (report.fatal) {
    out.push(`The check could not finish: ${fix(report.fatal)}`);
  } else {
    const title = report.title ? ` Title: "${report.title}".` : '';
    out.push(`Ran ${path} for ${secs(report.ms ?? 0)} in a ${report.viewport ?? '?'} viewport (CSS pixels; tap coordinates use these).${title}`);
  }

  const errors = report.errors ?? [];
  const failed = report.failed ?? [];
  if (!errors.length && !failed.length) out.push('No errors, and every file loaded.');
  if (errors.length) {
    const total = errors.reduce((n, e) => n + e.count, 0);
    out.push(`\nErrors: ${errors.length} distinct${total > errors.length ? `, ${total} in all` : ''}:`);
    for (const e of errors) {
      const where = e.where ? ` at ${fix(e.where)}` : '';
      const times = e.count > 1 ? ` (${e.count} times, first after ${secs(e.at)})` : ` (after ${secs(e.at)})`;
      out.push(`- ${e.kind}: ${e.message}${where}${times}`);
      const frames = fix(e.stack)
        .split('\n')
        .map((l) => l.trim())
        // Frames inside the checker's own script are noise.
        .filter((l) => /^at\s|@/.test(l) && !/\.clanker-check-/.test(l))
        .slice(0, 4);
      if (frames.length) out.push(frames.map((f) => `    ${f}`).join('\n'));
      if (/^Script error\.?$/i.test(e.message)) {
        out.push('    (The browser hides the details of errors in scripts loaded from outside the workspace.)');
      }
    }
  }
  if (failed.length) {
    out.push('\nFiles that failed to load:');
    for (const f of failed) out.push(`- ${f.tag} ${f.url}`);
  }

  const steps = report.steps ?? [];
  if (steps.length) {
    out.push('\nActions:');
    steps.forEach((s, i) => out.push(`${i + 1}. ${s.label}: ${fix(s.result)}`));
  }

  const canvases = report.canvases ?? [];
  if (canvases.length) {
    out.push('\nCanvases:');
    for (const c of canvases) {
      const parts = [`${c.width}×${c.height} px, shown ${c.shown}`, c.note, c.content].filter(Boolean);
      out.push(`- ${c.name}: ${parts.join('; ')}`);
    }
  }

  if (report.scroll && report.viewport) {
    const [vw] = report.viewport.split('×').map(Number);
    const screen = opts.screenWidth;
    if (vw > screen + 2) {
      out.push(
        report.metaViewport
          ? `\nThe page lays out ${vw} px wide on a ${screen} px screen, so the phone shrinks it to fit.`
          : `\nThe page has no viewport meta tag, so phones lay it out ${vw} px wide and shrink it to fit a ${screen} px screen.`
      );
    } else if (vw && report.scroll.width > vw + 2) {
      out.push(`\nThe page is wider than the screen (${report.scroll.width} px against ${vw}): it scrolls sideways on a phone.`);
    }
  }

  if (report.dialogs?.length) out.push(`\nDialogs (answered automatically):\n${report.dialogs.map((d) => `- ${d}`).join('\n')}`);

  const logs = report.logs ?? [];
  if (logs.length) {
    out.push(`\nConsole (last ${logs.length}):`);
    for (const l of logs) out.push(`[${l.level}] ${fix(l.text)}`);
  }

  if (report.text != null) out.push(`\nVisible text:\n${report.text || '(none)'}`);

  if (opts.inlined.length) {
    out.push(`\n(Scripts ${opts.inlined.join(', ')} ran written into the page for the check, so their errors could be read; line numbers are their own.)`);
  }
  const shots = report.shots ?? [];
  if (opts.screenshots) {
    const kinds = shots.some((s) => s.kind !== 'page') ? ' Some show only canvases and images: the page itself could not be drawn.' : '';
    out.push(
      `\n${opts.screenshots === 1 ? 'A screenshot is' : `${opts.screenshots} screenshots are`} attached (${shots
        .map((s) => (s.after ? `after action ${s.after}` : 'after loading'))
        .join(', ')}).${kinds}`
    );
  } else if (!report.fatal) {
    out.push('\nNo screenshot could be taken.');
  }
  return out.join('\n');
}
