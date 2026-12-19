import Feather from '@expo/vector-icons/Feather';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Slider } from '@/components/Slider';
import { SwarmSettingsHost } from './SwarmSettings';
import { startSwarm } from '@/lib/chat';
import { friendlyModelName } from '@/lib/modelNames';
import { defaultEffort, describeEffort } from '@/lib/providers/effort';
import { TEAM_MAX, TEAM_MIN } from '@/lib/swarm/core';
import { useTheme } from '@/lib/theme';
import { useChats } from '@/store/chats';
import { resolveTaskModel, useSettings } from '@/store/settings';
import { useSwarmSetup } from '@/store/swarmSetup';

export function SwarmSetupSheetHost() {
  const { colors } = useTheme();
  const open = useSwarmSetup((s) => s.open);
  const conversationId = useSwarmSetup((s) => s.conversationId);
  const goal = useSwarmSetup((s) => s.goal);
  const teamSize = useSwarmSetup((s) => s.teamSize);
  const verify = useSwarmSetup((s) => s.verify);
  const effort = useSwarmSetup((s) => s.effort);
  const chat = useChats((s) => (conversationId ? s.conversations[conversationId] : undefined));
  const endpoints = useSettings((s) => s.endpoints);
  const efforts = useSettings((s) => s.efforts);
  const subagentModel = useSettings((s) => s.subagentModel);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (busy) return;
    setError(null);
    useSwarmSetup.getState().close();
  };

  const endpoint = chat ? endpoints.find((e) => e.id === chat.endpointId) : undefined;
  const levels = chat && endpoint ? (endpoint.efforts?.[chat.model] ?? []) : [];
  const configured = chat ? efforts[`${chat.endpointId}/${chat.model}`] : undefined;
  const defaultLevel = levels.length ? (configured && levels.includes(configured) ? configured : defaultEffort(levels)) : '';
  const worker = resolveTaskModel(endpoints, subagentModel) ?? (chat && endpoint ? { endpoint, model: chat.model } : null);
  const nameOf = (model: string) => (friendly ? friendlyModelName(model) || model : model);
  const lead = useSettings((s) => s.swarmLeadName)?.trim() || 'Atlas';
  const workers = teamSize - 1;

  const launch = () => {
    const text = goal.trim();
    if (!conversationId) return;
    if (!text) {
      setError('Describe what the swarm should do.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      startSwarm(conversationId, text, { teamSize, effort, verify });
      useSwarmSetup.setState({ open: false, goal: '' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const disabled = busy || !goal.trim();
  const divider = { borderTopColor: colors.border };
  const label = [styles.label, { color: colors.text }];
  const hint = [styles.hint, { color: colors.textSecondary }];

  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable accessible={false} style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }]} onPress={close} />
        <View style={[styles.sheet, { backgroundColor: colors.popover, borderColor: colors.popoverBorder }]}>
          <View style={styles.row}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>New Megaswarm</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Megaswarm settings" onPress={() => setSettingsOpen(true)} style={styles.icon}>
              <Feather name="settings" size={16} color={colors.textSecondary} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Close setup" onPress={close} style={styles.icon}>
              <Feather name="x" size={17} color={colors.text} />
            </Pressable>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={label}>Goal</Text>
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
              style={[styles.input, { color: colors.text, borderColor: colors.border }]}
            />
            <View style={styles.row}>
              <Text style={[label, styles.flex]}>Team size</Text>
              <Text numberOfLines={1} style={[hint, styles.composition]}>{lead} + {workers} {workers === 1 ? 'worker' : 'workers'}</Text>
              <Text style={[label, styles.total]}>{teamSize} total</Text>
            </View>
            <TeamSlider value={teamSize} />
            <Text style={[hint, styles.warning]}>Larger teams can use more tokens.</Text>
            {levels.length > 0 && (
              <View style={[styles.row, styles.control, divider, { zIndex: 1 }]}>
                <Text style={[label, styles.flex]}>Reasoning effort</Text>
                <EffortMenu levels={levels} value={effort} fallback={defaultLevel} />
              </View>
            )}
            <Pressable
              accessibilityRole="switch"
              accessibilityState={{ checked: verify }}
              onPress={() => useSwarmSetup.getState().setVerify(!verify)}
              style={[styles.row, styles.control, divider]}
            >
              <View style={styles.flex}>
                <Text style={label}>Verify before answering</Text>
                <Text style={hint}>{lead} runs an extra check.</Text>
              </View>
              <VerifySwitch value={verify} />
            </Pressable>
            {error && <Text accessibilityRole="alert" style={[styles.hint, { color: colors.danger }]}>{error}</Text>}
          </ScrollView>

          <View style={styles.row}>
            <Text numberOfLines={2} style={[styles.flex, hint]}>
              {worker && chat && (worker.model === chat.model ? nameOf(chat.model) : `${lead}: ${nameOf(chat.model)} · Workers: ${nameOf(worker.model)}`)}
            </Text>
            <Pressable onPress={launch} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled }}
              style={({ pressed }) => [styles.launch, { backgroundColor: colors.accent, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}>
              <Text style={[label, { color: colors.accentFg, fontWeight: '600' }]}>{busy ? 'Starting…' : 'Launch swarm'}</Text>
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
    return <Slider value={value} min={TEAM_MIN} max={TEAM_MAX} step={1} onChange={change} accessibilityLabel="Team size" format={(n) => `${n} agents`} />;
  }
  const fill = `${100 * (value - TEAM_MIN) / (TEAM_MAX - TEAM_MIN)}%`;
  return (
    <>
      <style>{`
        .swarm-size { appearance:none; width:100%; height:36px; margin:0; cursor:ew-resize;
          background:linear-gradient(to right, ${colors.text} ${fill}, ${colors.border} ${fill}) center / 100% 3px no-repeat; }
        .swarm-size::-webkit-slider-thumb { appearance:none; box-sizing:border-box; width:15px; height:15px; border-radius:50%; background:${colors.popover}; border:2px solid ${colors.text}; box-shadow:0 1px 3px #0002; }
        .swarm-size::-moz-range-thumb { width:11px; height:11px; border-radius:50%; background:${colors.popover}; border:2px solid ${colors.text}; }
        .swarm-size:focus-visible { outline:2px solid ${colors.accent}; outline-offset:-2px; }
      `}</style>
      <input className="swarm-size" type="range" aria-label="Team size" min={TEAM_MIN} max={TEAM_MAX} step={1} value={value}
        onChange={(e) => change(e.currentTarget.valueAsNumber)} />
    </>
  );
}

