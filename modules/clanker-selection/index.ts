import { requireNativeView, requireOptionalNativeModule, type NativeModule } from 'expo';
import type { ReactNode } from 'react';
import { Platform, type StyleProp, type ViewStyle } from 'react-native';

/** Where the picked text goes: the chat's box, or the side chat's. Builds before the side chat's item send no target. */
export type AskTarget = 'chat' | 'side';

type Events = { onAsk: (event: { text: string; target?: AskTarget }) => void };

declare class ClankerSelectionModule extends NativeModule<Events> {
  /** Missing in builds made before "Ask in side chat" was added to the toolbar. */
  setSideChat?(on: boolean): void;
}

const ClankerSelection = requireOptionalNativeModule<ClankerSelectionModule>('ClankerSelection');

/**
 * Text inside is selected as one stretch, across paragraphs and blocks, with "Ask Clanker" (and,
 * where the screen has a side chat, "Ask in side chat") on its toolbar. `side` marks the side
 * chat's own text, where that item reads "Ask again here". The text views inside must not be
 * selectable themselves. Null on iOS and in builds made before this module was added.
 */
export const SelectionScope = ClankerSelection
  ? requireNativeView<{ children: ReactNode; style?: StyleProp<ViewStyle>; side?: boolean }>('ClankerSelection')
  : null;

/** The nativeID that leaves a view (a label, a button) and everything in it out of selections. */
export const SKIP_SELECTION = 'clanker-selection-skip';

/** Calls back with the text the user picks "Ask Clanker" or "Ask in side chat" for; returns the unsubscribe. */
export function addAskListener(listener: (text: string, target: AskTarget) => void) {
  const subscription = ClankerSelection?.addListener('onAsk', (e) => listener(e.text, e.target ?? 'chat'));
  return () => subscription?.remove();
}

/** Shows or hides "Ask in side chat" on the toolbar, for whether the screen has a side chat to ask in. */
export function setSideChatAvailable(on: boolean) {
  ClankerSelection?.setSideChat?.(on);
}

if (__DEV__ && Platform.OS === 'android' && !SelectionScope) {
  console.warn('ClankerSelection is missing from this build, so chat text selects a paragraph at a time with no Ask Clanker. Rebuild the app (npx expo run:android).');
}
