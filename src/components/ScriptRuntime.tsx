import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { attachRuntime, handleRuntimeMessage, onRuntimeBusy, resetRuntime, runtimeBusy } from '@/lib/runtime';
import { isDesktop } from '@/platform/desktop';
import { RUNTIME_HTML } from '@/lib/runtime/page';

// The web view is a process of its own, and Python in it takes well over a hundred megabytes. It's
// kept this long after the last script, so the next one starts at once.
const IDLE_MS = 5 * 60_000;

/**
 * Invisible WebView that hosts the agent's Python and JavaScript runtimes. Mounted once at the
 * root so scripts keep running (and Pyodide stays loaded) while the user moves between screens. The
 * web view itself comes with the first script and goes once there have been none for a while.
 */
export function ScriptRuntime() {
  const busy = useSyncExternalStore(onRuntimeBusy, runtimeBusy, runtimeBusy);
  const [kept, setKept] = useState(false);
  if (busy && !kept) setKept(true);
  useEffect(() => {
    if (busy || !kept) return;
    const timer = setTimeout(() => setKept(false), IDLE_MS);
    return () => clearTimeout(timer);
  }, [busy, kept]);
  return kept ? <RuntimeView /> : null;
}

function RuntimeView() {
  // The type argument matters: the default `undefined` intersects the props down to `never`.
  const ref = useRef<WebView<object>>(null);

  const [generation, setGeneration] = useState(0);
  const restart = () => {
    resetRuntime('The WebView process stopped. The script runtime is restarting.');
    // Android cannot reuse a WebView after its renderer dies.
    setGeneration((value) => value + 1);
  };

  useEffect(() => {
    attachRuntime(
      (js) => ref.current?.injectJavaScript(js),
      isDesktop()
        ? (payload) => {
            // Only the desktop's own WebView has page().
            const view = ref.current as unknown as { page(): (Window & { __clanker?: { run(m: object): void } }) | null } | null;
            const page = view?.page()?.__clanker;
            if (!page) throw new Error('The script runtime was closed.');
            page.run(payload);
          }
        : undefined
    );
    return () => attachRuntime(null);
  }, []);

  return (
    // A 1px box rather than 0: some Android WebViews stop running timers in zero-size views.
    <View pointerEvents="none" style={styles.host}>
      <WebView<object>
        key={generation}
        ref={ref}
        source={{ html: RUNTIME_HTML, baseUrl: 'https://runtime.clanker.local/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        onMessage={(e) => handleRuntimeMessage(e.nativeEvent.data)}
        onLoadStart={() => resetRuntime('The script runtime reloaded.')}
        onRenderProcessGone={restart}
        onContentProcessDidTerminate={restart}
        style={styles.webview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, top: 0, overflow: 'hidden' },
  webview: { width: 1, height: 1, backgroundColor: 'transparent' },
});
