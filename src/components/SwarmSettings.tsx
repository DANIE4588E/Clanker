import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { DIALOG_MAX } from '@/lib/layout';
import { swarmLeadNameError } from '@/lib/swarm/core';
import { useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';

export function SwarmSettingsHost({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return visible ? <Preferences onClose={onClose} /> : null;
}

function Preferences({ onClose }: { onClose: () => void }) {
  const { colors: c } = useTheme();
  const [name, setName] = useState(() => useSettings.getState().swarmLeadName);
  const [placement, setPlacement] = useState(() => useSettings.getState().swarmBoardPlacement);
  const error = swarmLeadNameError(name.trim());
  const save = () => {
    if (error) return;
    useSettings.getState().setSwarmLeadName(name.trim());
    useSettings.getState().setSwarmBoardPlacement(placement);
    onClose();
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.center, { backgroundColor: c.overlay }]}>
        <Pressable accessible={false} onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={[s.panel, { backgroundColor: c.popover, borderColor: c.popoverBorder }]}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.body}>
            <View style={s.row}>
              <Text style={{ color: c.text, fontSize: 16, fontWeight: '600', flex: 1 }}>Megaswarm settings</Text>
              <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close settings" hitSlop={10}>
                <Feather name="x" size={18} color={c.textSecondary} />
              </Pressable>
            </View>
            {Platform.OS === 'web' && <View style={s.field}>
              <Text style={[s.label, { color: c.text }]}>Swarm board</Text>
              <View style={s.row}>
                {(['popup', 'side'] as const).map((key) => (
                  <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: placement === key }} onPress={() => setPlacement(key)}
                    style={[s.choice, { borderColor: placement === key ? c.textSecondary : c.border }]}>
                    <Feather name={key === 'popup' ? 'maximize' : 'sidebar'} size={14} color={c.textSecondary} />
                    <Text style={{ color: c.text, fontSize: 13 }}>{key === 'popup' ? 'Popup' : 'Side board'}</Text>
                    {placement === key && <Feather name="check" size={13} color={c.text} />}
                  </Pressable>
                ))}
              </View>
            </View>}
            <View style={s.field}>
              <Text style={[s.label, { color: c.text }]}>Lead agent</Text>
              <TextInput accessibilityLabel="Lead agent" value={name} onChangeText={setName} maxLength={24} autoCorrect={false} placeholder="Atlas" placeholderTextColor={c.textTertiary}
                onSubmitEditing={save} style={[s.input, { color: c.text, borderColor: error ? c.danger : c.border }]} />
              <Text style={{ color: error ? c.danger : c.textSecondary, fontSize: 13 }}>{error || 'The lead plans and verifies new runs.'}</Text>
            </View>
            <Pressable accessibilityRole="button" disabled={!!error} onPress={save} style={[s.save, { backgroundColor: c.accent, opacity: error ? 0.5 : 1 }]}>
              <Text style={[s.label, { color: c.accentFg }]}>Save changes</Text>
            </Pressable>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  panel: { width: '100%', maxWidth: DIALOG_MAX, maxHeight: '94%', borderRadius: 15, borderWidth: 1, overflow: 'hidden' },
  body: { padding: 20, gap: 22 },
  field: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  choice: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 42, borderRadius: 8, borderWidth: 1 },
  label: { fontSize: 14, fontWeight: '500' },
  input: { borderRadius: 8, borderWidth: 1, padding: 10, fontSize: 15 },
  save: { borderRadius: 8, alignItems: 'center', padding: 12 },
});
