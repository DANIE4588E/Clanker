import Feather from '@expo/vector-icons/Feather';
import { File } from 'expo-file-system';
import { createElement, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, View, type HostInstance } from 'react-native';
import { useTheme } from '@/lib/theme';
import { folderUrl, openExternal } from '@/platform/desktop';
import { hasNativeBrowser, invoke, type PageState } from '@/platform/tauri';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';
import { IconButton } from './FilesTab';
import { browserLabel, TOOLBAR } from './shared';

/**
 * What was typed in the address bar, as an address: a web address as is, a bare host given a
 * scheme (http for this computer and the LAN, https otherwise), a file on this computer as the
 * page the desktop host serves for it, and anything else as a web search.
 */
export function toAddress(input: string): string | null {
  const t = input.trim();
  if (!t) return null;
  if (/^(https?|about):/i.test(t)) return t;
  if (/^file:\/\//i.test(t) || /^[A-Za-z]:[\\/]/.test(t) || /^\\\\/.test(t)) {
    try {
      return folderUrl(new File(t).uri) ?? null;
    } catch {
      return null;
    }
  }
  if (/^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^:\d+(\/|$)/.test(t)) return `http://localhost${t}`;
  if (!/\s/.test(t) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t)) return `https://${t}`;
  return `https://www.google.com/search?q=${encodeURIComponent(t)}`;
}

/**
 * Whether a floating window above this browser's place overlaps it (see WorkbenchFloats). The
 * browser is a native view drawn over the whole page, so it would hide that window instead.
 * `layer`: the browser's own floating window's place among them, or undefined in the sidebar.
 */
function underFloat(r: DOMRect, layer: number | undefined) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-wb-float]')) {
    if (Number(el.dataset.wbFloat) <= (layer ?? -1)) continue;
    const f = el.getBoundingClientRect();
    if (f.width > 0 && f.left < r.right && f.right > r.left && f.top < r.bottom && f.bottom > r.top) return true;
  }
  return false;
}

/** What the address bar shows: the page's address, or nothing for a blank tab. */
const shown = (url: string | undefined) => (!url || url === 'about:blank' ? '' : url);

/**
 * A browser in the workbench. In the desktop app it's a real browser view (any site loads, with
 * its sign-ins kept), laid over this tab's place in the window and following it as panes move. In
 * a plain browser it's an iframe, which most sites refuse.
 */