function VerifySwitch({ value }: { value: boolean }) {
  const { colors } = useTheme();
  const [progress] = useState(() => new Animated.Value(Number(value)));
  const [reduce, setReduce] = useState(true);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (reduce) return progress.setValue(Number(value));
    const animation = Animated.timing(progress, { toValue: Number(value), duration: 200, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [progress, reduce, value]);
  return (
    <Animated.View style={[styles.track, { backgroundColor: progress.interpolate({ inputRange: [0, 1], outputRange: ['#888888', colors.accent] }) }]}>
      <Animated.View style={[styles.knob, { transform: [{ translateX: Animated.multiply(progress, 16) }] }]} />
    </Animated.View>
  );
}

function EffortMenu({ levels, value, fallback }: { levels: string[]; value: string | null; fallback: string }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const options = [null, ...levels];
  const name = (v: string) => describeEffort(v)[0];
  const current = value ? name(value) : `Default (${name(fallback)})`;
  const select = (v: string | null) => {
    useSwarmSetup.getState().setEffort(v);
    setOpen(false);
  };
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
  }, [open]);

  if (Platform.OS !== 'web') {
    return (
      <View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Reasoning effort: ${current}`} accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)} style={styles.option}>
          <Text style={[styles.hint, { color: colors.textSecondary }]}>{current}</Text>
          <Feather name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSecondary} />
        </Pressable>
        {open && options.map((v) => (
          <Pressable key={v ?? 'default'} accessibilityRole="radio" accessibilityState={{ checked: value === v }} onPress={() => select(v)} style={styles.option}>
            <Feather name="check" size={14} color={value === v ? colors.accentText : 'transparent'} />
            <Text style={[styles.hint, { color: colors.text }]}>{v ? name(v) : `Default (${name(fallback)})`}</Text>
          </Pressable>
        ))}
      </View>
    );
  }

  return (
    <div style={{ position: 'relative' }} onBlur={(e) => {
      if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <style>{`
        .swarm-effort { display:flex; align-items:center; gap:8px; padding:5px 6px; border:none; border-radius:6px;
          color:${colors.textSecondary}; background:transparent; cursor:pointer; font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; min-height:36px; }
        .swarm-effort[role=menuitemradio] { width:100%; color:${colors.text}; }
        .swarm-effort:hover, .swarm-effort:focus-visible, .swarm-effort[aria-expanded=true] { background:${colors.surface}; color:${colors.text}; }
      `}</style>
      <button type="button" className="swarm-effort" ref={trigger} aria-label={`Reasoning effort: ${current}`} aria-expanded={open} aria-haspopup="menu"
        onClick={() => setOpen(!open)} onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}>
        {current}<Feather name="chevron-down" size={15} color={colors.textSecondary} />
      </button>
      {open && (
        <div role="menu" aria-label="Reasoning effort" ref={menu}
          style={{ position: 'absolute', right: 0, bottom: 'calc(100% + 4px)', width: 228, maxHeight: 232, overflowY: 'auto',
            background: colors.popover, border: `1px solid ${colors.border}`, padding: 4, boxShadow: '0 5px 22px #0002', borderRadius: 9 }}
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
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape'].includes(e.key)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') return;
            const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
            const index = buttons.findIndex((button) => button === document.activeElement);
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1);
            buttons[(next + buttons.length) % buttons.length].focus();
          }}>
          {options.map((v) => (
            <button type="button" key={v ?? 'default'} className="swarm-effort" role="menuitemradio" tabIndex={-1}
              aria-checked={value === v} onClick={() => { select(v); trigger.current?.focus(); }}>
              <Feather name="check" size={15} color={value === v ? colors.accentText : 'transparent'} />
              {v ? name(v) : 'Model default'}
              {!v && <span style={{ marginLeft: 'auto', fontSize: 12, color: colors.textSecondary }}>{name(fallback)}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: { flex: 1, justifyContent: 'center', padding: 12 },
  sheet: { width: '100%', maxWidth: 454, maxHeight: '90%', alignSelf: 'center', borderRadius: 15, paddingVertical: 22,
    paddingHorizontal: 24, gap: 12, borderWidth: StyleSheet.hairlineWidth, boxShadow: '0 16px 60px #0002' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, fontSize: 19, letterSpacing: -0.4, fontWeight: '600' },
  icon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 14, fontWeight: '500', lineHeight: 21 },
  hint: { fontSize: 13, lineHeight: 19 },
  input: { borderWidth: 1, borderRadius: 8, padding: 12, marginTop: 6, marginBottom: 15, fontSize: 15, lineHeight: 22, minHeight: 92, maxHeight: 180, textAlignVertical: 'top' },
  total: { fontWeight: '600', fontVariant: ['tabular-nums'] },
  composition: { maxWidth: '45%', fontVariant: ['tabular-nums'] },
  warning: { marginBottom: 15 },
  control: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 7 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  track: { width: 40, height: 24, borderRadius: 12, padding: 3 },
  knob: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#fff', boxShadow: '0 1px 3px #0002' },
  launch: { borderRadius: 8, paddingHorizontal: 16, paddingVertical: 9 },
});
