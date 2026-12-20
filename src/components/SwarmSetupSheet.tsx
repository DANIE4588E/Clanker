import Feather from '@expo/vector-icons/Feather';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Slider } from '@/components/Slider';
import { Toggle } from '@/components/Toggle';
import { SwarmSettingsHost } from './SwarmSettings';
import { startSwarm } from '@/lib/chat';
import { friendlyModelName } from '@/lib/modelNames';
import { defaultEffort, describeEffort } from '@/lib/providers/effort';
import type { Endpoint } from '@/lib/providers';
import { rosterForRoles, TEAM_MAX, TEAM_MIN, type SwarmRole } from '@/lib/swarm/core';
import { useTheme } from '@/lib/theme';
import { useChats } from '@/store/chats';
import { useSettings } from '@/store/settings';
import { useSwarmSetup } from '@/store/swarmSetup';

const ROLE_TITLES: Record<SwarmRole, string> = { planner: 'Planner', worker: 'Workers', verifier: 'Verifier' };
const ROLE_ORDER: SwarmRole[] = ['planner', 'worker', 'verifier'];

/** Desktop and touch scales for the sheet: rows, the label column, and the shell's own shape. */
const UI = Platform.OS === 'web'
  ? { radius: 14, pad: 18, gap: 12, row: 44, label: 96, font: 13.5, small: 12.5, button: 34 }
  : { radius: 24, pad: 20, gap: 16, row: 50, label: 108, font: 15, small: 13, button: 40 };

