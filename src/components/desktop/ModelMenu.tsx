import Feather from '@expo/vector-icons/Feather';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ScrollViewInstance } from 'react-native';
import Animated, { Easing, Extrapolation, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { BrandIcon } from '@/components/BrandIcon';
import { ComposerPopover } from '@/components/ComposerPopover';
import { EffortAmbient } from '@/components/EffortAmbient';
import { EffortSlider } from '@/components/EffortSlider';
import { useModelSections, type Choice } from '@/components/ModelPicker';
import { useChoiceKeys } from '@/components/useChoiceKeys';
import type { EffortTier } from '@/lib/effortTheme';
import { friendlyModelName } from '@/lib/modelNames';
import { useSettings } from '@/store/settings';
import { popupRadius, useTheme } from '@/lib/theme';

const WIDTH = 280;
const LIST_MAX = 380;
/** What the card needs besides the list: its title, the row under the list and a gap from the window's edge. */
const AROUND_LIST = 104;
// Switching between the effort card and the model list: the card's height eases from one to the
// other while the effort card slides out to the left and the list in from the right (and back).
const MORPH = { duration: 300, easing: Easing.bezier(0.23, 1, 0.32, 1) };
const SLIDE = 32;

type HoverState = { pressed: boolean; hovered?: boolean };

export type MenuEffort = {
  levels: string[];
  level: string;
  /** What reset puts it back to. */
  defaultLevel?: string;
  onChange: (level: string) => void;
};

type Props = {
  visible: boolean;
  /** What it opens on: the effort level, or straight on the models (for /model). */
  start?: 'effort' | 'models';
  /** Distance from the right of the window to the button's right edge, which the card lines up with. */
  right: number;
  /** The card drops down from here (room below the button) ... */
  top?: number;
  /** ... or pops up from here (the composer at the foot of a chat). */
  bottom?: number;
  maxWidth?: number;
  conversationId: string | null;
  /** Lists this computer's models even for a remote chat (its side chat answers with one). */
  local?: boolean;
  /** The model's name, as the button shows it. */
  modelTitle: string;
  /**
   * Set when the chat's turns run on an Orchestrator rather than on `modelTitle` alone (which is the
   * pair's name): its two models, so the card says which models the turns pass between and what's
   * missing when one of them is gone. The slider is then the level the planner runs at - the pair's
   * own, or the provider default while the pair sets none.
   */
  orchestrator?: { planner?: string; executor?: string; note?: string };
  effort?: MenuEffort;
  /** Opens the full model sheet: search, backends, subscription accounts. */
  onMore: () => void;
  onClose: () => void;
};

/**
 * The model button's card in a desktop composer, as in ChatGPT's desktop app: the effort level with
 * its slider, and under the level the model, which leads on to the list of models. A model without
 * effort levels opens straight on the list.
 */
export function ModelMenu({ visible, start = 'effort', right, top, bottom, maxWidth, conversationId, local, modelTitle, orchestrator, effort, onMore, onClose }: Props) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  // A short window shortens the list, so the row under it stays in view.
  const listMax = Math.min(LIST_MAX, Math.max(120, height - (top ?? bottom ?? 0) - AROUND_LIST));
  const { sections, remoteLocked, note } = useModelSections(conversationId, '', local);
  // Model ids show tidied, as everywhere else that names a model to the user.
  const friendly = useSettings((s) => s.friendlyModelNames);
  const shown = (model: string) => (friendly ? friendlyModelName(model) || model : model);
  const [view, setView] = useState<'effort' | 'models'>('effort');
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setView(start);
  }
  const showing = effort && view === 'effort' ? 'effort' : 'models';
  const choose = (item: Choice) => {
    item.onPress();
    onClose();
  };
  // The arrows and Enter pick from the list while it shows.
  const items = useMemo(() => sections.flatMap((s) => s.data), [sections]);
  const scroller = useRef<ScrollViewInstance>(null);
  const listBox = useRef<ComponentRef<typeof View>>(null);
  const { marked, rowProps } = useChoiceKeys({ active: visible && showing === 'models', items, onPick: choose, scroller, container: listBox });
  // Where each section's rows begin among them all.
  const starts = sections.map((_, i) => sections.slice(0, i).reduce((n, s) => n + s.data.length, 0));
  const canReset = !!effort?.defaultLevel && effort.level !== effort.defaultLevel;
  // The card takes the night-sky backdrop while the effort view is showing max.
  const [shownTier, setShownTier] = useState<EffortTier>(0);
  if (!visible && shownTier !== 0) setShownTier(0);
  const lit = visible && showing === 'effort' && shownTier === 3;

  // 0 on the effort card, 1 on the list. Both stay laid out, so each one's height is known
  // before the switch and the card can ease between them.
  const reduceMotion = useReducedMotion();
  const target = showing === 'models' ? 1 : 0;
  const progress = useSharedValue(target);
  const effortHeight = useSharedValue(0);
  const listHeight = useSharedValue(0);
  useEffect(() => {
    progress.set(reduceMotion ? target : withTiming(target, MORPH));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  // An opening starts on its card at once, not mid-slide back from where the last one closed.
  useEffect(() => {
    if (visible) progress.set(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const frameStyle = useAnimatedStyle(() => {
    const from = effortHeight.value || listHeight.value;
    const to = listHeight.value || effortHeight.value;
    return from ? { height: interpolate(progress.value, [0, 1], [from, to]) } : {};
  });
  const effortStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.6], [1, 0], Extrapolation.CLAMP),
    transform: [{ translateX: interpolate(progress.value, [0, 1], [0, -SLIDE]) }],
  }));
  const listStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0.4, 1], [0, 1], Extrapolation.CLAMP),
    transform: [{ translateX: interpolate(progress.value, [0, 1], [SLIDE, 0]) }],
  }));

  const list = (
    <View ref={listBox}>
      <View style={styles.listHead}>
        {effort && (
          <Pressable
            onPress={() => setView('effort')}
            accessibilityLabel="Back to effort"
            style={({ pressed, hovered }: HoverState) => [styles.iconButton, (pressed || hovered) && { backgroundColor: colors.surfaceHover }]}
          >
            <Feather name="chevron-left" size={18} color={colors.textTertiary} />
          </Pressable>
        )}
        <Text style={[styles.listTitle, { color: colors.textTertiary }]}>Select model</Text>
      </View>
      <ScrollView ref={scroller} style={{ maxHeight: listMax }} contentContainerStyle={styles.list}>
        {remoteLocked && (
          <Text style={[styles.note, { color: colors.textTertiary }]}>
            This chat stays on the model it started with. Start a new chat to use another.
          </Text>
        )}
        {note && <Text style={[styles.note, { color: colors.textTertiary }]}>{note}</Text>}
        {orchestrator?.note && <Text style={[styles.note, { color: colors.danger }]}>{orchestrator.note}</Text>}
        {sections.map((section, at) => (
          <View key={section.key}>
            {sections.length > 1 && (
              <View style={styles.sectionRow}>
                {section.brand && <BrandIcon brand={section.brand} size={13} />}
                <Text numberOfLines={1} style={[styles.section, { color: colors.textTertiary }]}>
                  {section.title}
                </Text>
              </View>
            )}
            {section.data.map((item, i) => (
              <Pressable
                key={item.key}
                {...rowProps(starts[at] + i)}
                onPress={() => choose(item)}
                accessibilityRole="menuitem"
                accessibilityState={{ selected: item.selected }}
                style={({ pressed }: HoverState) => [styles.row, item.detail && { minHeight: 50 }, (pressed || marked === starts[at] + i) && { backgroundColor: colors.popoverHover }]}
              >
                {item.detail && <Feather name="repeat" color={colors.link} size={16} />}
                {item.brand && <BrandIcon brand={item.brand} size={16} />}
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={[styles.rowText, { color: colors.text }]}>{item.display}</Text>
                  {item.detail && <Text numberOfLines={1} style={{ fontSize: 12, marginTop: 2, color: colors.textSecondary }}>{item.detail}</Text>}
                </View>
                {!!item.from && <Text numberOfLines={1} style={{ fontSize: 12, maxWidth: 80, color: colors.textTertiary }}>{item.from}</Text>}
                {item.selected && <Feather name="check" size={17} color={colors.text} />}
              </Pressable>
            ))}
          </View>
        ))}
      </ScrollView>
      <View style={[styles.footer, { borderTopColor: colors.border }]}>
        <Pressable
          onPress={() => {
            onClose();
            onMore();
          }}
          accessibilityRole="button"
          style={({ pressed, hovered }: HoverState) => [styles.more, (pressed || hovered) && { backgroundColor: colors.popoverHover }]}
        >
          <Text style={[styles.moreText, { color: colors.textSecondary }]}>All models and backends</Text>
          <Feather name="chevron-right" size={15} color={colors.textTertiary} />
        </Pressable>
      </View>
    </View>
  );

  return (
    <ComposerPopover
      visible={visible}
      right={right}
      top={top}
      bottom={bottom}
      width={WIDTH}
      maxWidth={maxWidth}
      flush
      clip
      lit={lit}
      onClose={onClose}
      closeLabel="Close model menu"
    >
      <View>
        <EffortAmbient variant="card" active={lit} />
        {effort ? (
        <Animated.View style={[styles.frame, frameStyle]}>
          <Animated.View
            style={[styles.layer, effortStyle]}
            pointerEvents={showing === 'effort' ? 'auto' : 'none'}
            aria-hidden={showing !== 'effort'}
            onLayout={(e) => effortHeight.set(e.nativeEvent.layout.height)}
          >
            <View style={styles.effort}>
              <EffortSlider
                levels={effort.levels}
                value={effort.level}
                onChange={effort.onChange}
                onTierChange={setShownTier}
                size="compact"
                label={(word, color) => (
                  <View style={styles.effortHead}>
                    {/* Balances the reset button so the titles stay centred. */}
                    <View style={styles.iconButton} />
                    <View style={styles.effortTitles}>
                      <Text style={[styles.level, { color }]}>{word}</Text>
                      <Pressable
                        onPress={() => setView('models')}
                        accessibilityRole="button"
                        accessibilityLabel={`${modelTitle}, choose model`}
                        style={({ pressed, hovered }: HoverState) => [
                          styles.modelLink,
                          (pressed || hovered) && { backgroundColor: colors.surfaceHover },
                        ]}
                      >
                        <Text numberOfLines={1} style={[styles.modelLinkText, { color: colors.textSecondary }]}>
                          {modelTitle}
                        </Text>
                        <Feather name="chevron-right" size={13} color={colors.textSecondary} />
                      </Pressable>
                      {/* An orchestrated chat runs its turns on two models, so the card names both:
                          the planner takes each turn first, and the level above is its own. */}
                      {(orchestrator?.planner || orchestrator?.executor) && (
                        <View style={styles.pair}>
                          {!!orchestrator.planner && (
                            <Text numberOfLines={1} style={[styles.pairRow, { color: colors.textTertiary }]}>
                              Planner · {shown(orchestrator.planner)}
                            </Text>
                          )}
                          {!!orchestrator.executor && (
                            <Text numberOfLines={1} style={[styles.pairRow, { color: colors.textTertiary }]}>
                              Executor · {shown(orchestrator.executor)}
                            </Text>
                          )}
                        </View>
                      )}
                      {orchestrator?.note && <Text style={[styles.pairRow, { color: colors.danger }]}>{orchestrator.note}</Text>}
                    </View>
                    <Pressable
                      onPress={() => effort.defaultLevel && effort.onChange(effort.defaultLevel)}
                      disabled={!canReset}
                      accessibilityLabel="Reset effort"
                      {...({ title: 'Reset effort' } as object)}
                      style={({ pressed, hovered }: HoverState) => [
                        styles.headIcon,
                        styles.iconButton,
                        !canReset && styles.hidden,
                        (pressed || hovered) && { backgroundColor: colors.surfaceHover },
                      ]}
                    >
                      <Feather name="rotate-ccw" size={17} color={colors.textTertiary} />
                    </Pressable>
                  </View>
                )}
              />
            </View>
          </Animated.View>
          <Animated.View
            style={[styles.layer, listStyle]}
            pointerEvents={showing === 'models' ? 'auto' : 'none'}
            aria-hidden={showing !== 'models'}
            onLayout={(e) => listHeight.set(e.nativeEvent.layout.height)}
          >
            {list}
          </Animated.View>
        </Animated.View>
        ) : (
          list
        )}
      </View>
    </ComposerPopover>
  );
}

