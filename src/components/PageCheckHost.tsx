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
 * user, inside a 1px box nobody sees. It exists only while a check runs. Pages get the same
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
    <View pointerEvents="none" style={styles.host}>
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
        style={{ width: check.width, height: check.height, backgroundColor: '#FFFFFF' }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Like the script runtime's: a 1px box rather than 0, since some Android WebViews stop timers in
  // zero-size views. The WebView inside keeps its own size; only what shows of it is clipped.
  host: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, top: 0, overflow: 'hidden' },
});
