import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type HostInstance } from 'react-native';
import { useTheme } from '@/lib/theme';
import { attachTerminal, openTerminal } from '@/lib/terminals';
import { desktopConfig } from '@/platform/desktop';
import { allWorkbenchTabs, useWorkbench, type WorkbenchTab } from '@/store/workbench';

const DARK: ITheme = {
  background: '#0c0c0c',
  foreground: '#d4d4d4',
  cursor: '#d4d4d4',
  selectionBackground: '#3a5f9a88',
  black: '#0c0c0c',
  red: '#e05561',
  green: '#8cc265',
  yellow: '#d18f52',
  blue: '#4aa5f0',
  magenta: '#c162de',
  cyan: '#42b3c2',
  white: '#d4d4d4',
  brightBlack: '#767676',
  brightRed: '#ff616e',
  brightGreen: '#a5e075',
  brightYellow: '#f0a45d',
  brightBlue: '#4dc4ff',
  brightMagenta: '#de73ff',
  brightCyan: '#4cd1e0',
  brightWhite: '#f2f2f2',
};

const LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#1f1f1f',
  cursor: '#1f1f1f',
  selectionBackground: '#add6ff99',
  black: '#1f1f1f',
  red: '#cd3131',
  green: '#107c10',
  yellow: '#949800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#a5a5a5',
};

/** How long the pane has to keep its size before the terminal takes it on. */
const SETTLE_MS = 60;

/** Windows' build number, which xterm.js uses to wrap lines as the pseudo-console does. */
function windowsBuild() {
  const m = typeof navigator !== 'undefined' ? navigator.userAgent.match(/Windows NT 10\.0/) : null;
  // The page can't read the build; any Windows 10 1809+ / 11 behaves as 19041+ here.
  return m ? 22621 : undefined;
}

/**
 * A terminal in the workbench: cmd, PowerShell or bash running in the desktop host. It starts in the
 * folder this chat or project's last terminal was working in (its own workspace folder with none), and
 * is named after the folder it ends up working in, which following it with `cd` updates. The shell
 * keeps running while the tab is hidden; a tab that comes back reattaches and replays what it missed.
 * After the shell exits, a key starts a new one in the same folder.
 */