const styles = StyleSheet.create({
  frame: { overflow: 'hidden' },
  // Each card at its own height, stacked at the top of the frame.
  layer: { position: 'absolute', top: 0, left: 0, right: 0 },
  effort: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 8 },
  effortHead: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 8 },
  headIcon: { marginTop: 0 },
  effortTitles: { flex: 1, alignItems: 'center', gap: 0 },
  level: { fontSize: 16, fontWeight: '600' },
  modelLink: { flexDirection: 'row', alignItems: 'center', gap: 2, maxWidth: '100%', borderRadius: 8, paddingLeft: 8, paddingRight: 4, paddingVertical: 2 },
  modelLinkText: { fontSize: 12.5, fontWeight: '500', flexShrink: 1 },
  // The two models of an Orchestrator, named under it in the effort card.
  pair: { alignItems: 'center', gap: 1, paddingTop: 3 },
  pairRow: { fontSize: 11.5, textAlign: 'center' },
  iconButton: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  hidden: { opacity: 0 },
  listHead: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingTop: 10, paddingBottom: 4, minHeight: 44 },
  listTitle: { fontSize: 14, fontWeight: '500', paddingHorizontal: 8 },
  list: { paddingHorizontal: popupRadius.menuPad, paddingBottom: 6 },
  sectionRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 4 },
  section: { fontSize: 12, fontWeight: '600', flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 34, paddingHorizontal: 10, borderRadius: popupRadius.row },
  rowText: { fontSize: 14 },
  note: { fontSize: 13, lineHeight: 18, paddingHorizontal: 12, paddingVertical: 8 },
  // The footer row, set in from the card's edge and bottom corners like the rows above it.
  footer: { padding: popupRadius.menuPad, borderTopWidth: StyleSheet.hairlineWidth },
  more: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 34,
    paddingHorizontal: 10,
    borderRadius: popupRadius.row,
  },
  moreText: { fontSize: 13.5, fontWeight: '500' },
});
