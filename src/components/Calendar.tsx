import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/lib/theme';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const iso = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** A month of days to pick one from. Dates are "YYYY-MM-DD"; those before `min` can't be picked. */
export function Calendar({ value, min, onChange }: { value: string; min: string; onChange: (date: string) => void }) {
  const { colors } = useTheme();
  const [shown, setShown] = useState(() => {
    const [y, m] = (value || min).split('-').map(Number);
    return { year: y, month: m - 1 };
  });
  const first = new Date(Date.UTC(shown.year, shown.month, 1));
  const before = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(shown.year, shown.month + 1, 0)).getUTCDate();
  const cells = [...Array<null>(before).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  while (cells.length % 7) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
  const move = (by: number) => {
    const d = new Date(Date.UTC(shown.year, shown.month + by, 1));
    setShown({ year: d.getUTCFullYear(), month: d.getUTCMonth() });
  };
  const atStart = iso(shown.year, shown.month, 1) <= min;

  return (
    <View style={[styles.box, { backgroundColor: colors.surface }]}>
      <View style={styles.head}>
        <Pressable onPress={() => move(-1)} disabled={atStart} accessibilityRole="button" accessibilityLabel="Previous month" style={[styles.arrow, atStart && styles.off]}>
          <Feather name="chevron-left" size={20} color={colors.text} />
        </Pressable>
        <Text style={[styles.month, { color: colors.text }]}>{first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</Text>
        <Pressable onPress={() => move(1)} accessibilityRole="button" accessibilityLabel="Next month" style={styles.arrow}>
          <Feather name="chevron-right" size={20} color={colors.text} />
        </Pressable>
      </View>
      <View style={styles.week}>
        {WEEKDAYS.map((d) => (
          <Text key={d} style={[styles.weekday, { color: colors.textTertiary }]}>
            {d}
          </Text>
        ))}
      </View>
      {weeks.map((week, w) => (
        <View key={w} style={styles.week}>
          {week.map((day, i) => {
            if (day === null) return <View key={i} style={styles.day} />;
            const date = iso(shown.year, shown.month, day);
            const selected = date === value;
            const past = date < min;
            return (
              <Pressable
                key={i}
                disabled={past}
                onPress={() => onChange(date)}
                accessibilityRole="button"
                accessibilityLabel={date}
                accessibilityState={{ selected, disabled: past }}
                style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                  styles.day,
                  (pressed || hovered) && { backgroundColor: colors.surfaceHover },
                  selected && { backgroundColor: colors.accent },
                  past && styles.off,
                ]}
              >
                <Text style={[styles.number, { color: selected ? colors.accentFg : colors.text }]}>{day}</Text>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 12, padding: 10, marginTop: 10, width: '100%', maxWidth: 340 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  arrow: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  month: { fontSize: 15, fontWeight: '600' },
  week: { flexDirection: 'row' },
  weekday: { flex: 1, textAlign: 'center', fontSize: 12, paddingVertical: 4 },
  day: { flex: 1, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  number: { fontSize: 15, fontVariant: ['tabular-nums'] },
  off: { opacity: 0.3 },
});
