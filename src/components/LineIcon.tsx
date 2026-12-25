import Feather from '@expo/vector-icons/Feather';
import Svg, { Path } from 'react-native-svg';
import { decorativeSvg } from './decorativeSvg';

/** Icons Feather lacks, on its 24-unit grid and drawn with its 2-unit round stroke. */
const DRAWN = {
  /** Lucide's plug (ISC licence): two prongs, the body and its cord. */
  plug: 'M9 8V2 M15 8V2 M12 22v-5 M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z',
  /** A chart of one box branching into three, the outline of the More page's Workflows icon. */
  sitemap: 'M9.5 3h5v5h-5z M2 17h4v4H2z M10 17h4v4h-4z M18 17h4v4h-4z M4 17v-3a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v3 M12 8v9',
  /** A picture with another behind it, the outline of the More page's Library icon. */
  images:
    'M18 22H4a2 2 0 0 1-2-2V6 M8 2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z' +
    ' M7 17l4-5 3 3.5 3-4 4.5 5.5',
} as const;

/** A Feather icon, or one of the few drawn here to match. */
export type LineIconName = keyof typeof Feather.glyphMap | keyof typeof DRAWN;

const isDrawn = (name: LineIconName): name is keyof typeof DRAWN => name in DRAWN;

export function LineIcon({ name, size, color }: { name: LineIconName; size: number; color: string }) {
  if (!isDrawn(name)) return <Feather name={name} size={size} color={color} />;
  return (
    // flexShrink 0: a long label beside it would squeeze the <svg> on web (see ClankerMark).
    <Svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }} {...decorativeSvg}>
      <Path d={DRAWN[name]} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}
