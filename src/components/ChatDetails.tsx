import Feather from '@expo/vector-icons/Feather';
import { memo, useMemo, useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop, Text as SvgText } from 'react-native-svg';
import { agentDetails, chatDetails, spanText, type AgentUse, type ChatDetails, type Compression, type OrchestratorUse, type RequestPoint, type WorkDetails } from '@/lib/chatDetails';
import { formatTokens } from '@/lib/context';
import { friendlyModelName } from '@/lib/modelNames';
import type { Role } from '@/lib/orchestration';
import { ROLE_LABEL } from '@/lib/orchestrationView';
import { shownStatus } from '@/lib/subagents';
import { useTheme } from '@/lib/theme';
import { toolGroup } from '@/lib/tools/group';
import { useContextUsage, useThrottledConversation } from '@/lib/usage';
import { isWorking, type Conversation } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { CHROME, SERIES } from './Chart';
import { contextParts } from './ContextUsage';
import { duration, openAgents, StatusIcon, STATUS_LABEL, useElapsed } from './Subagents';

const TOOLS_SHOWN = 6;
const FOLDS_SHOWN = 5;
const AGENTS_SHOWN = 8;
const BY: Record<Compression['by'], string> = { app: 'By Clanker', model: 'By the model', you: 'By you, with /compact' };

const percent = (n: number) => `${Math.round(n * 100)}%`;
const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });

function useModelName() {
  const friendly = useSettings((s) => s.friendlyModelNames);
  return (model: string) => (friendly && friendlyModelName(model)) || model;
}

/**
 * How a chat has used its context and time: what fills the context now, every request's size and
 * cache hits, where the time went, and what was compressed, then the same for each of an
 * Orchestrator's two models and each subagent. Follows the chat live while `visible`.
 */
export function ChatDetailsView({ conversationId, visible }: { conversationId: string | null; visible: boolean }) {
  const { colors, scheme } = useTheme();
  const conversation = useThrottledConversation(visible ? conversationId : null);
  const details = useMemo(() => conversation && chatDetails(conversation, toolGroup), [conversation]);

  if (!conversationId || (details && !details.responses && !details.tools.length)) {
    return (
      <View style={styles.empty}>
        <Feather name="bar-chart-2" size={22} color={colors.textTertiary} />
        <Text style={[styles.emptyTitle, { color: colors.text }]}>Nothing to show yet</Text>
        <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
          {conversationId && conversation?.remote
            ? 'This chat runs on a remote backend, which doesn’t report its requests.'
            : 'Context, cache and timing appear here once the model has replied.'}
        </Text>
      </View>
    );
  }
  if (!details) return null;
  const palette = SERIES[scheme];
  const { roles, orchestrators } = details;
  // One Orchestrator's card already says what each model did, unless others worked here too.
  const rolesSayIt = orchestrators.length === 1 && roles.reduce((n, r) => n + r.details.responses, 0) === details.responses;
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <NowCard conversationId={conversationId} visible={visible} />
      {details.points.length > 0 && <HistoryCard details={details} conversation={conversation} conversationId={conversationId} visible={visible} />}
      <TimeCard details={details} palette={palette} />
      <TotalsCard details={details} />
      {orchestrators.map((o) => (
        <OrchestratorCard key={o.name ?? ''} orchestrator={o} palette={palette} />
      ))}
      {details.agents.length > 0 && <AgentsCard agents={details.agents} conversationId={conversationId} working={!!conversation && isWorking(conversation)} />}
      {details.tools.length > 0 && <ToolsCard details={details} color={palette[3]} />}
      {details.models.length > 1 && !rolesSayIt && <ModelsCard details={details} />}
      {details.compressions.length > 0 && <FoldsCard folds={details.compressions} />}
    </ScrollView>
  );
}

function Card({ title, value, children }: { title: string; value?: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.sidebar, borderColor: colors.border }]}>
      <View style={styles.head}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.textSecondary }]}>
          {title}
        </Text>
        {!!value && <Text style={[styles.headValue, { color: colors.textTertiary }]}>{value}</Text>}
      </View>
      {children}
    </View>
  );
}

function Row({ color, label, note, value, share }: { color?: string; label: string; note?: string; value: string; share?: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      {color && <View style={[styles.dot, { backgroundColor: color }]} />}
      <Text numberOfLines={1} style={[styles.rowLabel, { color: colors.text }]}>
        {label}
        {!!note && <Text style={{ color: colors.textTertiary }}>{`  ${note}`}</Text>}
      </Text>
      <Text style={[styles.rowValue, { color: colors.text }]}>{value}</Text>
      {share != null && <Text style={[styles.rowShare, { color: colors.textTertiary }]}>{share}</Text>}
    </View>
  );
}

