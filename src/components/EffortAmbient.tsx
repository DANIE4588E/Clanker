import { useEffect, useId, useMemo } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { Defs, Ellipse, RadialGradient, Svg, Stop } from 'react-native-svg';
import { SHOOT_ANGLE, StarShape, type StarKind } from '@/components/EffortSky';
import { EFFORT_AMBIENT, type EffortAmbientPalette } from '@/lib/effortTheme';
import { useTheme } from '@/lib/theme';
import { useSettings } from '@/store/settings';

/**
 * selector: the full-screen wash over the mobile effort sheet, with the chat still visible
 *   underneath.
 * sheet: the solid base behind the mobile slider.
 * card: the opaque backdrop of a desktop effort popover.
 * page: the quiet, persistent glow behind the chat while max effort is active.
 */
export type AmbientVariant = 'selector' | 'sheet' | 'card' | 'page';

type Props = {
  /** Lit; stays dark whatever this says while special effects are off in Settings → Appearance. */
  active: boolean;
  variant: AmbientVariant;
  style?: StyleProp<ViewStyle>;
};

type Config = {
  stars: number;
  shooters: number;
  drift: number;
  twinkle: number;
  scale: number;
  seed: number;
  /** Where stars and streaks start, as a fraction of the height from the top. */
  top: number;
};

const CONFIG: Record<AmbientVariant, Config> = {
  // The selector keeps its sky to the lower half, so the chat above it stays readable.
  selector: { stars: 14, shooters: 2, drift: 0.03, twinkle: 1.6, scale: 1, seed: 31, top: 0.42 },
  // The slider draws its own sky, so the sheet base only carries the glow clouds.
  sheet: { stars: 0, shooters: 0, drift: 0, twinkle: 1, scale: 1, seed: 7, top: 0.05 },
  card: { stars: 12, shooters: 2, drift: 0.04, twinkle: 2.2, scale: 0.72, seed: 47, top: 0.05 },
  page: { stars: 11, shooters: 1, drift: 0.004, twinkle: 0.9, scale: 0.82, seed: 59, top: 0.05 },
};

type Glow = { cx: number; cy: number; rx: number; ry: number; color: 0 | 1 | 2; opacity: number };

// Positions in a 0–100 box; the SVG stretches to fill whatever it is laid over.
const GLOWS: Record<AmbientVariant, Glow[]> = {
  // Faint over the header and chat, gathering toward the slider at the bottom.
  selector: [
    { cx: 84, cy: 6, rx: 58, ry: 30, color: 0, opacity: 0.1 },
    { cx: 8, cy: 86, rx: 56, ry: 34, color: 1, opacity: 0.26 },
    { cx: 52, cy: 100, rx: 66, ry: 34, color: 2, opacity: 0.38 },
  ],
  sheet: [
    { cx: 12, cy: 92, rx: 62, ry: 86, color: 0, opacity: 0.32 },
    { cx: 92, cy: 28, rx: 42, ry: 62, color: 1, opacity: 0.24 },
    { cx: 58, cy: 104, rx: 64, ry: 56, color: 2, opacity: 0.28 },
  ],
  card: [
    { cx: 14, cy: 88, rx: 60, ry: 88, color: 0, opacity: 0.34 },
    { cx: 90, cy: 25, rx: 42, ry: 64, color: 1, opacity: 0.26 },
    { cx: 56, cy: 104, rx: 64, ry: 52, color: 2, opacity: 0.3 },
  ],
  page: [
    { cx: 4, cy: 0, rx: 58, ry: 26, color: 0, opacity: 0.12 },
    { cx: 100, cy: 14, rx: 48, ry: 24, color: 2, opacity: 0.1 },
    { cx: 50, cy: 106, rx: 78, ry: 32, color: 1, opacity: 0.16 },
  ],
};

/** `x` wrapped into [0, 1). */
function wrap(x: number) {
  'worklet';
  return x - Math.floor(x);
}

/** `#RRGGBB` as an rgba() string, for gradient stops. */
function withAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

type SkyStar = {
  x: number;
  y: number;
  size: number;
  depth: number;
  alpha: number;
  phase: number;
  speed: number;
  spin: number;
  kind: StarKind;
};

