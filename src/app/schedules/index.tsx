import Feather from '@expo/vector-icons/Feather';
import { router, Stack } from 'expo-router';
import { useMemo } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { editSchedule, newScheduleInChat, nextOf, statusOf, useMinute } from '@/components/ScheduleActions';
import { Toggle } from '@/components/Toggle';
import * as Haptics from '@/lib/haptics';
import { describeWhen } from '@/lib/schedules/cron';
import { useTheme } from '@/lib/theme';
import { useSchedules, type Schedule } from '@/store/schedules';

/** Every schedule, those running soonest first; paused ones last. */
export default function SchedulesScreen() {
  const { colors } = useTheme();
  const schedules = useSchedules((s) => s.schedules);
  const now = useMinute();
  const list = useMemo(
    () =>
      Object.values(schedules).sort((a, b) => (nextOf(a, now) ?? Infinity) - (nextOf(b, now) ?? Infinity) || a.title.localeCompare(b.title)),
    [schedules, now]
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable onPress={() => editSchedule()} hitSlop={10} accessibilityLabel="New schedule">
              <Feather name="plus" size={24} color={colors.text} />
            </Pressable>
          ),
        }}
      />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        data={list}
        keyExtractor={(s) => s.id}
        contentContainerStyle={styles.content}
        renderItem={({ item }) => <ScheduleRow schedule={item} />}
        ListFooterComponent={
          list.length ? (
            <Text style={[styles.footer, { color: colors.textTertiary }]}>
              Each schedule runs on the device picked for it (the one it was made on, unless you change it), while Clanker is open
              there. A phone counts while it’s open or has “Stay reachable” on. One can run a saved workflow instead of its own
              instruction. You can also ask in any chat to add, change or delete one.
            </Text>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <View style={[styles.emptyIcon, { backgroundColor: colors.surface }]}>
              <Feather name="clock" size={28} color={colors.text} />
            </View>
            <Text style={[styles.emptyTitle, { color: colors.text }]}>Let tasks run on their own</Text>
            <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
              Write an instruction and pick when it runs, or ask in a chat: “every weekday at 8am, summarise the news”. It runs on
              whichever of your devices is online.
            </Text>
            <Pressable onPress={() => editSchedule()} accessibilityRole="button" style={[styles.cta, { backgroundColor: colors.sendBg }]}>
              <Text style={[styles.ctaText, { color: colors.sendFg }]}>New schedule</Text>
            </Pressable>
            <Pressable onPress={newScheduleInChat} accessibilityRole="button" hitSlop={8}>
              <Text style={[styles.ctaText, { color: colors.link }]}>Ask in a chat</Text>
            </Pressable>
          </View>
        }
      />
    </View>
  );
}

function ScheduleRow({ schedule: s }: { schedule: Schedule }) {
  const { colors } = useTheme();
  const running = s.lastRun?.status === 'running';
  const failed = s.lastRun?.status === 'error';
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/schedules/[id]', params: { id: s.id } })}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surfaceHover }]}
    >
      <View style={[styles.icon, { backgroundColor: colors.surface }, !s.enabled && styles.off]}>
        <Feather name={running ? 'loader' : s.workflowId ? 'git-branch' : 'clock'} size={22} color={colors.text} />
      </View>
      <View style={[styles.text, !s.enabled && styles.off]}>
        <Text numberOfLines={1} style={[styles.name, { color: colors.text }]}>
          {s.title}
        </Text>
        <Text numberOfLines={1} style={[styles.detail, { color: colors.textTertiary }]}>
          {describeWhen(s.when, s.timezone)}
        </Text>
        <Text numberOfLines={1} style={[styles.detail, { color: failed && !running ? colors.danger : colors.textTertiary }]}>
          {failed && !running ? `Last run failed · ${statusOf(s)}` : statusOf(s)}
        </Text>
      </View>
      <Pressable
        onPress={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          useSchedules.getState().setEnabled(s.id, !s.enabled);
        }}
        hitSlop={12}
        accessibilityRole="switch"
        accessibilityLabel={`${s.title} on`}
        accessibilityState={{ checked: s.enabled }}
      >
        {({ pressed }) => <Toggle value={s.enabled} pressed={pressed} />}
      </Pressable>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingVertical: 8, paddingBottom: 48 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 10 },
  icon: { width: 52, height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
  off: { opacity: 0.5 },
  name: { fontSize: 17 },
  detail: { fontSize: 14 },
  footer: { fontSize: 13, lineHeight: 18, paddingHorizontal: 20, paddingTop: 16 },
  empty: { alignItems: 'center', gap: 12, paddingTop: 96, paddingHorizontal: 40 },
  emptyIcon: { width: 64, height: 64, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  emptyTitle: { fontSize: 20, fontWeight: '600', textAlign: 'center' },
  emptyText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  cta: { borderRadius: 999, paddingHorizontal: 22, paddingVertical: 12, marginTop: 8 },
  ctaText: { fontSize: 15, fontWeight: '600' },
});
