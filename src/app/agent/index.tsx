import Feather from '@expo/vector-icons/Feather';
import { router, Stack } from 'expo-router';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AgentAskCard, agentDo, agentStatus, useTheAgent } from '@/components/AgentCards';
import { ClankerMark } from '@/components/ClankerMark';
import { confirm } from '@/components/Dialogs';
import { Row, Section, ToggleRow } from '@/components/Form';
import { shortTime, useMinute } from '@/components/ScheduleActions';
import { pendingAsks, runsToday, type Agent, type AgentAsk, type AgentRun } from '@/lib/agent/core';
import { wokeTitle } from '@/lib/agent/prompt';
import { useOpenSection } from '@/lib/layout';
import { deviceLabel } from '@/lib/schedules/where';
import { useTheme } from '@/lib/theme';
import { useAgent } from '@/store/agent';
import { useChats } from '@/store/chats';
import { useDevices } from '@/store/devices';
import { useUI } from '@/store/ui';

/** The always-on agent: what waits for the user, what it's following and what its background runs did. */
export default function AgentScreen() {
  const { colors } = useTheme();
  const agent = useTheAgent();
  return (
    <View style={[styles.flex, { backgroundColor: colors.background }]}>
      <Stack.Screen
        options={{
          title: agent?.config.name ?? 'Agent',
          headerRight: () =>
            agent ? (
              <Pressable onPress={() => router.push('/agent/edit')} hitSlop={10} accessibilityRole="button" accessibilityLabel="Agent settings" style={styles.gear}>
                <Feather name="settings" size={21} color={colors.text} />
              </Pressable>
            ) : null,
        }}
      />
      {agent ? <Activity agent={agent} /> : <Intro />}
    </View>
  );
}

const POINTS = [
  ['radio', 'Looks in on its own', 'Every few hours it checks your connected apps, its follow-ups, and what failed or finished in Clanker.'],
  ['bell-off', 'Quiet by default', 'It writes to you only when something new needs you.'],
  ['shield', 'Asks first', 'On its own it reads and drafts. Sending, changing or running anything waits for you to allow it.'],
] as const;

function Intro() {
  const { colors } = useTheme();
  return (
    <ScrollView contentContainerStyle={styles.intro}>
      <View style={[styles.introIcon, { backgroundColor: colors.surface }]}>
        <ClankerMark size={40} color={colors.text} />
      </View>
      <Text style={[styles.introTitle, { color: colors.text }]}>An agent that stays on</Text>
      <Text style={[styles.introText, { color: colors.textSecondary }]}>One lasting chat with an agent that keeps an eye on things between your messages.</Text>
      <View style={styles.points}>
        {POINTS.map(([icon, title, text]) => (
          <View key={title} style={styles.point}>
            <Feather name={icon} size={20} color={colors.textSecondary} style={styles.pointIcon} />
            <View style={styles.flex}>
              <Text style={[styles.pointTitle, { color: colors.text }]}>{title}</Text>
              <Text style={[styles.pointText, { color: colors.textSecondary }]}>{text}</Text>
            </View>
          </View>
        ))}
      </View>
      <Pressable onPress={() => router.push('/agent/edit')} accessibilityRole="button" style={[styles.cta, { backgroundColor: colors.sendBg }]}>
        <Text style={[styles.ctaText, { color: colors.sendFg }]}>Set up the agent</Text>
      </Pressable>
      <Text style={[styles.introNote, { color: colors.textTertiary }]}>It lives on one of your devices and works while Clanker is open there. Each background run uses your model like a chat does.</Text>
    </ScrollView>
  );
}

const compact = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `${Math.round(n / 1_000)}K` : String(n));