export function TerminalTab({ tab, visible }: { tab: WorkbenchTab; visible: boolean }) {
  const { scheme } = useTheme();
  const host = useRef<HostInstance>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const [generation, setGeneration] = useState(0);

  // The emulator, made once per mount.
  useEffect(() => {
    const el = host.current as unknown as HTMLElement | null;
    if (!el) return;
    const t = new Terminal({
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, "DejaVu Sans Mono", monospace',
      fontSize: 13,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: true,
      theme: scheme === 'dark' ? DARK : LIGHT,
      ...(desktopConfig()?.os === 'windows' ? { windowsPty: { backend: 'conpty' as const, buildNumber: windowsBuild() } } : {}),
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(el);
    // Ctrl+C copies when there's a selection, as in Windows Terminal; otherwise it interrupts.
    // Ctrl+Shift+C / V copy and paste, as in Linux terminals.
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'c' && (e.shiftKey || t.hasSelection())) {
        void navigator.clipboard?.writeText(t.getSelection()).catch(() => {});
        t.clearSelection();
        return false;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'v') {
        void navigator.clipboard?.readText().then((text) => t.paste(text)).catch(() => {});
        return false;
      }
      return true;
    });
    term.current = t;
    fit.current = f;
    try {
      f.fit();
    } catch {
      // Not laid out yet; the resize observer fits it.
    }
    // Once it has settled: each new size rewraps the whole scrollback and has the shell redraw, which
    // on every frame of a drag or of the sidebar sliding open made both stutter.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (!el.offsetWidth || !el.offsetHeight) return;
        try {
          f.fit();
        } catch {
          // Mid-teardown.
        }
      }, SETTLE_MS);
    });
    observer.observe(el);
    return () => {
      clearTimeout(settle);
      observer.disconnect();
      t.dispose();
      term.current = null;
      fit.current = null;
    };
    // The theme follows below without remaking the emulator.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (term.current) term.current.options.theme = scheme === 'dark' ? DARK : LIGHT;
  }, [scheme]);

  // The shell: started once (its session is saved on the tab), then attached on every mount.
  useEffect(() => {
    const t = term.current;
    if (!t) return;
    let left = false;
    let shell: ReturnType<typeof attachTerminal> | undefined;
    const subs: { dispose: () => void }[] = [];
    let ended = false;
    // Replayed history still being parsed. The emulator answers the queries in it (Windows' console
    // asks where the cursor is as each shell starts), and those answers must not reach the live
    // shell: PowerShell takes them for keys it doesn't know, and beeps.
    let replaying = 0;

    (async () => {
      let session = tab.session;
      const reattached = !!session;
      if (!session) {
        try {
          const opened = await openTerminal(tab.shell ?? 'powershell', tab.cwd ?? '', t.cols, t.rows, tab.remember);
          session = opened.id;
          // The folder it actually got: the remembered one, when the host had one to give.
          useWorkbench.getState().updateTab(tab.id, { session, cwd: opened.cwd });
        } catch (e) {
          t.write(`\x1b[31mCouldn't start the terminal: ${e instanceof Error ? e.message : String(e)}\x1b[0m\r\n`);
          return;
        }
      }
      if (left) return;
      let fresh = !reattached;
      const live = (shell = attachTerminal(session, {
        onReplay: () => t.reset(),
        onData: (bytes, replay, drawn) => {
          // A new shell's own first output isn't history: its queries need their answers.
          if (!replay || fresh) {
            fresh = false;
            return t.write(bytes, drawn);
          }
          replaying++;
          // Called once these bytes are parsed, after any answers they drew.
          t.write(bytes, () => {
            replaying--;
            drawn();
          });
        },
        // The tab is named after the folder. What it says already isn't written again.
        onCwd: (cwd) => {
          const now = allWorkbenchTabs().find((x) => x.id === tab.id);
          if (now && now.cwd !== cwd) useWorkbench.getState().updateTab(tab.id, { cwd });
        },
        onEnd: (why) => {
          // The host no longer has it (the app restarted): start a new one.
          if (why === 'gone') {
            useWorkbench.getState().updateTab(tab.id, { session: undefined });
            setGeneration((g) => g + 1);
            return;
          }
          ended = true;
          if (why === 'lost') t.write('\r\n\x1b[31mLost the connection to the terminal.\x1b[0m\r\n');
          t.write('\x1b[2mPress any key to start a new terminal.\x1b[0m');
        },
      }));
      subs.push(
        t.onData((data) => {
          if (replaying > 0) return;
          if (!ended) live.type(data);
          else {
            // A key after the shell ended starts a new one here.
            t.reset();
            useWorkbench.getState().updateTab(tab.id, { session: undefined });
            setGeneration((g) => g + 1);
          }
        }),
        t.onBinary((data) => {
          if (!ended && replaying === 0) live.type(data);
        }),
        t.onResize(({ cols, rows }) => live.resize(cols, rows))
      );
      live.resize(t.cols, t.rows);
    })();

    return () => {
      left = true;
      shell?.detach();
      for (const s of subs) s.dispose();
    };
    // A session saved by this effect itself doesn't restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, generation]);

  useEffect(() => {
    if (!visible) return;
    const t = setTimeout(() => {
      try {
        fit.current?.fit();
      } catch {
        // Not laid out.
      }
      term.current?.focus();
    }, 30);
    return () => clearTimeout(t);
  }, [visible]);

  return (
    <View style={[styles.flex, { backgroundColor: scheme === 'dark' ? DARK.background : LIGHT.background }]}>
      <View ref={host} style={styles.host} collapsable={false} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  host: { flex: 1, marginLeft: 8, marginTop: 4, overflow: 'hidden' },
});