/** A thin bar split into parts; `total` past their sum leaves the rest of the track empty. */
function SplitBar({ parts, total, mark }: { parts: { key: string; value: number; color: string }[]; total: number; mark?: number }) {
  const { colors } = useTheme();
  return (
    <View style={styles.barBox}>
      <View style={[styles.bar, { backgroundColor: colors.surfaceHover }]}>
        {parts.map((p) =>
          p.value > 0 ? <View key={p.key} style={{ width: `${(p.value / total) * 100}%`, minWidth: 3, backgroundColor: p.color }} /> : null
        )}
      </View>
      {mark != null && mark < 1 && <View style={[styles.barMark, { left: `${mark * 100}%`, backgroundColor: colors.textTertiary }]} />}
    </View>
  );
}

// ---- the context as it is now ------------------------------------------------------------------

function NowCard({ conversationId, visible }: { conversationId: string; visible: boolean }) {
  const { colors } = useTheme();
  const usage = useContextUsage(conversationId, true, visible);
  const trigger = useSettings((s) => s.compression.trigger);
  if (!usage) return null;
  const parts = contextParts(usage, colors);
  const total = parts.reduce((n, p) => n + p.tokens, 0);
  const share = total / usage.budget;
  const over = share * 100 >= (usage.remote ? 90 : trigger);
  return (
    <Card title="Context now" value={usage.remote ? undefined : `Compresses at ${trigger}%`}>
      <View style={styles.hero}>
        <Text style={[styles.heroValue, { color: over ? colors.danger : colors.text }]}>{percent(share)}</Text>
        <Text style={[styles.heroNote, { color: colors.textTertiary }]}>
          {formatTokens(total)} of {formatTokens(usage.budget)} tokens
        </Text>
      </View>
      <SplitBar
        parts={parts.map((p) => ({ key: p.label, value: p.tokens, color: p.color }))}
        total={Math.max(total, usage.budget)}
        mark={usage.remote || total > usage.budget ? undefined : trigger / 100}
      />
      <View style={styles.rows}>
        {parts.map((p) => (
          <Row key={p.label} color={p.color} label={p.label} value={formatTokens(p.tokens)} share={total ? percent(p.tokens / total) : undefined} />
        ))}
      </View>
    </Card>
  );
}

// ---- every request so far ----------------------------------------------------------------------

const LEFT = 38;
const RIGHT = 6;
const TOP = 8;
// Room for the lowest label's lower half.
const BOTTOM = 6;
// Text in an SVG doesn't take the page's font on the web.
const FONT = Platform.OS === 'web' ? 'system-ui, sans-serif' : undefined;

/** A round number at or above `max`, for the top of the axis. */
function niceMax(max: number) {
  const mag = 10 ** Math.floor(Math.log10(Math.max(1, max)));
  return ([1, 1.5, 2, 3, 4, 5, 6, 8].find((n) => n * mag >= max) ?? 10) * mag;
}

type HistoryProps = { details: ChatDetails; conversation?: Conversation; conversationId: string; visible: boolean };

