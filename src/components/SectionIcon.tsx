import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useTheme } from '@/lib/theme';
import { useFlowNotices } from '@/lib/workflows/asks';
import { SECTIONS, type FeatureId, type TabId } from '@/lib/sections';
import { AgentBadge } from './AgentCards';
import { ClankerMark } from './ClankerMark';
import { decorativeSvg } from './decorativeSvg';
import { LineIcon } from './LineIcon';

/** Four dots, as other apps mark the page that holds the rest. */
function MoreMark({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }} {...decorativeSvg}>
      {[6.6, 17.4].flatMap((cx) => [6.6, 17.4].map((cy) => <Circle key={`${cx}:${cy}`} cx={cx} cy={cy} r={4.3} fill={color} />))}
    </Svg>
  );
}

/** A section's line icon, for the sidebar and the tab bar. */
export function SectionIcon({ id, size, color }: { id: TabId; size: number; color: string }) {
  if (id === 'more') return <MoreMark size={size} color={color} />;
  if (id === 'agent') return <ClankerMark size={size} color={color} />;
  return <LineIcon name={SECTIONS[id].icon!} size={size} color={color} />;
}

/** Its icon in colour, for the More page. */
export function SectionTileIcon({ id, size }: { id: FeatureId; size: number }) {
  const { tile, tint } = SECTIONS[id];
  return tile ? <MaterialCommunityIcons name={tile} size={size} color={tint} /> : <ClankerMark size={size} color={tint} />;
}

/** The two-bar glyph of the button that opens the sidebar. */
export function MenuBars({ color }: { color: string }) {
  return (
    <View style={{ width: 20 }}>
      <View style={[styles.bar, { width: 20, backgroundColor: color }]} />
      <View style={[styles.bar, { width: 13, backgroundColor: color, marginTop: 5 }]} />
    </View>
  );
}

/** How many workflow questions and unseen failures wait for the user. */
function WorkflowsBadge() {
  const { colors } = useTheme();
  const count = useFlowNotices().length;
  if (!count) return null;
  return (
    <View accessibilityLabel={`${count} need${count === 1 ? 's' : ''} your attention`} style={[styles.badge, { backgroundColor: colors.accent }]}>
      <Text style={[styles.badgeText, { color: colors.accentFg }]}>{count}</Text>
    </View>
  );
}

/**
 * What waits for the user in a section. More carries the badges of the sections that are only there
 * (`hidden`), so tucking one away doesn't hide that it needs something.
 */
export function SectionBadge({ id, hidden = [] }: { id: TabId; hidden?: readonly TabId[] }) {
  if (id === 'agent') return <AgentBadge />;
  if (id === 'workflows') return <WorkflowsBadge />;
  if (id !== 'more') return null;
  return (
    <>
      {hidden.includes('agent') && <AgentBadge />}
      {hidden.includes('workflows') && <WorkflowsBadge />}
    </>
  );
}

const styles = StyleSheet.create({
  bar: { height: 2, borderRadius: 1 },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, marginLeft: 'auto', alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 11, fontWeight: '700' },
});