export function BrowserTab({ tab, visible, layer }: { tab: WorkbenchTab; visible: boolean; layer?: number }) {
  const { colors } = useTheme();
  const native = hasNativeBrowser();
  const label = browserLabel(tab.id);
  const [page, setPage] = useState<PageState>({ url: tab.url ?? 'about:blank', title: '', loading: false });
  // What's typed in the address bar while it has focus; otherwise it shows the page's address.
  const [typed, setTyped] = useState<string | null>(null);
  const editing = typed !== null;
  const address = typed ?? shown(page.url);
  const [frameSrc, setFrameSrc] = useState(tab.url ?? 'about:blank');
  const slot = useRef<HostInstance>(null);
  // Stepped aside for a floating window over it.
  const [under, setUnder] = useState(false);

  // Keeps the view over the slot: placed each frame it moved, hidden while the tab doesn't show.
  useEffect(() => {
    if (!native) return;
    let raf = 0;
    let last = '';
    let opened = false;
    let alive = true;
    const tick = () => {
      if (!alive) return;
      const el = slot.current as unknown as HTMLElement | null;
      const r = el?.getBoundingClientRect();
      const covered = visible && !!r && underFloat(r, layer);
      setUnder(covered);
      const show = visible && !covered && !!r && r.width > 4 && r.height > 4;
      const key = show && r ? `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}` : 'hidden';
      if (key !== last) {
        last = key;
        const box = r ? { x: r.left, y: r.top, width: r.width, height: r.height } : { x: 0, y: 0, width: 1, height: 1 };
        if (show && !opened) {
          opened = true;
          void invoke('browser_open', { label, url: tab.url || 'about:blank', ...box })
            // A page that can't open (a bad saved address) starts blank rather than trying again each
            // frame. So does one the agent was opening at the same moment: this finds its view.
            .catch(() => invoke('browser_open', { label, url: 'about:blank', ...box }))
            .then(() => invoke('browser_place', { label, ...box, visible: true }))
            .catch(() => {});
        } else if (opened) {
          void invoke('browser_place', { label, ...box, visible: show }).catch(() => {});
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      // Hidden, not closed: the tab may come back (a pane split, the sidebar reopened). Closing the
      // tab closes the view.
      void invoke('browser_place', { label, x: 0, y: 0, width: 1, height: 1, visible: false }).catch(() => {});
    };
    // The address is only the first page; later ones are the view's own navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, visible, label, layer]);

  // The page's address and title, while it shows.
  useEffect(() => {
    if (!native || !visible) return;
    const poll = async () => {
      try {
        const states = await invoke<Record<string, PageState>>('browser_state', { labels: [label] });
        const s = states[label];
        if (!s) return;
        setPage((p) => (p.url === s.url && p.title === s.title && p.loading === s.loading ? p : s));
        // Saved, so the tab reopens where it was.
        const { updateTab } = useWorkbench.getState();
        if (s.url && s.url !== tab.url && !s.loading) updateTab(tab.id, { url: s.url, title: s.title || undefined });
        else if (s.title && s.title !== tab.title) updateTab(tab.id, { title: s.title });
      } catch {
        // The view isn't there yet.
      }
    };
    void poll();
    const t = setInterval(poll, 700);
    return () => clearInterval(t);
  }, [native, visible, label, tab.id, tab.url, tab.title]);

  const go = (input: string) => {
    const url = toAddress(input);
    if (!url) return;
    setTyped(null);
    setPage((p) => ({ ...p, url }));
    useWorkbench.getState().updateTab(tab.id, { url });
    if (native) void invoke('browser_navigate', { label, url }).catch(() => {});
    else setFrameSrc(url);
  };
  const act = (action: 'back' | 'forward' | 'reload' | 'stop') => {
    if (native) void invoke('browser_action', { label, action }).catch(() => {});
    else if (action === 'reload') setFrameSrc((s) => (s.includes('#') ? s : `${s}#`));
  };

  return (
    <View style={styles.flex}>
      <View style={[styles.bar, { borderBottomColor: colors.border }]}>
        <IconButton icon="arrow-left" label="Back" onPress={() => act('back')} disabled={!native} />
        <IconButton icon="arrow-right" label="Forward" onPress={() => act('forward')} disabled={!native} />
        {page.loading ? (
          <IconButton icon="x" label="Stop" onPress={() => act('stop')} />
        ) : (
          <IconButton icon="rotate-cw" label="Reload" onPress={() => act('reload')} />
        )}
        <View style={[styles.address, { backgroundColor: colors.surface, borderColor: editing ? colors.accent : 'transparent' }]}>
          {page.loading ? (
            <ActivityIndicator size={12} color={colors.textTertiary} />
          ) : (
            <Feather name={/^https:/.test(page.url) ? 'lock' : 'globe'} size={12} color={colors.textTertiary} />
          )}
          <TextInput
            value={address}
            onChangeText={setTyped}
            onFocus={(e) => {
              setTyped(address);
              (e.target as unknown as HTMLInputElement).select?.();
            }}
            onBlur={() => setTyped(null)}
            onSubmitEditing={() => go(address)}
            onKeyPress={(e) => {
              if (e.nativeEvent.key === 'Escape') (e.target as unknown as HTMLInputElement).blur?.();
            }}
            placeholder="Search or type a web address"
            placeholderTextColor={colors.textTertiary}
            autoFocus={!tab.url}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            selectTextOnFocus
            style={[styles.addressInput, { color: colors.text }]}
          />
        </View>
        <IconButton
          icon="external-link"
          label="Open in your browser"
          disabled={!shown(page.url)}
          onPress={() => void openExternal(page.url).catch(() => {})}
        />
      </View>
      <View ref={slot} style={[styles.flex, { backgroundColor: colors.background }]} collapsable={false}>
        {!native &&
          createElement('iframe', {
            src: frameSrc,
            title: tab.title ?? 'Browser',
            style: { flex: 1, width: '100%', height: '100%', border: 'none', backgroundColor: '#fff' },
            sandbox: 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads',
          })}
        {native && under && (
          <View style={styles.under}>
            <Text style={[styles.underText, { color: colors.textTertiary }]}>Hidden while a floating window is over it</Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 1, paddingHorizontal: 4, height: TOOLBAR, borderBottomWidth: StyleSheet.hairlineWidth },
  address: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 26, borderRadius: 13, paddingHorizontal: 10, marginHorizontal: 4, borderWidth: 1 },
  addressInput: { flex: 1, fontSize: 13, paddingVertical: 0, outlineStyle: 'none' } as object,
  under: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  underText: { fontSize: 12.5, textAlign: 'center' },
});