function HistoryCard({ details, conversation, conversationId, visible }: HistoryProps) {
  const { colors, scheme } = useTheme();
  const nameOf = useModelName();
  const usage = useContextUsage(conversationId, true, visible);
  const triggerShare = useSettings((s) => s.compression.trigger);
  const [picked, setPicked] = useState<number | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  // The two models read the chat at different sizes, so each can be charted alone.
  const { roles, one, points, cacheHit, sizes, hits } = useMemo(() => {
    const roles = details.roles.filter((r) => r.details.points.length);
    const one = roles.length > 1 ? roles.find((r) => r.role === role) : undefined;
    const { points, cacheHit } = one?.details ?? details;
    return { roles, one, points, cacheHit, sizes: points.map((p) => p.input), hits: points.map((p) => (p.cached != null ? p.cached / p.input : null)) };
  }, [details, role]);
  const point = picked != null ? points[picked] : undefined;
  const peak = sizes.reduce((a, b) => Math.max(a, b), 0);
  const last = points[points.length - 1];
  // The limit is that of the model the chat is on now: it says nothing about one role alone, about
  // requests from before a switch, or at all until the new model has been sent one.
  const current = last.role ? !!conversation?.orchestratorId : !conversation?.orchestratorId && last.model === conversation?.model;
  const limitFrom = Math.max(0, points.findLastIndex((p) => p.switched));
  const limit = usage && !usage.remote && !one && current ? (usage.budget * triggerShare) / 100 : undefined;
  // The limit only joins the scale once the chat gets near it, so a small chat isn't a flat line.
  const top = niceMax(limit && peak > limit / 2 ? Math.max(peak, limit) : peak);
  const folded = details.compressions.length;
  const palette = SERIES[scheme];
  const chart = { points, picked: point ? picked : null, onPick: setPicked, foldColor: palette[3], switchColor: palette[6] };
  const switches = points.filter((p) => p.switched).length;

  return (
    <Card title="Context over time" value={plural(points.length, 'request')}>
      {roles.length > 1 && (
        <View style={[styles.filters, { backgroundColor: colors.surface }]}>
          {[null, ...roles.map((r) => r.role)].map((r) => {
            const selected = r === (one?.role ?? null);
            return (
              <Pressable
                key={r ?? 'all'}
                onPress={() => {
                  setRole(r);
                  setPicked(null);
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                style={({ pressed }) => [styles.filter, selected && { backgroundColor: colors.segmentThumb }, pressed && { opacity: 0.7 }]}
              >
                <Text style={[styles.filterText, { color: selected ? colors.text : colors.textSecondary }]}>{r ? ROLE_LABEL[r] : 'All'}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
      <View style={styles.readout}>
        <Text style={[styles.readoutValue, { color: colors.text }]}>
          {formatTokens(point ? point.input : peak)}
          <Text style={[styles.readoutUnit, { color: colors.textTertiary }]}>{point ? '  tokens' : '  at its largest'}</Text>
        </Text>
        <Text numberOfLines={1} style={[styles.readoutLine, { color: colors.textSecondary }]}>
          {point
            ? [`Request ${picked! + 1}`, when(point.at), point.role && ROLE_LABEL[point.role], point.model && nameOf(point.model)].filter(Boolean).join(' · ')
            : [folded ? `Compressed ${plural(folded, 'time')}` : 'Never compressed', switches > 0 && `model switched ${plural(switches, 'time')}`]
                .filter(Boolean)
                .join(' · ')}
        </Text>
        <Text numberOfLines={1} style={[styles.readoutLine, { color: colors.textTertiary }]}>
          {point ? pointLine(point, nameOf) : 'Pick a spot on the chart to see that request'}
        </Text>
      </View>
      <Plot
        {...chart}
        values={sizes}
        top={top}
        height={132}
        color={palette[0]}
        limit={limit && limit <= top ? limit : undefined}
        limitFrom={limitFrom}
        tick={(v) => formatTokens(Math.round(v))}
        label={`Tokens sent with each request, ${formatTokens(peak)} at most`}
      />
      {cacheHit != null && (
        <>
          <View style={[styles.head, styles.subhead]}>
            <Text style={[styles.title, { color: colors.textSecondary }]}>Cache hits</Text>
            <Text style={[styles.headValue, { color: colors.textTertiary }]}>
              {point ? (point.cached != null ? percent(point.cached / point.input) : 'Not reported') : `${percent(cacheHit)} overall`}
            </Text>
          </View>
          <Plot
            {...chart}
            values={hits}
            top={1}
            height={64}
            color={palette[2]}
            tick={percent}
            label={`Share of each request that was cached, ${percent(cacheHit)} overall`}
          />
        </>
      )}
      <View style={styles.ends}>
        <Text style={[styles.end, { color: colors.textTertiary }]}>{when(points[0].at)}</Text>
        {folded > 0 && (
          <View style={styles.key}>
            <View style={[styles.keyMark, { borderColor: palette[3] }]} />
            <Text style={[styles.end, { color: colors.textTertiary }]}>Compressed</Text>
          </View>
        )}
        {switches > 0 && (
          <View style={styles.key}>
            <View style={[styles.keyMark, { borderColor: palette[6], borderStyle: 'solid' }]} />
            <Text style={[styles.end, { color: colors.textTertiary }]}>Model switched</Text>
          </View>
        )}
        {points.length > 1 && <Text style={[styles.end, { color: colors.textTertiary }]}>{when(points[points.length - 1].at)}</Text>}
      </View>
    </Card>
  );
}

function pointLine(p: RequestPoint, nameOf: (model: string) => string) {
  const saved = p.folds.reduce((n, f) => n + (f.saved ?? 0), 0);
  const to = p.orchestrator ?? (p.model && nameOf(p.model));
  return [
    p.switched && (to ? `Switched to ${to}` : 'Model switched'),
    p.folds.length > 0 && (saved ? `Compressed, freed ~${formatTokens(saved)}` : 'Compressed'),
    `${formatTokens(p.tokens)} written`,
    p.took != null && `took ${spanText(p.took)}`,
    p.wait != null && `first token ${spanText(p.wait)}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

type PlotProps = {
  points: RequestPoint[];
  /** One for each point; null where it isn't known, which leaves a gap. */
  values: (number | null)[];
  top: number;
  height: number;
  color: string;
  foldColor: string;
  switchColor: string;
  limit?: number;
  /** The first request the limit holds for. */
  limitFrom?: number;
  picked: number | null;
  onPick: (index: number | null) => void;
  tick: (value: number) => string;
  label: string;
};

/** A line over the chat's requests, dashed where history was compressed and marked where the model was switched. Pointing at it (or a tap) picks a request. */
const Plot = memo(function Plot({ points, values, top, height, color, foldColor, switchColor, limit, limitFrom = 0, picked, onPick, tick, label }: PlotProps) {
  const { colors, scheme } = useTheme();
  const chrome = CHROME[scheme];
  const [width, setWidth] = useState(0);
  const n = values.length;
  const plotW = Math.max(1, width - LEFT - RIGHT);
  const x = (i: number) => LEFT + (n > 1 ? (i / (n - 1)) * plotW : plotW / 2);
  const y = (v: number) => TOP + height - (v / top) * height;
  const gradient = `details-${color.slice(1)}`;

  const { line, area, dots } = useMemo(() => {
    let line = '';
    let area = '';
    const dots: number[] = [];
    for (let i = 0; i < n; ) {
      if (values[i] == null) {
        i++;
        continue;
      }
      const from = i;
      let run = '';
      for (; i < n && values[i] != null; i++) run += `${run ? 'L' : 'M'}${x(i).toFixed(1)},${y(values[i]!).toFixed(1)}`;
      if (i - from === 1) dots.push(from);
      line += run;
      area += `${run}L${x(i - 1).toFixed(1)},${TOP + height}L${x(from).toFixed(1)},${TOP + height}Z`;
    }
    return { line, area, dots };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values, top, height, width]);

  const indexAt = (px: number) => Math.min(n - 1, Math.max(0, Math.round(((px - LEFT) / plotW) * (n - 1))));
  const value = picked != null ? values[picked] : null;
  // A mouse picks as it moves; a finger, with a tap.
  const hover = {
    onPointerMove: (e: { nativeEvent?: PointerEvent } & PointerEvent) => {
      const move = e.nativeEvent ?? e;
      if (move.pointerType !== 'mouse') return;
      const box = (e.currentTarget as unknown as HTMLElement).getBoundingClientRect();
      onPick(indexAt(move.clientX - box.left));
    },
    onPointerLeave: (e: { nativeEvent?: PointerEvent } & PointerEvent) => {
      if ((e.nativeEvent ?? e).pointerType === 'mouse') onPick(null);
    },
  };

  return (
    <Pressable
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      onPress={(e) => {
        const press = e.nativeEvent as unknown as { pointerType?: string; locationX: number; clientX: number };
        if (press.pointerType === 'mouse') return;
        // Presses on the web don't say where in the chart they were.
        const i = indexAt(
          Platform.OS === 'web' ? press.clientX - (e.currentTarget as unknown as HTMLElement).getBoundingClientRect().left : press.locationX
        );
        onPick(i === picked ? null : i);
      }}
      accessibilityRole="image"
      accessibilityLabel={label}
      style={[{ height: TOP + height + BOTTOM }, Platform.OS === 'web' && ({ cursor: 'default' } as object)]}
      {...(Platform.OS === 'web' ? (hover as object) : null)}
    >
      {width > 0 && (
        <View pointerEvents="none">
          <Svg width={width} height={TOP + height + BOTTOM}>
            <Defs>
              <LinearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={color} stopOpacity={0.28} />
                <Stop offset="1" stopColor={color} stopOpacity={0.02} />
              </LinearGradient>
            </Defs>
            {[0, 0.5, 1].map((f) => (
              <Line key={f} x1={LEFT} x2={LEFT + plotW} y1={y(top * f)} y2={y(top * f)} stroke={f ? chrome.grid : chrome.axis} strokeWidth={1} />
            ))}
            {(height > 100 ? [0, 0.5, 1] : [0, 1]).map((f) => (
              <SvgText key={f} x={LEFT - 6} y={y(top * f) + 3.5} fontSize={10} fontFamily={FONT} fill={chrome.muted} textAnchor="end">
                {tick(top * f)}
              </SvgText>
            ))}
            {limit != null && (
              <>
                <Line x1={limitFrom ? x(limitFrom) : LEFT} x2={LEFT + plotW} y1={y(limit)} y2={y(limit)} stroke={colors.danger} strokeOpacity={0.6} strokeDasharray="2 4" strokeWidth={1} />
                {/* Against the right edge when it starts late, where there's no room after its start, and under it, clear of the line. */}
                <SvgText
                  x={limitFrom ? LEFT + plotW : LEFT + 4}
                  y={y(limit) + (limitFrom || y(limit) < 20 ? 12 : -5)}
                  fontSize={10}
                  fontFamily={FONT}
                  fill={chrome.muted}
                  textAnchor={limitFrom ? 'end' : 'start'}
                >
                  Compression limit
                </SvgText>
              </>
            )}
            <Path d={area} fill={`url(#${gradient})`} />
            {points.map((p, i) =>
              p.switched ? <Line key={`s${i}`} x1={x(i)} x2={x(i)} y1={TOP} y2={TOP + height} stroke={switchColor} strokeWidth={1} /> : null
            )}
            {points.map((p, i) =>
              p.folds.length ? (
                <Line key={i} x1={x(i)} x2={x(i)} y1={TOP} y2={TOP + height} stroke={foldColor} strokeWidth={1} strokeDasharray="3 3" />
              ) : null
            )}
            <Path d={line} stroke={color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" fill="none" />
            {dots.map((i) => (
              <Circle key={i} cx={x(i)} cy={y(values[i]!)} r={2.5} fill={color} />
            ))}
            {picked != null && (
              <Line x1={x(picked)} x2={x(picked)} y1={TOP} y2={TOP + height} stroke={colors.textTertiary} strokeWidth={1} />
            )}
            {picked != null && value != null && (
              <Circle cx={x(picked)} cy={y(value)} r={4} fill={color} stroke={colors.sidebar} strokeWidth={2} />
            )}
          </Svg>
        </View>
      )}
    </Pressable>
  );
});

// ---- time, totals, tools, models, compressions ---------------------------------------------------

function TimeCard({ details, palette }: { details: ChatDetails; palette: string[] }) {
  const { colors } = useTheme();
  const { time, untimed } = details;
  const total = time.waiting + time.writing + time.tools + time.you;
  const parts = [
    { key: 'waiting', label: 'Waiting for the model', value: time.waiting, color: palette[6] },
    { key: 'writing', label: 'Model writing', value: time.writing, color: palette[0] },
    { key: 'tools', label: 'Running tools', value: time.tools, color: palette[3] },
    { key: 'you', label: 'Waiting for you', value: time.you, color: colors.textTertiary },
  ].filter((p) => p.value > 0);
  if (!total) return null;
  const model = time.waiting + time.writing;
  return (
    <Card title="Time" value={spanText(total)}>
      <View style={styles.pair}>
        <Stat label="Model" value={spanText(model)} />
        <Stat label="Tools" value={spanText(time.tools)} />
        {details.firstToken != null && <Stat label="First token, average" value={spanText(details.firstToken)} />}
      </View>
      <SplitBar parts={parts} total={total} />
      <View style={styles.rows}>
        {parts.map((p) => (
          <Row key={p.key} color={p.color} label={p.label} value={spanText(p.value)} share={percent(p.value / total)} />
        ))}
      </View>
      {untimed > 0 && (
        <Text style={[styles.note, { color: colors.textTertiary }]}>
          {untimed === details.responses
            ? 'These replies are from before Clanker recorded how long it waits for the model, so that part is missing.'
            : `${plural(untimed, 'older response')} didn’t record how long Clanker waited for the model, so that part is low.`}
        </Text>
      )}
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, { color: colors.text }]}>{value}</Text>
      <Text numberOfLines={1} style={[styles.statLabel, { color: colors.textTertiary }]}>
        {label}
      </Text>
    </View>
  );
}

function TotalsCard({ details }: { details: ChatDetails }) {
  const { colors } = useTheme();
  const only = details.models.length === 1 ? details.models[0] : undefined;
  const { agents } = details;
  return (
    <Card title="Tokens" value={plural(details.responses, 'response')}>
      <View style={styles.pair}>
        {details.input > 0 && <Stat label="Sent" value={formatTokens(details.input)} />}
        {details.cached != null && <Stat label="Of that, cached" value={formatTokens(details.cached)} />}
        <Stat label="Written" value={formatTokens(details.tokens)} />
        {only?.speed != null && <Stat label="Tokens per second" value={only.speed.toFixed(only.speed < 10 ? 1 : 0)} />}
      </View>
      {agents.length > 0 && (
        <Text style={[styles.note, { color: colors.textTertiary }]}>
          {plural(agents.length, 'subagent')} used {formatTokens(agents.reduce((n, a) => n + a.tokens, 0))} more, not counted here.
        </Text>
      )}
    </Card>
  );
}

/** The numbers of one role or subagent: its tokens, then its context, time and tools. */
function Breakdown({ details }: { details: WorkDetails }) {
  const { colors } = useTheme();
  const { points, time, tools, untimed, responses } = details;
  const calls = tools.reduce((n, t) => n + t.calls, 0);
  const failed = tools.reduce((n, t) => n + t.failed, 0);
  const speed = details.models.length === 1 ? details.models[0].speed : undefined;
  const model = time.waiting + time.writing;
  const last = points.at(-1);
  return (
    <View style={styles.breakdown}>
      <View style={styles.pair}>
        {details.input > 0 && <Stat label="Sent" value={formatTokens(details.input)} />}
        {details.cached != null && (
          <Stat label={details.cacheHit != null ? `Cached, ${percent(details.cacheHit)}` : 'Cached'} value={formatTokens(details.cached)} />
        )}
        <Stat label="Written" value={formatTokens(details.tokens)} />
        {speed != null && <Stat label="Tok/s" value={speed.toFixed(speed < 10 ? 1 : 0)} />}
      </View>
      <View style={styles.rows}>
        <Row label="Responses" value={responses.toLocaleString('en-US')} />
        {last && <Row label="Context, last request" value={formatTokens(last.input)} />}
        {/* Without the wait recorded, all that's known is how long it wrote for. */}
        {model > 0 && <Row label={untimed === responses ? 'Model writing' : 'Model time'} value={spanText(model)} />}
        {details.firstToken != null && <Row label="First token, average" value={spanText(details.firstToken)} />}
        {calls > 0 && <Row label="Tools" note={[plural(calls, 'call'), failed > 0 && `${failed} failed`].filter(Boolean).join(', ')} value={spanText(time.tools)} />}
      </View>
      {calls > 0 && (
        <Text style={[styles.note, { color: colors.textTertiary }]}>
          {[...tools]
            .sort((a, b) => b.calls - a.calls)
            .slice(0, TOOLS_SHOWN)
            .map((t) => `${t.label} ×${t.calls}`)
            .join(' · ')}
          {tools.length > TOOLS_SHOWN ? ` · ${tools.length - TOOLS_SHOWN} more` : ''}
        </Text>
      )}
    </View>
  );
}

/** One Orchestrator's models, each with its own numbers. */
function OrchestratorCard({ orchestrator, palette }: { orchestrator: OrchestratorUse; palette: string[] }) {
  const { colors } = useTheme();
  const nameOf = useModelName();
  const color: Record<Role, string> = { planner: palette[6], executor: palette[2] };
  const roles = orchestrator.roles.map((r) => ({ ...r, key: `${r.role}:${r.model}`, total: r.details.input + r.details.tokens }));
  const total = roles.reduce((n, r) => n + r.total, 0);
  return (
    <Card title="Orchestrator" value={orchestrator.name}>
      {total > 0 && <SplitBar parts={roles.map((r) => ({ key: r.key, value: r.total, color: color[r.role] }))} total={total} />}
      {roles.map((r, i) => (
        <View key={r.key} style={[styles.section, i > 0 && [styles.divided, { borderTopColor: colors.border }]]}>
          <View>
            <Row
              color={color[r.role]}
              label={ROLE_LABEL[r.role]}
              value={`${formatTokens(r.total)} tokens`}
              share={total ? percent(r.total / total) : undefined}
            />
            {!!r.model && (
              <Text numberOfLines={2} style={[styles.modelLine, styles.underDot, { color: colors.textTertiary }]}>
                {nameOf(r.model)}
              </Text>
            )}
          </View>
          <Breakdown details={r.details} />
        </View>
      ))}
    </Card>
  );
}

/** Every subagent the chat started, newest first, each opening to its own numbers. */
function AgentsCard({ agents, conversationId, working }: { agents: AgentUse[]; conversationId: string; working: boolean }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  // Newest first, with those a subagent started still right under it.
  const shown = useMemo(() => {
    const families: AgentUse[][] = [];
    for (const a of agents) {
      if (a.part.agent.depth > 1 && families.length) families[families.length - 1].push(a);
      else families.push([a]);
    }
    return families.reverse().flat();
  }, [agents]);
  return (
    <Card title="Subagents" value={`${formatTokens(agents.reduce((n, a) => n + a.tokens, 0))} tokens`}>
      <View style={styles.agents}>
        {(all ? shown : shown.slice(0, AGENTS_SHOWN)).map((a) => (
          <AgentItem
            key={a.key}
            agent={a}
            conversationId={conversationId}
            working={working}
            open={open === a.key}
            onToggle={() => setOpen(open === a.key ? null : a.key)}
          />
        ))}
      </View>
      {shown.length > AGENTS_SHOWN && <More open={all} label={`Show all ${shown.length}`} onPress={() => setAll(!all)} />}
    </Card>
  );
}

type AgentItemProps = { agent: AgentUse; conversationId: string; working: boolean; open: boolean; onToggle: () => void };

function AgentItem({ agent, conversationId, working, open, onToggle }: AgentItemProps) {
  const { colors } = useTheme();
  const nameOf = useModelName();
  const run = agent.part.agent;
  const status = shownStatus(agent.part, working);
  const elapsed = useElapsed(run.startedAt, status === 'running');
  const time = status === 'running' ? duration(elapsed) : run.finishedAt && status !== 'queued' ? duration(run.finishedAt - run.startedAt) : '';
  return (
    <View style={{ paddingLeft: Math.min(run.depth - 1, 4) * 16 }}>
      <Pressable
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`Subagent ${run.description}, ${STATUS_LABEL[status]}`}
        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [styles.agent, (pressed || hovered) && { backgroundColor: colors.surfaceHover }]}
      >
        <StatusIcon status={status} />
        <View style={styles.agentText}>
          <Text numberOfLines={open ? undefined : 1} style={[styles.agentTitle, { color: colors.text }]}>
            {run.description}
          </Text>
          <Text numberOfLines={1} style={[styles.agentLine, { color: colors.textTertiary }]}>
            {[nameOf(run.model), agent.tokens > 0 && `${formatTokens(agent.tokens)} tokens`, status === 'done' ? time : [STATUS_LABEL[status], time].filter(Boolean).join(status === 'running' ? ' ' : ' after ')]
              .filter(Boolean)
              .join(' · ')}
          </Text>
        </View>
        <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textTertiary} />
      </Pressable>
      {open && <AgentBreakdown agent={agent} conversationId={conversationId} live={status === 'running'} />}
    </View>
  );
}

function AgentBreakdown({ agent, conversationId, live }: { agent: AgentUse; conversationId: string; live: boolean }) {
  const { colors } = useTheme();
  const run = agent.part.agent;
  const details = useMemo(() => agentDetails(run, toolGroup), [run]);
  return (
    <View style={styles.agentOpen}>
      {details.responses || details.tools.length ? (
        <Breakdown details={details} />
      ) : (
        <Text style={[styles.note, { color: colors.textTertiary }]}>Its numbers appear once its model has replied.</Text>
      )}
      <Pressable onPress={() => openAgents(conversationId, agent.key)} accessibilityRole="button" hitSlop={8} style={styles.more}>
        <Text style={[styles.moreText, { color: colors.accentText }]}>{live ? 'Watch it work' : 'See what it did'}</Text>
      </Pressable>
    </View>
  );
}

function ToolsCard({ details, color }: { details: ChatDetails; color: string }) {
  const { colors } = useTheme();
  const [all, setAll] = useState(false);
  const { tools } = details;
  const longest = Math.max(1, ...tools.map((t) => t.ms));
  return (
    <Card title="Tools" value={plural(tools.reduce((n, t) => n + t.calls, 0), 'call')}>
      <View style={styles.tools}>
        {(all ? tools : tools.slice(0, TOOLS_SHOWN)).map((t) => (
          <View key={t.label} style={styles.tool}>
            <View style={styles.row}>
              <Text numberOfLines={1} style={[styles.rowLabel, { color: colors.text }]}>
                {t.label}
                <Text style={{ color: colors.textTertiary }}>{`  ×${t.calls}`}</Text>
                {t.failed > 0 && <Text style={{ color: colors.danger }}>{`  ${t.failed} failed`}</Text>}
              </Text>
              <Text style={[styles.rowValue, { color: colors.text }]}>{spanText(t.ms)}</Text>
            </View>
            <View style={[styles.toolTrack, { backgroundColor: colors.surfaceHover }]}>
              <View style={[styles.toolFill, { width: `${(t.ms / longest) * 100}%`, backgroundColor: color }]} />
            </View>
          </View>
        ))}
      </View>
      {tools.length > TOOLS_SHOWN && <More open={all} label={`Show all ${tools.length}`} onPress={() => setAll(!all)} />}
    </Card>
  );
}

function ModelsCard({ details }: { details: ChatDetails }) {
  const { colors } = useTheme();
  const nameOf = useModelName();
  return (
    <Card title="Models">
      <View style={styles.models}>
        {details.models.map((m) => (
          <View key={m.model}>
            <Row label={nameOf(m.model)} value={plural(m.responses, 'response')} />
            <Text style={[styles.modelLine, { color: colors.textTertiary }]}>
              {[
                m.input > 0 && `${formatTokens(m.input)} sent`,
                `${formatTokens(m.tokens)} written`,
                m.cacheHit != null && `${percent(m.cacheHit)} cached`,
                m.speed != null && `${m.speed.toFixed(m.speed < 10 ? 1 : 0)} tok/s`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
        ))}
      </View>
    </Card>
  );
}

function FoldsCard({ folds }: { folds: Compression[] }) {
  const [all, setAll] = useState(false);
  const saved = folds.reduce((n, f) => n + (f.saved ?? 0), 0);
  const latest = [...folds].reverse();
  return (
    <Card title="Compressions" value={saved ? `~${formatTokens(saved)} freed` : undefined}>
      <View style={styles.rows}>
        {(all ? latest : latest.slice(0, FOLDS_SHOWN)).map((f) => (
          <Row key={f.at} label={BY[f.by]} note={when(f.at)} value={f.saved ? `~${formatTokens(f.saved)}` : '—'} />
        ))}
      </View>
      {folds.length > FOLDS_SHOWN && <More open={all} label={`Show all ${folds.length}`} onPress={() => setAll(!all)} />}
    </Card>
  );
}

function More({ open, label, onPress }: { open: boolean; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={8} style={styles.more}>
      <Text style={[styles.moreText, { color: colors.accentText }]}>{open ? 'Show fewer' : label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 12, paddingBottom: 32, gap: 12, width: '100%', maxWidth: 760, alignSelf: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  emptyTitle: { fontSize: 15, fontWeight: '600', marginTop: 4 },
  emptyText: { fontSize: 13, lineHeight: 19, textAlign: 'center', maxWidth: 280 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 14 },
  head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  subhead: { marginTop: 4 },
  title: { fontSize: 13, fontWeight: '600' },
  headValue: { fontSize: 12, fontVariant: ['tabular-nums'] },
  hero: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  heroValue: { fontSize: 32, fontWeight: '600', letterSpacing: -0.8, fontVariant: ['tabular-nums'] },
  heroNote: { fontSize: 13, fontVariant: ['tabular-nums'] },
  barBox: { height: 8, justifyContent: 'center' },
  bar: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', gap: 2 },
  barMark: { position: 'absolute', width: 2, height: 14, marginLeft: -1, borderRadius: 1 },
  rows: { gap: 9 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  rowLabel: { flex: 1, minWidth: 0, fontSize: 13 },
  rowValue: { fontSize: 13, fontWeight: '500', fontVariant: ['tabular-nums'] },
  rowShare: { fontSize: 12, width: 36, textAlign: 'right', fontVariant: ['tabular-nums'] },
  // The same height with and without a request picked, so the chart stays under the pointer.
  readout: { gap: 2, minHeight: 64 },
  readoutValue: { fontSize: 22, fontWeight: '600', letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  readoutUnit: { fontSize: 13, fontWeight: '400', letterSpacing: 0 },
  readoutLine: { fontSize: 12, lineHeight: 17, fontVariant: ['tabular-nums'] },
  ends: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingLeft: LEFT, marginTop: -6 },
  end: { fontSize: 11, fontVariant: ['tabular-nums'] },
  key: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  keyMark: { width: 0, height: 11, borderLeftWidth: 1, borderStyle: 'dashed' },
  pair: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 12 },
  stat: { gap: 2 },
  statValue: { fontSize: 20, fontWeight: '600', letterSpacing: -0.4, fontVariant: ['tabular-nums'] },
  statLabel: { fontSize: 12 },
  note: { fontSize: 12, lineHeight: 17 },
  tools: { gap: 12 },
  tool: { gap: 6 },
  toolTrack: { height: 3, borderRadius: 2, overflow: 'hidden' },
  toolFill: { height: 3, borderRadius: 2, minWidth: 2 },
  models: { gap: 12 },
  modelLine: { fontSize: 12, marginTop: 3, fontVariant: ['tabular-nums'] },
  underDot: { paddingLeft: 16 },
  filters: { flexDirection: 'row', alignSelf: 'flex-start', borderRadius: 10, padding: 3, gap: 2 },
  filter: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 },
  filterText: { fontSize: 12, fontWeight: '500' },
  section: { gap: 14 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14 },
  breakdown: { gap: 14 },
  // Rows reach past the card's text, so their hover has room around it.
  agents: { gap: 2, marginHorizontal: -8 },
  agent: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 8, borderRadius: 10 },
  agentText: { flex: 1, minWidth: 0, gap: 2 },
  agentTitle: { fontSize: 13 },
  agentLine: { fontSize: 12, fontVariant: ['tabular-nums'] },
  agentOpen: { gap: 14, paddingLeft: 32, paddingRight: 8, paddingTop: 8, paddingBottom: 14 },
  more: { alignSelf: 'flex-start' },
  moreText: { fontSize: 13, fontWeight: '500' },
});
