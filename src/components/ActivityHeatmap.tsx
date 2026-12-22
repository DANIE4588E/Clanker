import Feather from '@expo/vector-icons/Feather';
import { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import * as Haptics from '@/lib/haptics';
import { addDays, compactTokens, startOfDay } from '@/lib/activity';
import { useTheme } from '@/lib/theme';

const GAP = 3;
const LABEL_W = 26;
const RULER_H = 13;
const MAX_CELL = 24;
const LEVELS = 5;

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * One blue, light to dark on light; dim to bright on dark, so the busiest days are the
 * loudest cells in both. Empty days sit one step off the page.
 */
export const HEAT = {
  light: { empty: '#EEEEEE', weekend: '#E2E2E2', levels: ['#B6D5F8', '#6AABF1', '#257DE0', '#1B64BE', '#0E3D7E'] },
  dark: { empty: '#1E1E1E', weekend: '#262626', levels: ['#123A6B', '#1757AC', '#2370CD', '#519CED', '#9DC8F7'] },
};

export function dayLabel(day: number, weekday = true) {
  const d = new Date(day);
  const date = `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return weekday ? `${WEEKDAYS[d.getDay()]}, ${date}` : date;
}

type Props = {
  /** Tokens per local-midnight day. */
  days: Map<number, number>;
  title?: string;
  /** Days to show, ending today, with Monday-first weekday rows. */
  span?: number;
  /** Minimum cell size; cells grow to fill the width, up to 24. */
  cell?: number;
  /** Shows the total over the days shown under the grid. */
  caption?: boolean;
  /** Makes the whole card a button; otherwise each day can be tapped for its numbers. */
  onPress?: () => void;
};

type HeatCell = { day: number; col: number; row: number; tokens: number };

/** The last `span` days, aligned in Monday-first calendar weeks. */
export const ActivityHeatmap = memo(function ActivityHeatmap({
  days,
  title = 'Activity',
  span = 365,
  cell = 7,
  caption,
  onPress,
}: Props) {
  const { scheme, colors } = useTheme();
  const heat = HEAT[scheme];
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<HeatCell | null>(null);
  const grid = useMemo(() => layout(days, span), [days, span]);
  const selection = selected && grid.cells.find((c) => c.day === selected.day);
  const size = Math.min(Math.max((width - LABEL_W - (grid.cols - 1) * GAP) / grid.cols, cell), MAX_CELL);
  const gridW = grid.cols * size + (grid.cols - 1) * GAP;
  const gridH = 7 * size + 6 * GAP;
  const rulerWidth = Math.max(size + 8, 18);
  const radius = Math.min(3, size / 4);

  const colorOf = (tokens: number) => {
    if (!tokens || !grid.max) return heat.empty;
    // Square root, so a few heavy days don't wash every other day out to the lowest shade.
    const level = Math.min(LEVELS, Math.max(1, Math.ceil(LEVELS * Math.sqrt(tokens / grid.max))));
    return heat.levels[level - 1];
  };

  const pick = (x: number, y: number) => {
    const col = Math.floor(x / (size + GAP));
    const row = Math.floor(y / (size + GAP));
    if (col < 0 || col >= grid.cols || row < 0 || row >= 7) return;
    const hit = grid.cells.find((c) => c.col === col && c.row === row);
    if (!hit) return;
    Haptics.selectionAsync();
    setSelected((s) => (s?.day === hit.day ? null : hit));
  };

  const summary = grid.total
    ? `${compactTokens(grid.total)} tokens · ${grid.active} active ${grid.active === 1 ? 'day' : 'days'}`
    : 'No activity yet';
  const footer = selection
    ? `${dayLabel(selection.day)} · ${selection.tokens ? `${selection.tokens.toLocaleString('en-US')} tokens` : 'No activity'}`
    : caption || !onPress
      ? summary
      : '';

  const body = (
    <>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
          {onPress && <Feather name="chevron-right" size={18} color={colors.textTertiary} />}
        </View>
        {!onPress && grid.total > 0 && (
          <View style={styles.streaks}>
            <Streak label="Current streak" value={grid.streak} />
            <Streak label="Longest" value={grid.longest} />
          </View>
        )}
      </View>

      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={styles.body}
        accessible
        accessibilityLabel={`${title}: ${summary} over the last ${span} days`}
      >
        {width > 0 && (
          <View>
            <View style={{ height: RULER_H, paddingLeft: LABEL_W }}>
              <View style={{ width: gridW, height: RULER_H }}>
                {grid.months.map(({ col, month }) => (
                  <Text
                    key={col}
                    style={[
                      styles.monthLabel,
                      {
                        color: colors.textTertiary,
                        width: rulerWidth,
                        left: Math.max(0, Math.min(col * (size + GAP), gridW - rulerWidth)),
                      },
                    ]}
                  >
                    {MONTHS[month]}
                  </Text>
                ))}
              </View>
            </View>
            <View style={styles.weekGrid}>
              <View style={{ width: LABEL_W, height: gridH }}>
                {[0, 2, 4].map((row) => (
                  <View key={row} style={[styles.weekdayLabel, { top: row * (size + GAP), height: size }]}>
                    <Text style={[styles.weekdayText, { color: colors.textTertiary }]}>{WEEKDAYS[row + 1]}</Text>
                  </View>
                ))}
              </View>
              <Pressable onPress={(e) => pick(e.nativeEvent.locationX, e.nativeEvent.locationY)} accessible={false}>
                <Svg width={gridW} height={gridH}>
                  {grid.cells.map((c) => (
                    <Rect
                      key={c.day}
                      x={c.col * (size + GAP)}
                      y={c.row * (size + GAP)}
                      width={size}
                      height={size}
                      rx={radius}
                      fill={c.tokens ? colorOf(c.tokens) : c.row === 5 || c.row === 6 ? heat.weekend : heat.empty}
                    />
                  ))}
                  {selection && (
                    <Rect
                      x={selection.col * (size + GAP) + 0.75}
                      y={selection.row * (size + GAP) + 0.75}
                      width={size - 1.5}
                      height={size - 1.5}
                      rx={Math.max(0, radius - 0.75)}
                      fill="none"
                      stroke={colors.text}
                      strokeWidth={1.5}
                    />
                  )}
                </Svg>
              </Pressable>
            </View>
          </View>
        )}
      </View>

      <View style={styles.footer}>
        <Text numberOfLines={1} style={[styles.caption, { color: selection ? colors.text : colors.textSecondary }]}>
          {footer}
        </Text>
      </View>
    </>
  );

  if (!onPress) return <View style={styles.container}>{body}</View>;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}. ${summary}. Opens usage`}
      style={({ pressed }) => [styles.container, pressed && { opacity: 0.6 }]}
    >
      {body}
    </Pressable>
  );
});

