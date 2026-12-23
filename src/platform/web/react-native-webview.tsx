/**
 * react-native-webview for the desktop app's web build: an iframe with the bridge the app's pages
 * expect (window.ReactNativeWebView.postMessage, injectJavaScript).
 *
 * - HTML the app wrote itself (the script runtime) runs same-origin, so it keeps storage and caches.
 * - Everything else (widgets the model built, previews of files it wrote) is sandboxed into an opaque
 *   origin: it can run scripts and load from the web, but can't touch the app or the desktop host.
 * - file:// pages load from a host URL scoped to their own folder, so their scripts, styles and
 *   images resolve beside them and nothing else on disk is reachable.
 */
import { createElement, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { displayUrl, folderUrl } from '../desktop';
import { frameActivated } from './activation';
import { reportFrameSelection, selectionReporter } from './frameSelection';

type Source = { html?: string; baseUrl?: string; uri?: string; headers?: Record<string, string> };
/** userActivated (desktop only): the user just clicked or typed in the frame (see ./activation). */
type MessageEvent = { nativeEvent: { data: string; url: string; userActivated?: boolean } };
type NavigationRequest = { url: string; navigationType: string; isTopFrame: boolean; mainDocumentURL?: string; userActivated?: boolean };

export type WebViewMessageEvent = MessageEvent;
export type WebViewNavigation = NavigationRequest;
export type WebViewProps = {
  source?: Source;
  style?: any;
  onMessage?: (e: MessageEvent) => void;
  onLoadStart?: (e: unknown) => void;
  onLoadEnd?: (e: unknown) => void;
  onLoad?: (e: unknown) => void;
  onError?: (e: unknown) => void;
  onShouldStartLoadWithRequest?: (req: NavigationRequest) => boolean;
  accessibilityLabel?: string;
  // Other react-native-webview props are accepted and ignored.
  [key: string]: any;
};

export type WebViewHandle = {
  injectJavaScript: (code: string) => void;
  postMessage: (data: string) => void;
  reload: () => void;
  goBack: () => void;
  goForward: () => void;
  stopLoading: () => void;
  requestFocus: () => void;
  /** The page itself, when the app wrote it (it runs same-origin): objects reach it without being made into code. */
  page?: () => Window | null;
};

let nextId = 0;

/** Pages the app itself wrote, which may run same-origin. */
const TRUSTED = (source: Source | undefined) => !!source?.baseUrl && /^https:\/\/runtime\.clanker\.local\//.test(source.baseUrl);

// Let wheel events chain naturally from inner controls to the upright desktop chat.
const NO_SCROLL = '<style>html{overflow:hidden!important}</style>';

/** Script put first in every HTML page: the bridge, and links handed to the app instead of followed. */
function prelude(id: string, noScroll: boolean) {
  return `<script>(function(){
var ID=${JSON.stringify(id)};
var up=function(m){m.__clankerWebView=ID;parent.postMessage(m,'*')};
window.ReactNativeWebView={postMessage:function(d){up({data:String(d)})}};
window.addEventListener('message',function(e){var m=e.data;if(!m||m.__clankerWebView!==ID)return;
if(typeof m.inject==='string'){try{(0,eval)(m.inject)}catch(err){console.error(err)}}
else if(typeof m.post==='string'){var ev=new MessageEvent('message',{data:m.post});document.dispatchEvent(ev);}
else if(m.selection==='all'&&window.__clankerSelection)window.__clankerSelection.selectAll();
else if(m.selection==='clear'&&window.__clankerSelection)window.__clankerSelection.clear();});
document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href');
if(!h||h.charAt(0)==='#'||/^javascript:/i.test(h))return;e.preventDefault();up({navigate:a.href});},true);
${selectionReporter('up')}
})();</script>${noScroll ? NO_SCROLL : ''}`;
}

function withPrelude(html: string, id: string, baseUrl: string | undefined, noScroll: boolean) {
  const base = baseUrl && !/\.local\//.test(baseUrl) ? `<base href="${baseUrl.replace(/"/g, '&quot;')}">` : '';
  const head = base + prelude(id, noScroll);
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + head);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return head + html;
}