function makeStars(cfg: Config): SkyStar[] {
  const rand = rng(cfg.seed);
  const stars: SkyStar[] = [];
  for (let i = 0; i < cfg.stars; i++) {
    const kind: StarKind = rand() < 0.68 ? 'sparkle' : 'star';
    const depth = 0.55 + rand() * 0.75;
    const base = kind === 'sparkle' ? 4.5 + rand() * 6 : 5.5 + rand() * 5;
    stars.push({
      x: rand(),
      y: cfg.top + rand() * (0.93 - cfg.top),
      size: base * cfg.scale * (0.75 + depth * 0.25),
      depth,
      alpha: 0.45 + rand() * 0.55,
      phase: rand() * Math.PI * 2,
      speed: 0.9 + rand() * 2.2,
      spin: kind === 'star' ? rand() * 50 - 25 : rand() * 20 - 10,
      kind,
    });
  }
  return stars;
}

type Shooter = { y: number; phase: number; period: number; flight: number; length: number; head: number };

function makeShooters(variant: AmbientVariant): Shooter[] {
  const cfg = CONFIG[variant];
  if (!cfg.shooters) return [];
  const rand = rng(cfg.seed + 13);
  const page = variant === 'page';
  const card = variant === 'card';
  const shooters: Shooter[] = [];
  for (let i = 0; i < cfg.shooters; i++) {
    shooters.push({
      y: Math.max(0.12, cfg.top) + rand() * (page ? 0.5 : variant === 'selector' ? 0.3 : 0.58),
      phase: rand(),
      period: page ? 7 + rand() * 3 : card ? 2.6 + rand() * 1.6 : 2.8 + rand() * 1.8,
      flight: page ? 0.9 + rand() * 0.3 : card ? 0.65 + rand() * 0.2 : 0.75 + rand() * 0.25,
      length: (card ? 24 + rand() * 14 : 34 + rand() * 22) * (page ? 0.9 : 1),
      head: card ? 4 + rand() * 2 : page ? 4 + rand() * 1.5 : 5 + rand() * 2.5,
    });
  }
  return shooters;
}

/**
 * A glowing starfield backdrop that fades in when `active`. It only runs its clock while
 * active, so idle pages cost nothing, and reduced motion keeps the glow and still stars.
 */
