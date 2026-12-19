import { useId } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Defs, LinearGradient, Rect, Stop, Svg } from 'react-native-svg';
import { useTheme } from '@/lib/theme';

// Eased opacity ramp (0 → 1); a linear one shows a visible edge where it meets solid colour.
const EASE = [0, 0.06, 0.2, 0.42, 0.66, 0.86, 1];

type Props = {
  // The edge that is fully background-coloured; the fade runs out toward the other one.
  solid: 'top' | 'bottom';
  /** The solid colour, when not the usual page background. */
  color?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * The same fades as a CSS mask (web only): content shows fully in the middle and fades out over
 * `top` px at the top and `bottom` px at the bottom, exactly where EdgeFades of those heights
 * would paint over it. Unlike painted fades it leaves whatever is behind the content showing,
 * such as the max-effort glow.
 */
export function edgeFadeMask(top: number, bottom: number) {
  const last = EASE.length - 1;
  const stops = [
    ...EASE.map((_, i) => `rgba(0,0,0,${1 - EASE[last - i]}) ${Math.round((i / last) * top)}px`),
    ...EASE.map((o, i) => `rgba(0,0,0,${1 - o}) calc(100% - ${Math.round(((last - i) / last) * bottom)}px)`),
  ];
  return `linear-gradient(180deg, ${stops.join(', ')})`;
}

// A wash of the background colour that fades content scrolling underneath it, as ChatGPT
// does under its header and composer.
export function EdgeFade({ solid, color, style }: Props) {
  const { colors } = useTheme();
  const stop = color ?? colors.background;
  const id = `fade${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  // Stops must run in ascending offset order, so a solid top walks the ramp backwards.
  const ramp = solid === 'bottom' ? EASE : [...EASE].reverse();
  const last = ramp.length - 1;

  return (
    <View pointerEvents="none" style={style}>
      {/* Keyed by the gradient id: an Svg whose id changed under it (a hot reload, a new sibling
          shifting useId) can keep painting with a stale fill and draw nothing on Android. */}
      <Svg key={id} width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            {ramp.map((o, i) => (
              <Stop key={i} offset={i / last} stopColor={stop} stopOpacity={o} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}
