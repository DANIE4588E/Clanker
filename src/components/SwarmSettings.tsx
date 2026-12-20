import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SegmentedControl } from '@/components/SegmentedControl';
import { DIALOG_MAX } from '@/lib/layout';
import { friendlyModelName } from '@/lib/modelNames';
import { defaultEffort, describeEffort } from '@/lib/providers/effort';
import { swarmLeadNameError, SWARM_ROLES, type SwarmRole } from '@/lib/swarm/core';
import { useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';

const ROLE_TITLES: Record<SwarmRole, string> = { planner: 'Planner', worker: 'Workers', verifier: 'Verifier' };
/** When a role has no model of its own it borrows one, and the row says so as its first option. */
const ROLE_FOLLOW: Record<SwarmRole, string> = {
  planner: 'Follow this chat’s model',
  worker: 'Follow the subagent model',
  verifier: 'Follow this chat’s model',
};

/** Desktop and touch scales, so the rows line up with the setup sheet's. */
const UI = Platform.OS === 'web'
  ? { radius: 14, pad: 18, gap: 12, row: 44, label: 88, font: 13.5, button: 34 }
  : { radius: 24, pad: 20, gap: 16, row: 50, label: 100, font: 15, button: 40 };

export function SwarmSettingsHost({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return visible ? <Preferences onClose={onClose} /> : null;
}

/**
 * Megaswarm settings, as one flat list: the label on the left, the control on the right. Everything
 * but the lead's name applies the moment it is picked, so a choice here is not lost by closing it.
 */
function Preferences({ onClose }: { onClose: () => void }) {
  const { colors: c } = useTheme();
  const [name, setName] = useState(() => useSettings.getState().swarmLeadName);
  const placement = useSettings((s) => s.swarmBoardPlacement);
  const setPlacement = useSettings((s) => s.setSwarmBoardPlacement);
  const error = swarmLeadNameError(name.trim());
  const save = () => {
    if (error) return;
    useSettings.getState().setSwarmLeadName(name.trim());
    onClose();
  };
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[s.center, { backgroundColor: c.overlay }]}>
        <Pressable accessible={false} onPress={onClose} style={StyleSheet.absoluteFill} />
        <View style={[s.panel, { backgroundColor: c.popover, borderColor: c.popoverBorder, borderRadius: UI.radius, padding: UI.pad, gap: UI.gap }]}>
          <View style={s.head}>
            <Text accessibilityRole="header" style={[s.caps, { color: c.textTertiary }]}>Megaswarm</Text>
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close settings" hitSlop={10} style={s.icon}>
              <Feather name="x" size={17} color={c.text} />
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <View style={[s.list, { borderColor: c.border }]}>
              {Platform.OS === 'web' && (
                <View style={[s.row, { minHeight: UI.row, borderBottomColor: c.border }]}>
                  <Text style={[s.label, { width: UI.label, color: c.textSecondary }]}>Swarm board</Text>
                  <View style={s.right}>
                    <View style={s.seg}>
                      <SegmentedControl
                        size="sm"
                        value={placement}
                        onChange={setPlacement}
                        options={[{ value: 'popup', label: 'Popup' }, { value: 'side', label: 'Side board' }]}
                      />
                    </View>
                  </View>
                </View>
              )}

              {SWARM_ROLES.map((role) => <RoleDefault key={role} role={role} />)}

              <View style={[s.row, { minHeight: UI.row, borderBottomColor: c.border }]}>
                <Text style={[s.label, { width: UI.label, color: error ? c.danger : c.textSecondary }]}>Lead agent</Text>
                <View style={s.right}>
                  <TextInput accessibilityLabel="Lead agent" value={name} onChangeText={setName} maxLength={24} autoCorrect={false}
                    placeholder="Atlas" placeholderTextColor={c.textTertiary} onSubmitEditing={save}
                    style={[s.input, { color: c.text, backgroundColor: c.surface, borderColor: error ? c.danger : 'transparent' }]} />
                </View>
                {error ? <Text style={[s.error, { color: c.danger }]}>{error}</Text> : null}
              </View>
            </View>
          </ScrollView>

          <View style={s.foot}>
            <View style={s.flex} />
            <Pressable accessibilityRole="button" onPress={onClose} style={({ pressed }) => [s.cancel, { height: UI.button }, pressed && s.dimmed]}>
              <Text style={[s.cancelText, { color: c.textSecondary }]}>Done</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={!!error} onPress={save}
              style={({ pressed }) => [s.save, { backgroundColor: c.sendBg, height: UI.button, opacity: error ? 0.45 : pressed ? 0.8 : 1 }]}>
              <Text style={[s.saveText, { color: c.sendFg }]}>Save</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** One role's default model and reasoning level, on a single row. */
function RoleDefault({ role }: { role: SwarmRole }) {
  const { colors: c } = useTheme();
  const ref = useSettings((s) => s.swarmRoleModels[role]);
  const effort = useSettings((s) => s.swarmRoleEfforts[role]);
  const endpoints = useSettings((s) => s.endpoints);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const nameOf = (model: string) => (friendly ? friendlyModelName(model) || model : model);
  const endpoint = ref ? endpoints.find((e) => e.id === ref.endpointId) : undefined;
  const levels = endpoint && ref ? endpoint.efforts?.[ref.model] ?? [] : [];
  const fallback = levels.length ? (effort && levels.includes(effort) ? effort : defaultEffort(levels)) : '';

  const pickModel = (value: string) => {
    if (!value) return useSettings.getState().setSwarmRoleModel(role, null);
    const [endpointId, model] = value.split('/');
    useSettings.getState().setSwarmRoleModel(role, { endpointId, model });
    const next = endpoints.find((e) => e.id === endpointId)?.efforts?.[model];
    useSettings.getState().setSwarmRoleEffort(role, effort && next?.includes(effort) ? effort : null);
  };
  const value = ref ? `${ref.endpointId}/${ref.model}` : '';
  const options = endpoints.filter((e) => e.models.length).flatMap((e) => e.models.map((m) => ({ value: `${e.id}/${m}`, label: nameOf(m) })));
  const effortOptions = [{ value: '', label: `Default${fallback ? ` (${describeEffort(fallback)[0]})` : ''}` }, ...levels.map((l) => ({ value: l, label: describeEffort(l)[0] }))];

  return (
    <View style={[s.row, { minHeight: UI.row, borderBottomColor: c.border }]}>
      <Text style={[s.label, { width: UI.label, color: c.textSecondary }]}>{ROLE_TITLES[role]}</Text>
      <View style={s.right}>
        <Picker label={`${ROLE_TITLES[role]} model`} value={value} placeholder={ROLE_FOLLOW[role]} options={options} onChange={pickModel} />
        {!!levels.length && (
          <Picker narrow label={`${ROLE_TITLES[role]} reasoning`} value={effort ?? ''} options={effortOptions}
            onChange={(v) => useSettings.getState().setSwarmRoleEffort(role, v || null)} />
        )}
      </View>
    </View>
  );
}

/** A dropdown on a desktop, a list in a dialog on a phone. */
function Picker({ label, value, options, placeholder, narrow, onChange }: {
  label: string; value: string; options: { value: string; label: string }[]; placeholder?: string; narrow?: boolean; onChange: (value: string) => void;
}) {
  const { colors: c } = useTheme();
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value)?.label ?? placeholder ?? options[0]?.label ?? '';
  const box = narrow ? s.pickSm : s.pick;
  if (Platform.OS === 'web') {
    const chevron = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='${c.textSecondary}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M6 9l6 6 6-6'/></svg>`)}")`;
    return (
      <View style={box}>
        <style>{`
          .sw-set { -webkit-appearance:none; appearance:none; width:100%; height:32px; padding:0 26px 0 9px; cursor:pointer;
            border:none; border-radius:8px; color:${c.text}; background:${chevron} no-repeat right 8px center / 14px 14px, ${c.surface};
            font:13.5px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
          .sw-set:hover { background:${chevron} no-repeat right 8px center / 14px 14px, ${c.surfaceHover}; }
          .sw-set:focus-visible { outline:2px solid ${c.accent}; outline-offset:1px; }
        `}</style>
        <select className="sw-set" aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value)}>
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </View>
    );
  }
  return (
    <View style={box}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={() => setOpen(true)}
        style={[s.native, { backgroundColor: c.surface }]}>
        <Text numberOfLines={1} style={{ color: c.text, fontSize: 14, flex: 1 }}>{current}</Text>
        <Feather name="chevron-down" size={14} color={c.textSecondary} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={[s.center, { backgroundColor: c.overlay }]}>
          <Pressable accessible={false} onPress={() => setOpen(false)} style={StyleSheet.absoluteFill} />
          <View style={[s.sheet, { backgroundColor: c.popover, borderColor: c.popoverBorder }]}>
            <Text style={[s.caps, { paddingHorizontal: 4, color: c.textTertiary }]}>{label}</Text>
            <ScrollView keyboardShouldPersistTaps="handled">
              {[...(placeholder !== undefined ? [{ value: '', label: placeholder }] : []), ...options].map((o) => (
                <Pressable key={o.value || 'none'} accessibilityRole="radio" accessibilityState={{ checked: o.value === value }}
                  onPress={() => { onChange(o.value); setOpen(false); }} style={s.item}>
                  <Feather name="check" size={14} color={o.value === value ? c.accentText : 'transparent'} />
                  <Text style={{ color: c.text, fontSize: 15, flex: 1 }}>{o.label}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  panel: { width: '100%', maxWidth: DIALOG_MAX, maxHeight: '92%', alignSelf: 'center', borderWidth: StyleSheet.hairlineWidth, boxShadow: '0 16px 60px #0003' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  caps: { flex: 1, fontSize: 12, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase' },
  icon: { minWidth: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  list: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderBottomWidth: StyleSheet.hairlineWidth },
  label: { fontSize: UI.font, flexShrink: 0 },
  right: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flex: 1, flexWrap: 'wrap' },
  seg: { width: 214 },
  pick: { flex: 1, minWidth: 132, maxWidth: 244 },
  pickSm: { minWidth: 108, maxWidth: 140 },
  input: { height: 32, width: 140, borderRadius: 8, borderWidth: 1, paddingHorizontal: 10, fontSize: 13.5, textAlign: 'right' },
  error: { width: '100%', fontSize: 12.5, marginTop: -6 },
  native: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 10, paddingHorizontal: 12, minHeight: 40 },
  sheet: { width: '100%', maxWidth: 380, maxHeight: '70%', gap: 8, padding: 18, borderRadius: 24, borderWidth: StyleSheet.hairlineWidth },
  item: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 12 },
  cancel: { paddingHorizontal: 10, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  cancelText: { fontSize: 13.5, fontWeight: '500' },
  save: { paddingHorizontal: 14, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  saveText: { fontSize: 13.5, fontWeight: '600' },
  dimmed: { opacity: 0.6 },
});