/** Calendar weeks overlapping the `span` days ending today, with totals over only those days. */
function layout(days: Map<number, number>, span: number) {
  const today = startOfDay(Date.now());
  const first = addDays(today, -(span - 1));
  const offset = (new Date(first).getDay() + 6) % 7;
  const gridStart = addDays(first, -offset);
  const cells: HeatCell[] = [];
  const months: { col: number; month: number }[] = [];
  let cols = 0;
  for (let week = gridStart; week <= today; week = addDays(week, 7)) cols++;
  let previousMonth = -1;
  let max = 0;
  let total = 0;
  let active = 0;
  let run = 0;
  let longest = 0;
  for (let col = 0; col < cols; col++) {
    const week = addDays(gridStart, col * 7);
    const month = new Date(Math.max(first, week)).getMonth();
    if (month !== previousMonth && col < cols - 2) months.push({ col, month });
    previousMonth = month;
    for (let row = 0; row < 7; row++) {
      const day = addDays(week, row);
      if (day < first || day > today) continue;
      const tokens = days.get(day) ?? 0;
      max = Math.max(max, tokens);
      total += tokens;
      if (tokens) active++;
      run = tokens ? run + 1 : 0;
      longest = Math.max(longest, run);
      cells.push({ day, col, row, tokens });
    }
  }
  // Today without use yet doesn't break the streak; it just hasn't added to it.
  const streak = run || (cells.length > 1 && !cells[cells.length - 1].tokens ? countBack(cells, cells.length - 2) : 0);
  return { cells, cols, months, total, active, max, streak, longest };
}

function countBack(cells: HeatCell[], from: number) {
  let n = 0;
  for (let i = from; i >= 0 && cells[i].tokens; i--) n++;
  return n;
}

function Streak({ label, value }: { label: string; value: string | number }) {
  const { colors } = useTheme();
  return (
    <View style={styles.streak}>
      <Text style={[styles.streakValue, { color: colors.text }]}>
        {value}
        <Text style={[styles.streakUnit, { color: colors.textTertiary }]}>{value === 1 ? ' day' : ' days'}</Text>
      </Text>
      <Text style={[styles.streakLabel, { color: colors.textTertiary }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  header: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  title: { fontSize: 17, fontWeight: '600' },
  streaks: { flexDirection: 'row', gap: 18 },
  streak: { alignItems: 'flex-end' },
  streakValue: { fontSize: 15, fontWeight: '600' },
  streakUnit: { fontSize: 12, fontWeight: '400' },
  streakLabel: { fontSize: 11, marginTop: 1 },
  body: { flexDirection: 'row' },
  monthLabel: { position: 'absolute', fontSize: 9 },
  weekGrid: { flexDirection: 'row' },
  weekdayLabel: { position: 'absolute', width: LABEL_W, justifyContent: 'center' },
  weekdayText: { fontSize: 9, textAlign: 'right' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  caption: { fontSize: 13, flexShrink: 1, fontVariant: ['tabular-nums'] },
});
