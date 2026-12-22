import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type HostInstance } from 'react-native';
import { useTheme } from '@/lib/theme';
import { openTerminal, resizeTerminal, streamTerminal, terminalCwd, terminalInput } from '@/lib/terminals';
import { desktopConfig } from '@/platform/desktop';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';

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
      scrollback: 10000,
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
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0) {
        try {
          f.fit();
        } catch {
          // Mid-teardown.
        }
      }
    });
    observer.observe(el);
    return () => {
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
    const abort = new AbortController();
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
      if (abort.signal.aborted) return;
      const send = terminalInput(session);
      subs.push(
        t.onData((data) => {
          if (replaying > 0) return;
          if (!ended) send(data);
          else {
            // A key after the shell ended starts a new one here.
            t.reset();
            useWorkbench.getState().updateTab(tab.id, { session: undefined });
            setGeneration((g) => g + 1);
          }
        }),
        t.onBinary((data) => {
          if (!ended && replaying === 0) send(data);
        }),
        t.onResize(({ cols, rows }) => void resizeTerminal(session!, cols, rows))
      );
      void resizeTerminal(session, t.cols, t.rows);
      // A replay starts from the very beginning, so the screen starts clean.
      t.reset();
      try {
        await streamTerminal(
          session,
          (bytes, replay) => {
            // A new shell's own first output isn't history: its queries need their answers.
            if (!replay || !reattached) return t.write(bytes);
            replaying++;
            // Called once these bytes are parsed, after any answers they drew.
            t.write(bytes, () => replaying--);
          },
          abort.signal
        );
        if (abort.signal.aborted) return;
        ended = true;
        t.write('\x1b[2mPress any key to start a new terminal.\x1b[0m');
      } catch (e) {
        if (abort.signal.aborted) return;
        // The host no longer has it (the app restarted): start a new one.
        if ((e as { status?: number }).status === 404) {
          useWorkbench.getState().updateTab(tab.id, { session: undefined });
          setGeneration((g) => g + 1);
          return;
        }
        ended = true;
        t.write(`\r\n\x1b[31m${e instanceof Error ? e.message : String(e)}\x1b[0m\r\n\x1b[2mPress any key to start a new terminal.\x1b[0m`);
      }
    })();

    return () => {
      abort.abort();
      for (const s of subs) s.dispose();
    };
    // A session saved by this effect itself doesn't restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id, generation]);

  // The folder the shell is working in, asked for while the tab is shown: its prompt moves there with
  // `cd`, and the tab is named after it.
  useEffect(() => {
    const session = tab.session;
    if (!session || !visible) return;
    // What the tab says already, so the name is only rewritten when the shell has moved.
    let last = tab.cwd ?? '';
    let stop = false;
    const ask = async () => {
      try {
        const where = await terminalCwd(session);
        if (stop || !where || where === last) return;
        last = where;
        useWorkbench.getState().updateTab(tab.id, { cwd: where });
      } catch {
        // The host no longer has the shell: the tab keeps the folder it last had.
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), 2000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.session, visible]);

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
