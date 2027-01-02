import Feather from '@expo/vector-icons/Feather';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { ContextMenu, type MenuAnchor } from '@/components/ContextMenu';
import { notify } from '@/components/Dialogs';
import { startLiveSession, type VoiceControls } from '@/lib/live/driver';
import { withCallMic } from '@/lib/live/microphone';
import { useTheme } from '@/lib/theme';
import { useDictation } from '@/store/dictation';
import { useSettings } from '@/store/settings';

const initial = { status: 'Connecting…', caption: '', speaking: false, muted: false, tool: '' };
const settings = () => router.push('/settings/voice');

export function useVoiceCall(conversationId: string | null) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const [call, setCall] = useState<typeof initial | null>(null);
  const current = useRef<AbortController | null>(null);
  const muted = useRef(false);
  const end = useCallback(() => current.current?.abort(), []);
  useFocusEffect(useCallback(() => {
    // Android's permission prompt can temporarily make the activity inactive.
    const sub = Platform.OS === 'web' ? null : AppState.addEventListener('change', state => {
      if (state === 'background') end();
    });
    return () => {
      sub?.remove();
      setAnchor(null);
      end();
    };
  }, [end]));
  useEffect(() => end, [conversationId, end]);

  const start = async () => {
    if (current.current) return;
    if (!useSettings.getState().computer.live) return settings();
    if (['requesting', 'recording', 'finishing'].includes(useDictation.getState().phase)) return notify('Voice chat', 'Finish dictating first.');
    Keyboard.dismiss();
    const controller = new AbortController();
    current.current = controller;
    muted.current = false;
    setCall(initial);
    const voice: VoiceControls = {
      muted: () => muted.current,
      update: patch => {
        if (!controller.signal.aborted) setCall(c => c && { ...c, ...patch });
      },
    };
    try {
      const session = await withCallMic(() => startLiveSession({ conversationId, signal: controller.signal, voice }));
      const reason = await session.ended;
      if (!controller.signal.aborted && reason !== 'Stopped.') notify('Voice chat ended', reason);
    } catch (error) {
      if (!controller.signal.aborted) notify('Voice chat', error instanceof Error ? error.message : String(error));
    } finally {
      current.current = null;
      setCall(null);
    }
  };
  const toggle = () => {
    muted.current = !muted.current;
    const next = muted.current;
    setCall(c => c && { ...c, muted: next });
  };
  return {
    active: !!call,
    toggle,
    open: setAnchor,
    menu: <ContextMenu anchor={anchor} onClose={() => setAnchor(null)} items={[
      call ? { label: 'End voice chat', icon: { feather: 'phone-off' }, onPress: end, destructive: true }
        : { label: 'Start voice chat', icon: { feather: 'phone' }, onPress: start },
      { label: 'Voice settings', icon: { feather: 'settings' }, onPress: settings },
    ]} />,
    bar: call && <CallBar call={call} toggle={toggle} end={end} />,
  };
}

function CallBar({ call, toggle, end }: { call: typeof initial; toggle: () => void; end: () => void }) {
  const { colors } = useTheme();
  const model = useSettings(s => s.computer.live?.model);
  const status = call.tool ? `Using ${call.tool}` : call.speaking ? 'Speaking' : call.status;
  return <View style={styles.row}>
    <View style={styles.copy}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.text }} numberOfLines={1}>
        {call.muted ? 'Muted · ' : ''}{call.muted && status === 'Listening' ? 'Voice chat' : status}
      </Text>
      <Text style={{ fontSize: 13, color: colors.textSecondary }} numberOfLines={2} ellipsizeMode="head">{call.caption || model}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel={call.muted ? 'Unmute microphone' : 'Mute microphone'} onPress={toggle} style={[styles.button, { backgroundColor: colors.surface }]}>
      <Feather name={call.muted ? 'mic-off' : 'mic'} size={18} color={call.muted ? colors.danger : colors.text} />
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="End voice chat" onPress={end} style={[styles.button, { backgroundColor: colors.surface }]}>
      <Feather name="phone-off" size={19} color={colors.danger} />
    </Pressable>
  </View>;
}
const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  copy: { flex: 1, gap: 3 },
  button: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 21 },
});