export function SwarmSetupSheetHost() {
  const { colors } = useTheme();
  const open = useSwarmSetup((s) => s.open);
  const conversationId = useSwarmSetup((s) => s.conversationId);
  const goal = useSwarmSetup((s) => s.goal);
  const teamSize = useSwarmSetup((s) => s.teamSize);
  const verify = useSwarmSetup((s) => s.verify);
  const roles = useSwarmSetup((s) => s.roles);
  const chat = useChats((s) => (conversationId ? s.conversations[conversationId] : undefined));
  const endpoints = useSettings((s) => s.endpoints);
  const efforts = useSettings((s) => s.efforts);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const lead = useSettings((s) => s.swarmLeadName)?.trim() || 'Atlas';
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [saved, setSaved] = useState(false);

  const close = () => {
    if (busy) return;
    setError(null);
    useSwarmSetup.getState().close();
  };

  const nameOf = (model: string) => (friendly ? friendlyModelName(model) || model : model);
  const workers = Math.max(teamSize - 1, 1);
  const pickable = endpoints.filter((e) => e.models.length > 0);
  const chatRef = chat?.model ? { endpointId: chat.endpointId ?? '', model: chat.model } : null;

  /** The levels the model a role runs on accepts, and which one its endpoint would use by default. */
  const levelsFor = (role: SwarmRole) => {
    const picked = roles?.[role];
    const endpoint = picked ? endpoints.find((e) => e.id === picked.endpointId) : undefined;
    const levels = picked && endpoint ? endpoint.efforts?.[picked.model] ?? [] : [];
    const configured = picked ? efforts[`${picked.endpointId}/${picked.model}`] : undefined;
    const fallback = levels.length && configured && levels.includes(configured) ? configured : levels.length ? defaultEffort(levels) : '';
    return { endpoint, levels, fallback };
  };

  /** Writes all three roles into Settings › Agent › Megaswarm, so the next run starts like this one. */
  const saveDefaults = () => {
    if (!roles) return;
    const settings = useSettings.getState();
    for (const role of ROLE_ORDER) {
      const picked = roles[role];
      settings.setSwarmRoleModel(role, { endpointId: picked.endpointId, model: picked.model });
      settings.setSwarmRoleEffort(role, picked.effort);
    }
    setSaved(true);
  };
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), 2000);
    return () => clearTimeout(timer);
  }, [saved]);

  const launch = () => {
    const text = goal.trim();
    if (!conversationId) return;
    if (!text) {
      setError('Describe what the team should do.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      startSwarm(conversationId, text, { teamSize, roles: roles ?? undefined, verify });
      useSwarmSetup.setState({ open: false, goal: '' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const disabled = busy || !goal.trim();
  const team = roles ? rosterForRoles(teamSize, roles, lead) : [];

  /** One line of the list: label on the left, controls on the right, hairline underneath. */
  const row = (key: string, label: ReactNode, right: ReactNode, opts: { dim?: boolean; last?: boolean; below?: ReactNode } = {}) => (
    <View key={key} style={[styles.row, { minHeight: UI.row, borderBottomColor: colors.border }, opts.last && styles.lastRow, opts.dim && styles.dim]}>
      <View style={[styles.labelCell, { width: UI.label }]}>{label}</View>
      <View style={styles.right}>{right}</View>
      {opts.below}
    </View>
  );

  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable accessible={false} style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]} onPress={close} />
        <View style={[styles.sheet, { backgroundColor: colors.popover, borderColor: colors.popoverBorder, borderRadius: UI.radius, padding: UI.pad, gap: UI.gap }]}>
          <View style={styles.head}>
            <Text accessibilityRole="header" style={[styles.caps, { color: colors.textTertiary }]}>Megaswarm</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Megaswarm settings" onPress={() => setSettingsOpen(true)} style={styles.icon}>
              <Feather name="settings" size={16} color={colors.textSecondary} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Close setup" onPress={close} style={styles.icon}>
              <Feather name="x" size={17} color={colors.text} />
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <TextInput
              accessibilityLabel="Goal"
              value={goal}
              onChangeText={(g) => {
                useSwarmSetup.getState().setGoal(g);
                if (error) setError(null);
              }}
              placeholder="What should the team do?"
              placeholderTextColor={colors.textTertiary}
              multiline
              autoFocus={!goal}
              style={[styles.goal, { color: colors.text, borderBottomColor: colors.border }]}
            />

            <View style={[styles.list, { borderTopColor: colors.border }]}>
              {row('team', <Text style={[styles.label, { color: colors.textSecondary, fontSize: UI.font }]}>Team</Text>, (
                <>
                  <View style={styles.slider}>
                    <TeamSlider value={teamSize} />
                  </View>
                  <Text style={[styles.value, { color: colors.text, fontSize: UI.font }]}>{teamSize}</Text>
                </>
              ))}

              {ROLE_ORDER.map((role) => {
                const picked = roles?.[role];
                const { levels, fallback } = levelsFor(role);
                const off = role === 'verifier' && !verify;
                return row(role, (
                  <View style={styles.labelRow}>
                    <Text style={[styles.label, { color: colors.textSecondary, fontSize: UI.font }]}>{ROLE_TITLES[role]}</Text>
                    {role === 'worker' ? <Text style={[styles.value, { color: colors.textTertiary, fontSize: UI.font }]}>{workers}</Text> : null}
                    {role === 'worker' ? (
                      <Pressable accessibilityRole="button" accessibilityLabel={rosterOpen ? 'Hide the team' : 'Show the team'}
                        accessibilityState={{ expanded: rosterOpen }} onPress={() => setRosterOpen(!rosterOpen)} style={styles.icon}>
                        <Feather name={rosterOpen ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textSecondary} />
                      </Pressable>
                    ) : null}
                  </View>
                ), (
                  <>
                    {picked ? (
                      <RoleModelMenu role={role} value={picked} endpoints={pickable} chatRef={chatRef} nameOf={nameOf} disabled={off} />
                    ) : null}
                    {picked && levels.length > 0 ? (
                      <RoleEffortMenu role={role} levels={levels} value={picked.effort} fallback={fallback} disabled={off} />
                    ) : picked ? (
                      <Text style={[styles.note, { color: colors.textTertiary }]}>no levels</Text>
                    ) : null}
                  </>
                ), {
                  dim: off,
                  below: role === 'worker' && rosterOpen ? (
                    <View style={[styles.roster, { borderTopColor: colors.border }]}>
                      {team.filter((a) => a.kind !== 'lead').map((a) => (
                        <View key={a.id} style={styles.agent}>
                          <View style={[styles.dot, { backgroundColor: a.color }]} />
                          <Text style={[styles.agentName, { color: colors.textSecondary }]}>{a.name}</Text>
                        </View>
                      ))}
                    </View>
                  ) : undefined,
                });
              })}

              <Pressable
                accessibilityRole="switch"
                accessibilityState={{ checked: verify }}
                onPress={() => useSwarmSetup.getState().setVerify(!verify)}
                style={({ pressed }) => [styles.row, styles.lastRow, { minHeight: UI.row }, pressed && styles.pressed]}
              >
                <View style={[styles.labelCell, { width: UI.label }]}>
                  <Text style={[styles.label, { color: colors.textSecondary, fontSize: UI.font }]}>Verify first</Text>
                </View>
                <View style={styles.right}>
                  <View pointerEvents="none"><Toggle value={verify} size="sm" /></View>
                </View>
              </Pressable>
            </View>

            <View style={styles.tail}>
              {error ? <Text accessibilityRole="alert" style={[styles.note, { color: colors.danger, flex: 1 }]}>{error}</Text> : <View style={styles.flex} />}
              <Pressable accessibilityRole="button" onPress={saveDefaults} style={({ pressed }) => [tailBtn, { opacity: pressed ? 0.6 : 1 }]}>
                <Text style={[styles.tailText, { color: saved ? colors.accentText : colors.textSecondary }]}>{saved ? 'Saved' : 'Use as defaults'}</Text>
              </Pressable>
            </View>
          </ScrollView>

          <View style={styles.foot}>
            <View style={styles.flex} />
            <Pressable accessibilityRole="button" onPress={close} disabled={busy} style={({ pressed }) => [styles.cancel, { opacity: pressed ? 0.6 : 1, height: UI.button }]}>
              <Text style={[styles.cancelText, { color: colors.textSecondary }]}>Cancel</Text>
            </Pressable>
            <Pressable onPress={launch} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled }}
              style={({ pressed }) => [styles.launch, { backgroundColor: colors.sendBg, color: colors.sendFg, height: UI.button, opacity: disabled ? 0.45 : pressed ? 0.8 : 1 }]}>
              <Text style={[styles.launchText, { color: colors.sendFg }]}>{busy ? 'Starting…' : 'Start the team'}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
      <SwarmSettingsHost visible={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </Modal>
  );
}