export function EffortAmbient({ active: lit, variant, style }: Props) {
  const effects = useSettings((s) => s.specialEffects);
  const active = lit && effects;
  const { scheme } = useTheme();
  const palette = EFFORT_AMBIENT[scheme];
  const reduceMotion = useReducedMotion();
  const cfg = CONFIG[variant];
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const stars = useMemo(() => makeStars(cfg), [cfg]);
  const shooters = useMemo(() => makeShooters(variant), [variant]);
  const width = useSharedValue(0);
  const height = useSharedValue(0);
  const time = useSharedValue(0);
  const progress = useSharedValue(active ? 1 : 0);

  useEffect(() => {
    progress.set(withTiming(active ? 1 : 0, { duration: active ? 340 : 180, easing: Easing.out(Easing.cubic) }));
    // progress is stable; the timing only reruns when activity flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // One clock drives every star and streak on the UI thread.
  const clock = useFrameCallback((frame) => {
    const dt = Math.min(frame.timeSincePreviousFrame ?? 16, 64) / 1000;
    time.set(time.value + dt);
  }, false);
  useEffect(() => {
    const moving = active && !reduceMotion && (cfg.stars > 0 || cfg.shooters > 0);
    clock.setActive(moving);
    return () => clock.setActive(false);
    // clock is a fresh object each render but drives the same callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, reduceMotion, cfg]);

  const fadeStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  // The sheet fades from transparent at its top into solid base, so its top seam with the
  // veil never shows while it fades in. The desktop card covers an opaque popover, so it is
  // solid all the way down.
  const background =
    variant === 'card'
      ? { backgroundColor: palette.sheet }
      : {
          backgroundImage: `linear-gradient(180deg, ${
            variant === 'sheet'
              ? `${withAlpha(palette.sheet, 0)} 0%, ${withAlpha(palette.sheet, 0)} 22%, ${withAlpha(palette.sheet, 0.9)} 50%, ${palette.sheet} 64%`
              : variant === 'selector'
                ? `${palette.selectorWash[0]} 0%, ${palette.selectorWash[1]} 55%, ${palette.selectorWash[2]} 100%`
                : `${palette.pageWash[0]} 0%, ${palette.pageWash[1]} 100%`
          })`,
        };
  const glowFactor = (scheme === 'dark' ? 1.15 : variant === 'page' ? 0.9 : 1) * (variant === 'page' ? 0.9 : 1);

  return (
    <Animated.View
      pointerEvents="none"
      onLayout={(e) => {
        width.set(e.nativeEvent.layout.width);
        height.set(e.nativeEvent.layout.height);
      }}
      style={[StyleSheet.absoluteFill, styles.root, background, fadeStyle, style]}
    >
      <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
        <Defs>
          {GLOWS[variant].map((g, i) => (
            <RadialGradient key={i} id={`${uid}g${i}`} cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={palette.glows[g.color]} stopOpacity={Math.min(g.opacity * glowFactor, 0.75)} />
              <Stop offset="0.55" stopColor={palette.glows[g.color]} stopOpacity={Math.min(g.opacity * glowFactor * 0.5, 0.5)} />
              <Stop offset="1" stopColor={palette.glows[g.color]} stopOpacity={0} />
            </RadialGradient>
          ))}
        </Defs>
        {GLOWS[variant].map((g, i) => (
          <Ellipse key={i} cx={g.cx} cy={g.cy} rx={g.rx} ry={g.ry} fill={`url(#${uid}g${i})`} />
        ))}
      </Svg>

      {stars.map((star, i) => (
        <SkyStarView key={i} star={star} time={time} width={width} drift={cfg.drift} twinkle={cfg.twinkle} palette={palette} />
      ))}
      {!reduceMotion &&
        shooters.map((shooter, i) => (
          <ShooterView key={i} shooter={shooter} time={time} width={width} height={height} palette={palette} slow={variant === 'page'} />
        ))}
    </Animated.View>
  );
}

function SkyStarView({
  star,
  time,
  width,
  drift,
  twinkle,
  palette,
}: {
  star: SkyStar;
  time: SharedValue<number>;
  width: SharedValue<number>;
  drift: number;
  twinkle: number;
  palette: EffortAmbientPalette;
}) {
  const style = useAnimatedStyle(() => {
    const t = time.value;
    const x = wrap(star.x - t * drift * star.depth);
    const pulse = 0.5 + 0.5 * Math.sin(t * star.speed * twinkle + star.phase);
    return {
      opacity: star.alpha * (0.35 + 0.65 * pulse),
      transform: [{ translateX: x * width.value - star.size / 2 }, { scale: 0.72 + 0.32 * pulse }],
    };
  });
  return (
    <Animated.View
      style={[{ position: 'absolute', left: 0, top: `${star.y * 100}%`, width: star.size, height: star.size }, style]}
    >
      <View style={{ transform: [{ rotate: `${star.spin}deg` }] }}>
        <StarShape kind={star.kind} size={star.size} color={star.kind === 'star' ? palette.starDim : palette.star} />
      </View>
    </Animated.View>
  );
}

/** A streak that periodically crosses the sky from right to left, head leading and tail trailing. */
function ShooterView({
  shooter: s,
  time,
  width,
  height,
  palette,
  slow,
}: {
  shooter: Shooter;
  time: SharedValue<number>;
  width: SharedValue<number>;
  height: SharedValue<number>;
  palette: EffortAmbientPalette;
  slow: boolean;
}) {
  const style = useAnimatedStyle(() => {
    let t = (time.value + s.phase * s.period) % s.period;
    if (t < 0) t += s.period;
    const p = t / s.flight;
    if (p >= 1) return { opacity: 0 };
    const fade = p < 0.16 ? p / 0.16 : 1 - (p - 0.16) / 0.84;
    return {
      opacity: Math.min(Math.max(fade, 0), 1) * (slow ? 0.65 : 0.95),
      transform: [
        { translateX: width.value * (1.06 - p * 1.18) },
        { translateY: height.value * (s.y + p * 0.1) },
        { rotate: `${SHOOT_ANGLE}deg` },
      ],
    };
  });
  return (
    <Animated.View
      style={[{ position: 'absolute', left: 0, top: 0, width: s.length + s.head, height: s.head, flexDirection: 'row', alignItems: 'center' }, style]}
    >
      <StarShape kind="sparkle" size={s.head} color={palette.streakHead} />
      <View
        style={{
          width: s.length,
          height: 2,
          marginLeft: -1,
          borderRadius: 1,
          backgroundImage: `linear-gradient(90deg, ${palette.streakHead} 0%, ${palette.streakTail} 35%, rgba(255,255,255,0) 100%)`,
        }}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { overflow: 'hidden' },
});
