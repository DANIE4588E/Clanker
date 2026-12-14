import { useEffect, useRef, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { activeCheck, attachCheckHost, checkCrashed, checkLoaded, handleCheckMessage, subscribeChecks } from '@/lib/pageCheck';

const withoutHash = (url: string) => {
  try {
    return decodeURI(url.replace(/#.*$/, ''));
  } catch {
    return url.replace(/#.*$/, '');
  }
};

/**
 * The unseen WebView check_page runs pages in: phone-sized, so pages lay out as they will for the
 * user, in an invisible host. It exists only while a check runs. Pages get the same
 * access as a preview in the chat: files beside them in the workspace, and nothing else on disk.
 */
export function PageCheckHost() {
  const ref = useRef<WebView<object>>(null);
  const check = useSyncExternalStore(subscribeChecks, activeCheck);

  useEffect(() => {
    attachCheckHost((js) => ref.current?.injectJavaScript(js));
    return () => attachCheckHost(null);
  }, []);

  if (!check) return null;
  const crashed = () => checkCrashed(check.id, 'The page crashed the WebView, most likely by using too much memory.');
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.host, { width: check.width, height: check.height }]}
    >
      <WebView<object>
        key={check.id}
        ref={ref}
        source={{ uri: check.uri }}
        originWhitelist={['*']}
        allowFileAccess
        allowingReadAccessToURL={check.readAccess}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled={false}
        mediaPlaybackRequiresUserAction
        setSupportMultipleWindows={false}
        // The page stays where it is: links and redirects elsewhere are not followed.
        onShouldStartLoadWithRequest={(req) =>
          !req.isTopFrame || withoutHash(req.url) === withoutHash(check.uri) || /^(about|data|blob):/i.test(req.url)
        }
        onLoadEnd={() => checkLoaded(check.id)}
        onMessage={(e) => handleCheckMessage(e.nativeEvent.data)}
        onRenderProcessGone={crashed}
        onContentProcessDidTerminate={crashed}
        style={{ backgroundColor: '#FFFFFF' }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Both the WebView and its native wrapper flex to fill this host. Size it before page scripts run.
  host: { position: 'absolute', opacity: 0, left: 0, top: 0, overflow: 'hidden' },
});