function TeamSlider({ value }: { value: number }) {
  const { colors } = useTheme();
  const change = useSwarmSetup((s) => s.setTeamSize);
  if (Platform.OS !== 'web') {
    return <Slider size="sm" value={value} min={TEAM_MIN} max={TEAM_MAX} step={1} onChange={change} accessibilityLabel="Team size" format={(n) => `${n} agents`} />;
  }
  const fill = `${100 * (value - TEAM_MIN) / (TEAM_MAX - TEAM_MIN)}%`;
  return (
    <>
      <style>{`
        .swarm-size { appearance:none; width:100%; height:28px; margin:0; cursor:ew-resize; background:transparent; }
        .swarm-size::-webkit-slider-runnable-track { height:4px; border-radius:2px;
          background:linear-gradient(to right, ${colors.accent} ${fill}, ${colors.toggleTrack} ${fill}); }
        .swarm-size::-moz-range-track { height:4px; border-radius:2px;
          background:linear-gradient(to right, ${colors.accent} ${fill}, ${colors.toggleTrack} ${fill}); }
        .swarm-size::-webkit-slider-thumb { appearance:none; box-sizing:border-box; width:18px; height:18px; margin-top:-7px; border-radius:50%;
          background:#FFFFFF; border:none; box-shadow:0 1px 3px #0003; }
        .swarm-size::-moz-range-thumb { width:18px; height:18px; border:none; border-radius:50%; background:#FFFFFF; box-shadow:0 1px 3px #0003; }
        .swarm-size:focus-visible { outline:2px solid ${colors.accent}; outline-offset:2px; }
      `}</style>
      <input className="swarm-size" type="range" aria-label="Team size" min={TEAM_MIN} max={TEAM_MAX} step={1} value={value}
        onChange={(e) => change(e.currentTarget.valueAsNumber)} />
    </>
  );
}

type ModelRef = { endpointId: string; model: string };