export const WebView = forwardRef<WebViewHandle, WebViewProps>(function WebView(props, ref) {
  const { source, style, onMessage, onLoadStart, onLoadEnd, onLoad, onShouldStartLoadWithRequest, accessibilityLabel } = props;
  const noScroll = props.scrollEnabled === false;
  const id = useMemo(() => `wv${++nextId}`, []);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [generation, setGeneration] = useState(0);
  const handlers = useRef({ onMessage, onShouldStartLoadWithRequest, onLoadEnd, onLoad });
  useEffect(() => {
    handlers.current = { onMessage, onShouldStartLoadWithRequest, onLoadEnd, onLoad };
  });

  const trusted = TRUSTED(source);
  const html = source?.html;
  const uri = source?.uri;
  const src = useMemo(() => {
    if (html != null || !uri) return undefined;
    if (/^file:/i.test(uri)) return folderUrl(uri) ?? displayUrl(uri);
    return uri;
  }, [html, uri]);
  const srcDoc = useMemo(
    () => (html != null ? withPrelude(html, id, source?.baseUrl, noScroll) : undefined),
    [html, id, source?.baseUrl, noScroll]
  );

  const send = useCallback((message: object) => {
    frame.current?.contentWindow?.postMessage({ __clankerWebView: id, ...message }, '*');
  }, [id]);

  useImperativeHandle(
    ref,
    () => ({
      injectJavaScript: (code: string) => send({ inject: code }),
      postMessage: (data: string) => send({ post: data }),
      reload: () => setGeneration((g) => g + 1),
      goBack: () => {},
      goForward: () => {},
      stopLoading: () => {},
      requestFocus: () => frame.current?.focus(),
      page: () => (trusted ? frame.current?.contentWindow ?? null : null),
    }),
    [send, trusted]
  );

  useEffect(() => {
    const listener = (e: globalThis.MessageEvent) => {
      const m = e.data;
      if (!m || m.__clankerWebView !== id || e.source !== frame.current?.contentWindow) return;
      // Clicks in the frame never reach the app's own touch handlers, so the page's host learns here
      // whether the user just acted in it (a widget's clanker.send, copy and links need that).
      const userActivated = frameActivated(frame.current, document, navigator as { userActivation?: { isActive: boolean } });
      // Text selected in the page, for the desktop's selection toolbar (see ./frameSelection).
      if (m.selection !== undefined) {
        if (frame.current) {
          reportFrameSelection(frame.current, m.selection, userActivated, {
            selectAll: () => send({ selection: 'all' }),
            clear: () => send({ selection: 'clear' }),
          });
        }
        return;
      }
      if (typeof m.navigate === 'string') {
        const allow = handlers.current.onShouldStartLoadWithRequest?.({ url: m.navigate, navigationType: 'click', isTopFrame: true, userActivated });
        // Nobody decided: links leave the app, as they do from a widget on the phone.
        if (allow === undefined) window.open(m.navigate, '_blank');
        return;
      }
      if (typeof m.data === 'string') handlers.current.onMessage?.({ nativeEvent: { data: m.data, url: uri ?? 'about:srcdoc', userActivated } });
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [id, uri, send]);

  useEffect(() => {
    onLoadStart?.({ nativeEvent: { url: uri ?? 'about:srcdoc' } });
    // Only when what's loaded changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcDoc, src, generation]);

  const flat = StyleSheet.flatten(style) ?? {};
  return (
    <View style={[styles.box, style]} accessibilityLabel={accessibilityLabel}>
      {createElement('iframe', {
        key: generation,
        ref: frame,
        srcDoc,
        src,
        title: accessibilityLabel ?? 'content',
        // Opaque origin for everything the app didn't write itself.
        sandbox: trusted ? undefined : 'allow-scripts allow-forms allow-popups allow-modals allow-downloads',
        allow: 'clipboard-write; fullscreen',
        onLoad: (e: unknown) => {
          handlers.current.onLoad?.(e);
          handlers.current.onLoadEnd?.(e);
        },
        style: {
          border: 0,
          width: '100%',
          height: '100%',
          flex: 1,
          background: flat.backgroundColor ?? 'transparent',
          colorScheme: 'normal',
        },
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  box: { overflow: 'hidden' },
});

export default WebView;
