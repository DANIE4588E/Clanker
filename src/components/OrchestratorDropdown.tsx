import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { BrandIcon } from './BrandIcon';
import { Input } from './Form';
import { brandOfModel } from '@/lib/modelNames';
import { useTheme } from '@/lib/theme';

export type DropdownItem = { value: string; label: string; model: string; provider: string };

function ModelLabel({ item }: { item: DropdownItem }) {
  const { colors: c } = useTheme();
  const brand = brandOfModel(item.model);
  return (
    <>
      {brand ? <BrandIcon brand={brand} size={21} /> : <Feather name="box" size={19} color={c.textSecondary} />}
      <View style={{ flex: 1, gap: 3 }}>
        <Text numberOfLines={1} style={[s.name, { color: c.text }]}>
          {item.label}
        </Text>
        <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 13 }}>
          {item.provider}
        </Text>
      </View>
    </>
  );
}

export function OrchestratorDropdown({
  label,
  value,
  options,
  missing,
  onChange,
}: {
  label: string;
  value?: string;
  options: DropdownItem[];
  missing?: string;
  onChange: (value: string) => void;
}) {
  const { colors: c } = useTheme();
  const [open, show] = useState(false);
  const [query, search] = useState('');
  const current = options.find((o) => o.value === value);
  const close = () => {
    show(false);
    search('');
  };
  const q = query.trim().toLowerCase();
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        accessibilityValue={{ text: current ? `${current.label}, ${current.provider}` : 'Choose a model' }}
        onPress={() => show(true)}
        style={({ pressed }) => [
          s.field,
          { backgroundColor: pressed ? c.surfaceHover : c.sidebar, borderColor: missing ? c.danger : c.border },
        ]}
      >
        {current ? (
          <ModelLabel item={current} />
        ) : (
          <Text style={[s.name, { flex: 1, color: missing ? c.danger : c.textSecondary }]}>
            {missing ? `Unavailable: ${missing}` : 'Choose a model'}
          </Text>
        )}
        <Feather name="chevron-down" size={17} color={c.textSecondary} />
      </Pressable>
      {open && (
        <Modal transparent visible onRequestClose={close} animationType="fade">
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={[s.backdrop, { backgroundColor: c.overlay }]}
          >
            <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
            <View accessibilityViewIsModal style={[s.sheet, { backgroundColor: c.popover, borderColor: c.popoverBorder }]}>
              <View style={s.header}>
                <Text style={{ color: c.text, fontSize: 18, fontWeight: '600' }}>{label}</Text>
                <Pressable accessibilityLabel="Close" accessibilityRole="button" onPress={close} style={s.close}>
                  <Feather name="x" color={c.textSecondary} size={19} />
                </Pressable>
              </View>
              <Input
                accessibilityLabel="Search models"
                autoFocus={Platform.OS === 'web'}
                value={query}
                onChangeText={search}
                placeholder="Search models or providers"
                style={{ marginHorizontal: 8, marginBottom: 10 }}
              />
              <FlatList
                keyboardShouldPersistTaps="handled"
                data={q ? options.filter((o) => `${o.label} ${o.model} ${o.provider}`.toLowerCase().includes(q)) : options}
                keyExtractor={(o) => o.value}
                ListEmptyComponent={
                  <Text style={{ textAlign: 'center', padding: 24, color: c.textSecondary }}>
                    {options.length ? 'No matching models' : 'Add a model in Settings → Providers.'}
                  </Text>
                }
                renderItem={({ item }) => (
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ checked: item.value === value }}
                    onPress={() => {
                      onChange(item.value);
                      close();
                    }}
                    style={({ pressed }) => [
                      s.option,
                      {
                        backgroundColor: pressed
                          ? c.popoverHover
                          : item.value === value
                            ? c.accentText + '14'
                            : 'transparent',
                      },
                    ]}
                  >
                    <ModelLabel item={item} />
                    {item.value === value && <Feather name="check" size={18} color={c.link} />}
                  </Pressable>
                )}
              />
            </View>
          </KeyboardAvoidingView>
        </Modal>
      )}
    </>
  );
}
const s = StyleSheet.create({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 15,
    paddingVertical: 12,
    minHeight: 62,
    borderWidth: 1,
    borderRadius: 14,
  },
  name: { fontSize: 15, fontWeight: '500' },
  backdrop: { flex: 1, padding: 15, justifyContent: 'center', alignItems: 'center' },
  sheet: { width: '100%', maxWidth: 460, maxHeight: '82%', padding: 12, borderRadius: 22, borderWidth: 1 },
  header: { flexDirection: 'row', paddingLeft: 9, justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  close: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  option: { flexDirection: 'row', alignItems: 'center', gap: 13, padding: 13, borderRadius: 12 },
});