/** What came of a run, in a line. */
function outcome(r: AgentRun, asks: AgentAsk[]) {
  if (r.status === 'running') return 'Working…';
  if (r.status === 'error') return `Failed: ${r.error ?? 'no reason given'}`;
  if (r.status === 'stopped') return 'Stopped';
  const asked = asks.filter((q) => q.runId === r.id).length;
  const what = [r.message && `Told you: ${r.message.replace(/[*_`#]+/g, '').replace(/\s+/g, ' ')}`, asked && `Asked you for ${asked} thing${asked === 1 ? '' : 's'}`, r.error].filter(Boolean);
  return what.length ? what.join(' · ') : 'Nothing to tell you';
}

const ANSWERED: Partial<Record<AgentAsk['status'], string>> = {
  running: 'Running now',
  done: 'Done',
  failed: 'Failed',
  denied: 'Not allowed',
  expired: 'Expired unanswered after 7 days',
  unsure: 'May have run: Clanker closed meanwhile',
};

function Activity({ agent: a }: { agent: Agent }) {
  const { colors } = useTheme();
  const now = useMinute();
  const openSection = useOpenSection();
  const { config: c, state: s } = a;
  const conversations = useChats((st) => st.conversations);
  const stayReachable = useDevices((st) => st.stayReachable);
  const working = s.runs.some((r) => r.status === 'running');
  const pending = pendingAsks(s);
  const answered = s.asks.filter((q) => q.status !== 'pending').sort((x, y) => (y.answeredAt ?? 0) - (x.answeredAt ?? 0)).slice(0, 8);
  const open = (id: string) => {
    openSection('/', { resetChat: true });
    useUI.getState().openMain(id);
  };
  const threadId = s.threadId && conversations[s.threadId] ? s.threadId : undefined;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Section
        footer={`${runsToday(a, now)}${c.maxRuns ? ` of ${c.maxRuns}` : ''} background run${runsToday(a, now) === 1 && !c.maxRuns ? '' : 's'} today. It lives on ${deviceLabel(c.runOn).replace(/^This/, 'this')} and works while Clanker is open there.`}
      >
        <Row icon={c.paused ? 'pause' : 'radio'} title={agentStatus(a, now)} detail={s.lastCheck ? `Last looked ${shortTime(s.lastCheck, now)}` : 'Hasn’t looked yet'} />
        {threadId ? <Row icon="message-circle" title={`Open the chat with ${c.name}`} onPress={() => open(threadId)} /> : null}
        {working ? (
          <Row icon="square" title="Stop this run" tint="link" onPress={() => void agentDo({ type: 'stop' })} />
        ) : (
          <Row icon="refresh-cw" title="Check now" tint="link" disabled={c.paused} onPress={() => void agentDo({ type: 'check' })} />
        )}
        <Row
          icon={c.paused ? 'play' : 'pause'}
          title={c.paused ? 'Resume' : 'Pause'}
          detail={c.paused ? 'What came up meanwhile is looked at then' : 'No background runs until you resume it'}
          tint="link"
          onPress={() => useAgent.getState().configure({ paused: !c.paused })}
        />
        {/* The same switch as in Settings → Devices: without it a phone hears nothing until Clanker is opened. */}
        {Platform.OS === 'android' && (
          <ToggleRow
            icon="bell"
            title="Hear from it in the background"
            detail="Keeps this phone reachable, so notifications come while Clanker is closed. Uses some battery."
            value={stayReachable}
            onValueChange={useDevices.getState().setStayReachable}
          />
        )}
      </Section>

      {pending.length > 0 && (
        <View style={styles.asks}>
          <Text style={[styles.heading, { color: colors.textTertiary }]}>Needs you</Text>
          {pending.map((q) => (
            <AgentAskCard key={q.id} ask={q} />
          ))}
        </View>
      )}

      {s.followUps.length > 0 && (
        <Section title="Follow-ups" footer="Tap one to cancel it.">
          {s.followUps.map((f) => (
            <Row
              key={f.id}
              icon="clock"
              title={f.text}
              detail={shortTime(f.at, now)}
              chevron={false}
              onPress={() =>
                confirm({
                  title: 'Cancel this follow-up?',
                  message: f.text,
                  confirmLabel: 'Cancel it',
                  cancelLabel: 'Keep',
                  destructive: true,
                  onConfirm: () => void agentDo({ type: 'cancel', id: f.id }),
                })
              }
            />
          ))}
        </Section>
      )}

      <Section title="Background runs" footer="Tap a run to see what it did. The last 40 are kept.">
        {s.runs.length ? (
          s.runs.map((r) => (
            <Row
              key={r.id}
              icon={r.status === 'error' ? 'alert-circle' : r.status === 'running' ? 'loader' : r.message ? 'message-circle' : 'check'}
              title={wokeTitle(r.woke)}
              detail={`${shortTime(r.at, now)}${r.tokens ? ` · ${compact(r.tokens)} tokens` : ''}\n${outcome(r, s.asks).slice(0, 220)}`}
              onPress={r.chatId && conversations[r.chatId] ? () => open(r.chatId!) : undefined}
            />
          ))
        ) : (
          <Row icon="moon" title="None yet" detail="Check now to see what it finds" />
        )}
      </Section>

      {answered.length > 0 && (
        <Section title="Answered">
          {answered.map((q) => (
            <Row
              key={q.id}
              icon={q.status === 'done' ? 'check' : q.status === 'running' ? 'loader' : q.status === 'failed' || q.status === 'unsure' ? 'alert-circle' : 'x'}
              title={q.title}
              detail={ANSWERED[q.status]}
            />
          ))}
        </Section>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // The web's header has no margin of its own at the end.
  gear: Platform.OS === 'web' ? { marginRight: 16 } : {},
  content: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 48 },
  heading: { fontSize: 13, fontWeight: '600', marginHorizontal: 4, marginBottom: 2 },
  asks: { marginBottom: 24 },
  intro: { alignItems: 'center', paddingHorizontal: 28, paddingTop: 48, paddingBottom: 48, maxWidth: 520, width: '100%', alignSelf: 'center' },
  introIcon: { width: 64, height: 64, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 16 },
  introTitle: { fontSize: 22, fontWeight: '600', textAlign: 'center' },
  introText: { fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 8 },
  points: { gap: 18, marginTop: 28, alignSelf: 'stretch' },
  point: { flexDirection: 'row', gap: 14 },
  pointIcon: { marginTop: 1 },
  pointTitle: { fontSize: 16, fontWeight: '600' },
  pointText: { fontSize: 14, lineHeight: 20, marginTop: 2 },
  cta: { borderRadius: 999, paddingHorizontal: 24, paddingVertical: 13, marginTop: 30 },
  ctaText: { fontSize: 15, fontWeight: '600' },
  introNote: { fontSize: 13, lineHeight: 18, textAlign: 'center', marginTop: 16 },
});
