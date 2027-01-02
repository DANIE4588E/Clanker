import Feather from '@expo/vector-icons/Feather';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardStickyView } from 'react-native-keyboard-controller';
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { floatingGap } from '@/lib/layout';
import { FOLD } from '@/lib/motion';
import { useTheme } from '@/lib/theme';
import { GlassFill, liquidGlass } from './Glass';

const HEIGHT = 48;
const PAD = 5;
const BUTTONS_WIDTH = HEIGHT * 2 + PAD * 2;
const LEFT = 18;
const RIGHT = 6;
// Between the bar and the keyboard.
const KEYBOARD_GAP = 8;

type Props = {
  /** The sidebar's width, which the search field stretches across. */
  width: number;
  query: string;
  onQuery: (query: string) => void;
  /** Goes up when something else asks for the search, which opens once the sidebar is in. */
  searchAsked: number;
  onNew: () => void;
  onSettings: () => void;
};

/** An iPhone sidebar's controls, floating over the foot of its list. The two buttons' glass stretches into the search field. */
export function SidebarBar({ width, query, onQuery, searchAsked, onNew, onSettings }: Props) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const gap = floatingGap(insets.bottom);
  const full = width - LEFT - RIGHT;
  const [searching, setSearching] = useState(false);
  // The field stays until the glass has drawn back in.
  const [field, setField] = useState(false);
  if (searching && !field) setField(true);
  const input = useRef<ComponentRef<typeof TextInput>>(null);

  const answered = useRef(searchAsked);
  useEffect(() => {
    if (answered.current === searchAsked) return;
    answered.current = searchAsked;
    const timer = setTimeout(() => setSearching(true), 300);
    return () => clearTimeout(timer);
  }, [searchAsked]);

  const open = useSharedValue(0);
  useEffect(() => {
    open.set(
      withTiming(searching ? 1 : 0, FOLD, (finished) => {
        'worklet';
        if (finished && !searching) scheduleOnRN(setField, false);
      })
    );
  }, [searching, open]);

  const glass = useAnimatedStyle(() => ({ width: interpolate(open.value, [0, 1], [BUTTONS_WIDTH, full]) }), [full]);
  const buttons = useAnimatedStyle(() => ({ opacity: Math.max(0, 1 - open.value * 2) }));
  const search = useAnimatedStyle(() => ({ opacity: Math.max(0, open.value * 2 - 1) }));
  const newChat = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - open.value * 2),
    transform: [{ scale: 1 - open.value * 0.1 }],
  }));

  const close = () => {
    input.current?.blur();
    onQuery('');
    setSearching(false);
  };

  return (
    <KeyboardStickyView pointerEvents="box-none" offset={{ opened: gap - KEYBOARD_GAP }} style={[styles.bar, { bottom: gap }]}>
      <Animated.View pointerEvents={searching ? 'none' : 'auto'} accessibilityElementsHidden={searching} style={newChat}>
        <Pressable
          onPress={onNew}
          accessibilityRole="button"
          accessibilityLabel="New chat"
          style={({ pressed }) => [styles.new, { backgroundColor: colors.accent }, pressed && { opacity: 0.7 }]}
        >
          <Feather name="edit" size={20} color={colors.accentFg} />
          <Text style={[styles.newText, { color: colors.accentFg }]}>New</Text>
        </Pressable>
      </Animated.View>

      <Animated.View style={[styles.glass, !liquidGlass && { backgroundColor: colors.surface }, glass]}>
        <GlassFill radius={HEIGHT / 2} />
        {/* Both are laid out at their own width against the right edge, so nothing reflows as the glass stretches. */}
        <View style={styles.clip}>
          <Animated.View pointerEvents={searching ? 'none' : 'auto'} accessibilityElementsHidden={searching} style={[styles.buttons, buttons]}>
            <Pressable onPress={() => setSearching(true)} accessibilityRole="button" accessibilityLabel="Search chats" style={({ pressed }) => [styles.button, pressed && { opacity: 0.5 }]}>
              <Feather name="search" size={21} color={colors.text} />
            </Pressable>
            <Pressable onPress={onSettings} accessibilityRole="button" accessibilityLabel="Settings" style={({ pressed }) => [styles.button, pressed && { opacity: 0.5 }]}>
              <Feather name="settings" size={21} color={colors.text} />
            </Pressable>
          </Animated.View>
          {field && (
            <Animated.View pointerEvents={searching ? 'auto' : 'none'} style={[styles.field, { width: full }, search]}>
              <Feather name="search" size={19} color={colors.textSecondary} />
              <TextInput
                ref={input}
                value={query}
                onChangeText={onQuery}
                autoFocus
                placeholder="Search chats"
                placeholderTextColor={colors.textSecondary}
                returnKeyType="search"
                autoCorrect={false}
                style={[styles.input, { color: colors.text }]}
              />
              <Pressable onPress={close} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close search">
                <Feather name="x" size={19} color={colors.text} />
              </Pressable>
            </Animated.View>
          )}
        </View>
      </Animated.View>
    </KeyboardStickyView>
  );
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: LEFT, right: RIGHT, height: HEIGHT, flexDirection: 'row', alignItems: 'center' },
  new: { height: HEIGHT, borderRadius: HEIGHT / 2, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 20 },
  newText: { fontSize: 16, fontWeight: '600' },
  glass: { position: 'absolute', right: 0, top: 0, height: HEIGHT, borderRadius: HEIGHT / 2 },
  clip: { ...StyleSheet.absoluteFill, borderRadius: HEIGHT / 2, overflow: 'hidden' },
  buttons: { position: 'absolute', right: 0, top: 0, width: BUTTONS_WIDTH, height: HEIGHT, flexDirection: 'row', paddingHorizontal: PAD },
  button: { width: HEIGHT, height: HEIGHT, alignItems: 'center', justifyContent: 'center' },
  field: { position: 'absolute', right: 0, top: 0, height: HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16 },
  input: { flex: 1, fontSize: 17, paddingVertical: 0 },
});
