import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { notify } from '@/components/Dialogs';
import { Row, Section } from '@/components/Form';
import { SegmentedControl } from '@/components/SegmentedControl';
import { useTheme } from '@/lib/theme';
import { isDesktop, isWebClient, localJson } from '@/platform/desktop';

type OnClose = 'minimize' | 'exit';
type StartIn = 'window' | 'background';

/** The host's settings this screen shows (desktop/host/src/local.rs `/local/host`). */
type HostView = { onClose: OnClose; startIn: StartIn; web: { url?: string | null; error?: string | null } };

const ON_CLOSE: { value: OnClose; label: string }[] = [
  { value: 'minimize', label: 'Minimize to tray' },
  { value: 'exit', label: 'Exit' },
];

const ON_CLOSE_FOOTERS: Record<OnClose, string> = {
  minimize:
    'Closing the window only puts the interface away. Replies, background jobs and the web version go on, and the icon in the taskbar’s hidden icons brings the window back.',
  exit: 'Closing the window quits Clanker. Replies being written stop, and so does the web version.',
};

const START_IN: { value: StartIn; label: string }[] = [
  { value: 'window', label: 'Open window' },
  { value: 'background', label: 'Background only' },
];

const START_IN_FOOTERS: Record<StartIn, string> = {
  window: 'Clanker opens its window when you start it.',
  background: 'Clanker starts with only its icon in the taskbar’s hidden icons. Click it, or start Clanker again, to open the window.',
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Settings → Desktop: what closing the window and starting the app do, and the web version. */
export default function DesktopScreen() {
  const { colors } = useTheme();
  const [view, setView] = useState<HostView | null>(null);
  const [error, setError] = useState('');

  useFocusEffect(
    useCallback(() => {
      if (!isDesktop()) return;
      localJson<HostView>('/local/host', undefined, 'GET').then(setView, (e) => setError(errorText(e)));
    }, [])
  );

  const save = async (patch: Partial<Pick<HostView, 'onClose' | 'startIn'>>) => {
    const before = view;
    // Shown at once, so the control's thumb slides from the tap.
    setView((v) => v && { ...v, ...patch });
    try {
      setView(await localJson<HostView>('/local/host/settings', patch));
    } catch (e) {
      setView(before);
      notify("Couldn't save that", errorText(e));
    }
  };

  const openWeb = () =>
    localJson('/local/web/link', { open: true }).catch((e) => notify("Couldn't open the web version", errorText(e)));
  const copyLink = async () => {
    try {
      const { url } = await localJson<{ url: string }>('/local/web/link', {});
      await Clipboard.setStringAsync(url);
      notify('Link copied', 'Open it in a browser on this computer within 10 minutes. It works once; after that the browser stays connected.');
    } catch (e) {
      notify("Couldn't make a link", errorText(e));
    }
  };

  if (!view) {
    return error ? (
      <Text style={[styles.message, { color: colors.danger }]}>{error}</Text>
    ) : (
      <ActivityIndicator style={styles.message} color={colors.textSecondary} />
    );
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Section title="When the window closes" footer={ON_CLOSE_FOOTERS[view.onClose]}>
        <View style={styles.segment}>
          <SegmentedControl options={ON_CLOSE} value={view.onClose} onChange={(onClose) => void save({ onClose })} />
        </View>
      </Section>

      <Section title="When Clanker starts" footer={START_IN_FOOTERS[view.startIn]}>
        <View style={styles.segment}>
          <SegmentedControl options={START_IN} value={view.startIn} onChange={(startIn) => void save({ startIn })} />
        </View>
      </Section>

      <Section
        title="Web version"
        footer="The same chats, settings and running replies in a browser on this computer. It works while Clanker’s window is put away, as long as Clanker is running."
      >
        <Row
          icon="globe"
          title={isWebClient() ? 'Open another tab' : 'Open web version'}
          detail={view.web.url ?? `Not running: ${view.web.error ?? 'it couldn’t start'}`}
          tint="link"
          disabled={!view.web.url}
          onPress={() => void openWeb()}
        />
        <Row icon="copy" title="Copy link for another browser" disabled={!view.web.url} chevron={false} onPress={() => void copyLink()} />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  segment: { padding: 12 },
  message: { padding: 32, textAlign: 'center' },
});
