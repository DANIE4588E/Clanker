import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { decorativeSvg } from './decorativeSvg';
import { useTheme } from '@/lib/theme';

/**
 * Clanker's own mark: the app icon's head (assets/icon.png) as one monochrome shape, so the
 * always-on Agent can wear it in lists that otherwise carry Feather line icons.
 *
 * Traced from the icon at 1024px (head 555x431 with a 135 corner, ear pods, the antenna and its
 * ball, and the visor eyes, sweat drop and frown) and scaled into a 24-unit box like the Feather
 * icons it sits beside. The face parts are cut out of the head with an even-odd fill instead of
 * painted in a background colour, so they show through to whatever the row is on, hover included.
 */
const HEAD =
  'M 8.65 8.45 L 15.33 8.45 A 3.16 3.16 0 0 1 18.49 11.61 L 18.49 15.39 A 3.16 3.16 0 0 1 15.33 18.55' +
  ' L 8.65 18.55 A 3.16 3.16 0 0 1 5.48 15.39 L 5.48 11.61 A 3.16 3.16 0 0 1 8.65 8.45 Z';
const FACE =
  // Eyes: a circle cut by a slanted top edge, the icon's squint.
  'M 7.80 13.07 L 10.34 12.34 A 1.43 1.43 0 1 1 7.80 13.07 Z' +
  ' M 13.64 12.34 L 16.17 13.07 A 1.43 1.43 0 1 1 13.64 12.34 Z' +
  // The sweat drop.
  ' M 7.88 14.54 Q 8.20 15.08 8.38 15.55 A 0.53 0.53 0 0 1 7.32 15.55 Q 7.55 15.08 7.88 14.54 Z' +
  // The frown, as a round-capped arc outline so its thickness stays even.
  ' M 9.71 16.78 A 3.79 3.79 0 0 1 14.27 16.78 A 0.42 0.42 0 0 1 13.76 17.46' +
  ' A 2.94 2.94 0 0 0 10.22 17.46 A 0.42 0.42 0 0 1 9.71 16.78 Z';
const ANTENNA = 'M 11.99 8.8 L 11.99 6.8 A 1.83 1.83 0 0 1 15.5 7.51';
const ANTENNA_WIDTH = 0.87;
/** Cropped to the drawing, so it fills its box about as much as the Feather icons fill theirs. */
const VIEW_BOX = '3.61 3.17 16.75 16.75';
const BALL = { cx: 15.5, cy: 7.51, r: 0.94 };
const EARS = [
  { x: 4.31, y: 11.75, width: 1.83, height: 3.7, rx: 0.8 },
  { x: 18.09, y: 11.75, width: 1.57, height: 3.7, rx: 0.8 },
];

/** `color` defaults to the theme's text colour, so it reads on either palette. */
export function ClankerMark({ size, color }: { size: number; color?: string }) {
  const { colors } = useTheme();
  const ink = color ?? colors.text;
  return (
    // flexShrink 0: on web a DOM <svg> in a flex row shrinks by default, so a long label beside it
    // squeezes the mark below its size (the same trap as BrandIcon).
    <Svg width={size} height={size} viewBox={VIEW_BOX} style={{ flexShrink: 0 }} {...decorativeSvg}>
      {EARS.map((ear) => (
        <Rect key={ear.x} {...ear} fill={ink} />
      ))}
      {/* Under the head, so where the two meet stays one solid shape. */}
      <Path d={ANTENNA} stroke={ink} strokeWidth={ANTENNA_WIDTH} fill="none" strokeLinecap="round" />
      <Circle {...BALL} fill={ink} />
      <Path d={`${HEAD} ${FACE}`} fill={ink} fillRule="evenodd" clipRule="evenodd" />
    </Svg>
  );
}
