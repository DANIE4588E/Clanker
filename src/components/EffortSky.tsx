import { Svg, Path } from 'react-native-svg';

export type StarKind = 'sparkle' | 'star';

// Both drawn in a 24-unit box so any size stays crisp and identical across platforms.
const PATHS: Record<StarKind, string> = {
  // A four-point sparkle with concave sides: reads as a star even at 4–5px.
  sparkle: 'M12 0C12.7 7.3 16.7 11.3 24 12C16.7 12.7 12.7 16.7 12 24C11.3 16.7 7.3 12.7 0 12C7.3 11.3 11.3 7.3 12 0Z',
  star: 'M12 1L14.7 8.28L22.46 8.6L16.37 13.42L18.47 20.9L12 16.6L5.53 20.9L7.63 13.42L1.54 8.6L9.3 8.28Z',
};

/** One star of the effort sky, in the given colour. Size is its bounding box in pixels. */
export function StarShape({ kind, size, color, opacity = 1 }: { kind: StarKind; size: number; color: string; opacity?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={PATHS[kind]} fill={color} fillOpacity={opacity} />
    </Svg>
  );
}

/** The angle, in degrees, that a shooting star's tail trails behind its head. */
export const SHOOT_ANGLE = -24;