/** The model one role runs on. Groups by endpoint so subscriptions and local servers stay legible. */
function RoleModelMenu({ role, value, endpoints, chatRef, nameOf, disabled }: {
  role: SwarmRole;
  value: ModelRef;
  endpoints: Endpoint[];
  chatRef: ModelRef | null;
  nameOf: (model: string) => string;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = nameOf(value.model);
  const select = (ref: ModelRef) => {
    useSwarmSetup.getState().setRoleModel(role, ref);
    setOpen(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
  }, [open]);
  const follow = chatRef && chatRef.endpointId === value.endpointId && chatRef.model === value.model;

  const items = (
    <>
      {chatRef ? (
        <MenuButton colors={colors} checked={!!follow} onSelect={() => select(chatRef)} label={`Follow this chat, ${nameOf(chatRef.model)}`} />
      ) : null}
      {endpoints.map((endpoint) => (
        <Fragment key={endpoint.id}>
          <Text style={[styles.caps, { color: colors.textTertiary }]}>{endpoint.name}</Text>
          {endpoint.models.map((model) => (
            <MenuButton key={model} colors={colors} checked={value.endpointId === endpoint.id && value.model === model}
              onSelect={() => select({ endpointId: endpoint.id, model })} label={nameOf(model)}
              note={endpoint.efforts?.[model]?.length ? undefined : 'no levels'} />
          ))}
        </Fragment>
      ))}
    </>
  );

  if (Platform.OS !== 'web') {
    return (
      <View style={styles.pickWrap}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${role} model: ${current}`} accessibilityState={{ expanded: open, disabled }}
          disabled={disabled} onPress={() => setOpen(!open)} style={[styles.picker, { backgroundColor: colors.surface }]}>
          <Text numberOfLines={1} style={[styles.pickerText, { color: colors.text }]}>{current}</Text>
          <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textSecondary} />
        </Pressable>
        {open ? items : null}
      </View>
    );
  }

  return (
    <div style={{ position: 'relative' }} onBlur={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <style>{`
        .swarm-model { display:flex; align-items:center; gap:7px; max-width:170px; padding:0 9px; border:none; border-radius:8px; min-height:32px;
          background:${colors.surface}; color:${colors.text}; cursor:pointer;
          font:13.5px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
        .swarm-model:hover, .swarm-model[aria-expanded=true], .swarm-model:focus-visible { background:${colors.surfaceHover}; }
        .swarm-model[disabled] { opacity:.5; cursor:default; }
        .swarm-model span.nm { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .swarm-model-menu { position:absolute; right:0; bottom:calc(100% + 4px); z-index:2; width:236px; max-height:250px; overflow-y:auto;
          background:${colors.popover}; border:1px solid ${colors.popoverBorder}; border-radius:10px; padding:5px; box-shadow:0 5px 22px #0004; }
        .swarm-model-menu .grp { padding:6px 8px 3px; font:600 11px/16px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
          letter-spacing:.06em; text-transform:uppercase; }
      `}</style>
      <button type="button" className="swarm-model" ref={trigger} disabled={disabled} aria-label={`${role} model: ${current}`} aria-expanded={open} aria-haspopup="menu"
        onClick={() => setOpen(!open)} onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}>
        <span className="nm">{current}</span>
        <Feather name="chevron-down" size={14} color={colors.textSecondary} />
      </button>
      {open ? (
        <div className="swarm-model-menu" role="menu" aria-label={`${role} model`} ref={menu}
          onKeyUp={(e) => {
            // React Native Web also dismisses the parent modal on Escape keyup.
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
              trigger.current?.focus();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              setOpen(false);
              trigger.current?.focus();
              return;
            }
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
            const index = buttons.findIndex((button) => button === document.activeElement);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1);
            buttons[(next + buttons.length) % buttons.length].focus();
          }}>
          {items}
        </div>
      ) : null}
    </div>
  );
}

function MenuButton({ colors, checked, onSelect, label, note }: {
  colors: ReturnType<typeof useTheme>['colors'];
  checked: boolean;
  onSelect: () => void;
  label: string;
  note?: string;
}) {
  if (Platform.OS !== 'web') {
    return (
      <Pressable accessibilityRole="radio" accessibilityState={{ checked }} onPress={onSelect} style={styles.option}>
        <Feather name="check" size={14} color={checked ? colors.accentText : 'transparent'} />
        <Text numberOfLines={1} style={[styles.pickerText, { color: colors.text }]}>{label}</Text>
        {note ? <Text style={[styles.note, { color: colors.textTertiary }]}>{note}</Text> : null}
      </Pressable>
    );
  }
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} className="swarm-model" onClick={onSelect}
      style={{ maxWidth: 'none', width: '100%', background: 'transparent', borderRadius: 6 }}>
      <Feather name="check" size={14} color={checked ? colors.accentText : 'transparent'} />
      <span className="nm">{label}</span>
      {note ? <span style={{ marginLeft: 'auto', fontSize: 12, color: colors.textTertiary }}>{note}</span> : null}
    </button>
  );
}

/** The reasoning level one role runs at. Null keeps whatever the model's own setting is. */
function RoleEffortMenu({ role, levels, value, fallback, disabled }: {
  role: SwarmRole;
  levels: string[];
  value: string | null;
  fallback: string;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [back, setBack] = useState(0);
  const options = [null, ...levels];
  const name = (v: string) => describeEffort(v)[0];
  const current = value ? name(value) : `Default (${name(fallback)})`;
  const select = (v: string | null) => {
    useSwarmSetup.getState().setRoleEffort(role, v);
    setOpen(false);
    setBack((n) => n + 1);
  };
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
  }, [open]);
  // Focus returns to the picker once its menu closes; doing it in the click handler reads a ref
  // from a function the menu button may call while rendering.
  useEffect(() => {
    if (back) trigger.current?.focus();
  }, [back]);

  const rows = options.map((v) => (
    <MenuButton key={v ?? 'default'} colors={colors} checked={value === v} onSelect={() => select(v)}
      label={v ? name(v) : 'Model default'} note={!v && fallback ? name(fallback) : undefined} />
  ));

  if (Platform.OS !== 'web') {
    return (
      <View>
        <Pressable accessibilityRole="button" accessibilityLabel={`${role} reasoning effort: ${current}`} accessibilityState={{ expanded: open, disabled }}
          disabled={disabled} onPress={() => setOpen(!open)} style={[styles.picker, { backgroundColor: colors.surface }]}>
          <Text numberOfLines={1} style={[styles.pickerText, { color: value ? colors.text : colors.textSecondary }]}>{current}</Text>
          <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textSecondary} />
        </Pressable>
        {open ? rows : null}
      </View>
    );
  }

  return (
    <div style={{ position: 'relative' }} onBlur={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <style>{`
        .swarm-effort { display:flex; align-items:center; gap:7px; padding:0 9px; border:none; border-radius:8px; min-height:32px;
          color:${colors.textSecondary}; background:${colors.surface}; cursor:pointer;
          font:13.5px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
        .swarm-effort:hover, .swarm-effort:focus-visible, .swarm-effort[aria-expanded=true] { background:${colors.surfaceHover}; color:${colors.text}; }
        .swarm-effort[disabled] { opacity:.5; cursor:default; }
        .swarm-effort-menu { position:absolute; right:0; bottom:calc(100% + 4px); z-index:2; width:210px; max-height:210px; overflow-y:auto;
          background:${colors.popover}; border:1px solid ${colors.popoverBorder}; border-radius:10px; padding:5px; box-shadow:0 5px 22px #0004; }
      `}</style>
      <button type="button" className="swarm-effort" ref={trigger} disabled={disabled} aria-label={`${role} reasoning effort: ${current}`} aria-expanded={open} aria-haspopup="menu"
        onClick={() => setOpen(!open)} style={value ? { color: colors.text } : undefined}>
        {current}
        <Feather name="chevron-down" size={14} color={colors.textSecondary} />
      </button>
      {open ? (
        <div className="swarm-effort-menu" role="menu" aria-label={`${role} reasoning effort`} ref={menu}
          onKeyUp={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
              trigger.current?.focus();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Tab') {
              setOpen(false);
              trigger.current?.focus();
              return;
            }
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
            const index = buttons.findIndex((button) => button === document.activeElement);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1);
            buttons[(next + buttons.length) % buttons.length].focus();
          }}>
          {rows}
        </div>
      ) : null}
    </div>
  );
}

const tailBtn = { paddingHorizontal: 8, paddingVertical: 6 };

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 12 },
  sheet: { width: '100%', maxWidth: 560, maxHeight: '92%', alignSelf: 'center', borderWidth: StyleSheet.hairlineWidth, boxShadow: '0 16px 60px #0003' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  caps: { flex: 1, fontSize: 12, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase' },
  icon: { minWidth: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  goal: { fontSize: 16, lineHeight: 22, minHeight: 56, maxHeight: 180, padding: 0, paddingBottom: 12, marginBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, textAlignVertical: 'top' },
  list: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderBottomWidth: StyleSheet.hairlineWidth },
  lastRow: { borderBottomWidth: 0 },
  pressed: { opacity: 0.7 },
  dim: { opacity: 0.45 },
  labelCell: { flexShrink: 0 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  label: {},
  value: { fontVariant: ['tabular-nums'] },
  note: { fontSize: 12, lineHeight: 16 },
  right: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flex: 1, flexWrap: 'wrap' },
  slider: { flex: 1, maxWidth: 190, minWidth: 110 },
  roster: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 2, paddingBottom: 10, borderTopWidth: StyleSheet.hairlineWidth },
  agent: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  agentName: { fontSize: 12.5 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  tail: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 10 },
  tailText: { fontSize: 13 },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 12 },
  cancel: { paddingHorizontal: 10, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  cancelText: { fontSize: 13.5, fontWeight: '500' },
  launch: { paddingHorizontal: 14, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  launchText: { fontSize: 13.5, fontWeight: '600' },
  pickWrap: { flex: 1, minWidth: 140 },
  picker: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 40, borderRadius: 10, paddingHorizontal: 12, maxWidth: 190 },
  pickerText: { fontSize: 14, flex: 1 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 9 },
});
