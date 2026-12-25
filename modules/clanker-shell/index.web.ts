import { desktopConfig, localExec, localJson } from '../../src/platform/desktop';
import type { ShellPeek, ShellResult } from './index';

export type { ShellPeek, ShellResult } from './index';

/**
 * The desktop app's shell: commands run through the desktop host (PowerShell on Windows, sh
 * elsewhere). Null in a plain browser.
 */
type ClankerShellModule = {
  exec(id: string, command: string, cwd: string, timeoutMs: number, env: Record<string, string>): Promise<ShellResult>;
  kill(id: string): void;
  peek?(id: string): Promise<ShellPeek | null>;
};

// "/C:/x" (from a file:///C:/x URI) is "C:/x" to Windows programs.
const nativePath = (p: string) => p.replace(/^\/([A-Za-z]:\/)/, '$1');

export const ClankerShell: ClankerShellModule | null = desktopConfig()
  ? {
      async exec(id, command, cwd, timeoutMs, env) {
        const clean = Object.fromEntries(
          Object.entries(env)
            // HOME would change where tools such as git look for their settings on a PC.
            .filter(([k]) => k !== 'HOME')
            .map(([k, v]) => [k, nativePath(v)])
        );
        if (clean.TMPDIR && desktopConfig()!.os === 'windows') clean.TEMP = clean.TMP = clean.TMPDIR;
        const request = { id, command, cwd: nativePath(cwd), timeoutMs, env: clean };
        return localExec<ShellResult>(request);
      },
      kill(id) {
        void localJson('/local/exec/kill', { id }).catch(() => {});
      },
      async peek(id) {
        return (await localJson<{ peek: ShellPeek | null }>('/local/exec/peek', { id })).peek;
      },
    }
  : null;
