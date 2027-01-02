import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { choose, confirm, notify, prompt, type Choice } from '@/components/Dialogs';
import { Disclosure, Input, Row, Section, ToggleRow } from '@/components/Form';
import { QrCode } from '@/components/QrCode';
import { QrScanner } from '@/components/QrScanner';
import { SegmentedControl } from '@/components/SegmentedControl';
import { SyncIcon } from '@/components/SyncIcon';
import { anywhereRoutes, canAnywhere, canHost, hostSettings, type HostView } from '@/lib/devices/host';
import { devicePairingFromParams, endPairCode, makePairCode, pairDevice, parseDeviceLink, setAccess, unpair, type PairLink } from '@/lib/devices/pairing';
import { useReach, type Reach } from '@/lib/devices/reach';
import { syncNow, syncWith, useSyncStatus, type SyncStatus } from '@/lib/devices/sync';
import { formatBytes } from '@/lib/local/device';
import { useTheme } from '@/lib/theme';
import { isDesktop, pickPaths } from '@/platform/desktop';
import { handleFor, useDevices, type DeviceAccess, type PairedDevice } from '@/store/devices';

const ACCESS: { value: DeviceAccess; label: string }[] = [
  { value: 'full', label: 'Full access' },
  { value: 'sync', label: 'Sync only' },
];
const ACCESS_NOTES: Record<DeviceAccess, string> = {
  full: 'Each device can run chats on the other, with its models, files and commands. Chats, files and settings sync.',
  sync: 'Chats, files and settings sync. Neither device can run anything on the other.',
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function ago(ms?: number) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

const iconOf = (d: PairedDevice) => (d.platform === 'android' || d.platform === 'ios' ? 'smartphone' : d.platform === 'server' ? 'server' : 'monitor');

/**
 * Settings → Devices: pairs this device with others by a QR code or link that either can show, and
 * lists the paired ones with how syncing with them is going.
 */
export default function DevicesScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ pair?: string }>();
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState('');
  const [showing, setShowing] = useState(false);
  const handled = useRef<string | undefined>(undefined);
  const paired = useDevices((s) => s.devices.length > 0);

  const pair = useCallback(async (link: PairLink) => {
    setPairing(link.name);
    try {
      const device = await pairDevice(link);
      notify(`Paired with ${device.name}`, useDevices.getState().autoSync ? 'Chats, files and settings sync whenever both devices can reach each other.' : undefined);
    } catch (e) {
      notify(`Couldn’t pair with ${link.name}`, errorText(e));
    } finally {
      setPairing('');
    }
  }, []);

  // A link opened from outside the app (the camera, a message) lands here.
  useEffect(() => {
    if (!params.pair || handled.current === params.pair) return;
    handled.current = params.pair;
    let link: PairLink | null = null;
    let problem = 'That link isn’t from Clanker’s Add a device.';
    try {
      link = devicePairingFromParams(JSON.parse(params.pair));
    } catch (e) {
      problem = errorText(e);
    }
    // Asked first: a link can come from anywhere, and the other device gets what it's paired for.
    if (link) confirmPairing(link, (l) => void pair(l));
    else notify('Can’t use that link', problem);
  }, [params.pair, pair]);

  /** Whether the text was a pairing link. One that can't be used says why. */
  const read = (text: string, then: (link: PairLink) => void) => {
    try {
      const link = parseDeviceLink(text);
      if (!link) return false;
      then(link);
    } catch (e) {
      notify('Can’t use that code', errorText(e));
    }
    return true;
  };

  const openLink = () =>
    prompt({
      title: 'Open a pairing link',
      message: 'On the other device, go to Settings → Devices → Add a device and copy its link.',
      placeholder: 'clanker://pair?kind=device…',
      confirmLabel: 'Pair',
      onSubmit: (text) => {
        if (!read(text, (link) => void pair(link))) notify('That isn’t a pairing link', 'Copy the whole link from the other device.');
      },
    });

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <PairedDevices />

      {showing ? (
        <PairingCode onDone={() => setShowing(false)} />
      ) : (
        <Section
          title={paired ? 'Pair another device' : undefined}
          footer="One device shows a code, the other scans it or opens its link. Both need to be on the same network, or on a VPN such as Tailscale."
        >
          {canHost() && <Row icon="plus" title="Add a device" detail="Show a QR code and link here" onPress={() => setShowing(true)} disabled={!!pairing} />}
          {Platform.OS !== 'web' && <Row icon="camera" title="Scan a code" detail="From the other device’s screen" onPress={() => setScanning(true)} disabled={!!pairing} />}
          <Row icon="link" title="Open a link" detail="Copied from the other device" onPress={openLink} disabled={!!pairing} />
        </Section>
      )}
      {!!pairing && (
        <View style={styles.busy}>
          <ActivityIndicator color={colors.textSecondary} />
          <Text style={{ color: colors.textSecondary }}>Pairing with {pairing}…</Text>
        </View>
      )}

      {paired && <Syncing />}
      {isDesktop() && <ThisComputer />}

      {Platform.OS !== 'web' && (
        <QrScanner
          visible={scanning}
          onClose={() => setScanning(false)}
          hint="Point the camera at the code in Settings → Devices on the other device."
          onScan={(data) => {
            const known = read(data, (link) => void pair(link));
            if (known) setScanning(false);
            return known;
          }}
        />
      )}
    </ScrollView>
  );
}

function confirmPairing(link: PairLink, then: (link: PairLink) => void) {
  confirm({
    title: `Pair with ${link.name}?`,
    message: `${ACCESS_NOTES[link.access]}\n\nOnly do this with a device of your own.`,
    confirmLabel: 'Pair',
    onConfirm: () => then(link),
  });
}

// ---- Showing a code --------------------------------------------------------------------------

function PairingCode({ onDone }: { onDone: () => void }) {
  const { colors } = useTheme();
  const [access, setAccess] = useState<DeviceAccess>('full');
  const [code, setCode] = useState<{ link: string; until: number } | null>(null);
  const [error, setError] = useState('');
  const [left, setLeft] = useState(0);

  useEffect(() => {
    let stale = false;
    makePairCode(access).then(
      (made) => {
        if (stale) return;
        setCode(made);
        setLeft(Math.ceil((made.until - Date.now()) / 60_000));
        setError('');
      },
      (e) => !stale && setError(errorText(e))
    );
    return () => {
      stale = true;
    };
  }, [access]);
  useEffect(() => () => void endPairCode(), []);

  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil((code.until - Date.now()) / 60_000))), 5000);
    return () => clearInterval(timer);
  }, [code]);

  // The device that used the code shows up among the paired ones.
  useEffect(() => {
    const before = new Map(useDevices.getState().devices.map((d) => [d.id, d.pairedAt]));
    return useDevices.subscribe((s) => {
      const device = s.devices.find((d) => before.get(d.id) !== d.pairedAt);
      if (!device) return;
      onDone();
      notify(`Paired with ${device.name}`, s.autoSync ? 'Chats, files and settings sync whenever both devices can reach each other.' : undefined);
    });
  }, [onDone]);

  const expired = !!code && left <= 0;
  return (
    <View style={[styles.code, { backgroundColor: colors.surface }]}>
      <View style={styles.access}>
        <SegmentedControl
          options={ACCESS}
          value={access}
          onChange={(value) => {
            setCode(null);
            setAccess(value);
          }}
        />
        <Text style={[styles.note, { color: colors.textSecondary }]}>{ACCESS_NOTES[access]}</Text>
      </View>
      {error ? (
        <Text style={[styles.note, { color: colors.danger }]}>{error}</Text>
      ) : code && !expired ? (
        <>
          <QrCode text={code.link} size={232} label="Pairing code for the other device to scan" />
          <Text style={[styles.note, { color: colors.textSecondary }]}>
            On the other device, go to Settings → Devices and scan this, or open its link. It works once, for {left} more minute{left === 1 ? '' : 's'}.
          </Text>
        </>
      ) : expired ? (
        <Text style={[styles.note, { color: colors.textSecondary }]}>This code has run out. Close it and add the device again.</Text>
      ) : (
        <ActivityIndicator style={styles.waiting} color={colors.textSecondary} />
      )}
      <View style={styles.buttons}>
        {code && !expired && <Button icon="copy" label="Copy link" onPress={() => void Clipboard.setStringAsync(code.link)} />}
        {code && !expired && Platform.OS !== 'web' && <Button icon="share" label="Share" onPress={() => void Share.share({ message: code.link }).catch(() => {})} />}
        <Button label="Close" onPress={onDone} />
      </View>
    </View>
  );
}

function Button({ icon, label, onPress }: { icon?: 'copy' | 'share'; label: string; onPress: () => void }) {
  const { colors } = useTheme();
  const [done, setDone] = useState(false);
  return (
    <Pressable
      onPress={() => {
        onPress();
        if (icon === 'copy') {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        }
      }}
      accessibilityRole="button"
      style={({ pressed }) => [styles.button, { borderColor: colors.border }, pressed && { opacity: 0.6 }]}
    >
      {icon && <Feather name={done ? 'check' : icon} size={15} color={colors.text} />}
      <Text style={{ color: colors.text, fontWeight: '500' }}>{done ? 'Copied' : label}</Text>
    </Pressable>
  );
}

// ---- Paired devices ----------------------------------------------------------------------------

function statusOf(d: PairedDevice, reach: Reach | undefined, sync: SyncStatus | undefined, autoSync: boolean, route?: 'direct' | 'relay') {
  if (sync?.running && sync.moving && sync.progress) {
    const { bytes, size, speed, remaining } = sync.progress;
    const pending = remaining ? ` · ${remaining} file${remaining === 1 ? '' : 's'} left in folder` : '';
    return `Syncing ${formatBytes(bytes)} / ${formatBytes(size)} · ${formatBytes(speed)}/s${pending}`;
  }
  const parts = [
    reach?.problem ?? (reach?.online ? 'Online' : `Offline · last seen ${ago(d.lastSeen)}`),
    ...(reach?.online && route ? [route === 'direct' ? 'Internet, direct' : 'Internet, through a relay'] : []),
    d.access === 'full' ? 'Full access' : 'Sync only',
  ];
  if (d.platform !== 'server') {
    if (sync?.running && sync.moving) parts.push('Syncing…');
    else if (sync?.error) parts.push(`Sync failed: ${sync.error}`);
    else if (sync?.at) parts.push(`Synced ${ago(sync.at)}`);
    else if (!autoSync) parts.push('Not synced yet');
  }
  return parts.join(' · ');
}

function PairedDevices() {
  const { colors } = useTheme();
  const devices = useDevices((s) => s.devices);
  const autoSync = useDevices((s) => s.autoSync);
  const reach = useReach();
  const sync = useSyncStatus((s) => s.devices);
  const anywhere = useDevices((s) => s.anywhere);
  const [routes, setRoutes] = useState<Awaited<ReturnType<typeof anywhereRoutes>>>({});
  useFocusEffect(
    useCallback(() => {
      if (!anywhere) return setRoutes({});
      const look = () => void anywhereRoutes().then(setRoutes, () => setRoutes({}));
      look();
      const timer = setInterval(look, 5000);
      return () => clearInterval(timer);
    }, [anywhere])
  );
  // "5 min ago" moves on while the screen is open.
  const [, tick] = useState(0);
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => tick((n) => n + 1), 30_000);
      return () => clearInterval(timer);
    }, [])
  );

  if (!devices.length) return null;
  return (
    <Section title="Paired devices">
      {devices.map((d) => {
        const status = sync[d.id];
        return (
          <Row
            key={d.id}
            icon={iconOf(d)}
            title={d.name}
            detail={statusOf(d, reach[d.id], status, autoSync, routes[d.id])}
            trailing={
              status?.running && status.moving
                ? () => <SyncIcon size={17} color={colors.textSecondary} />
                : reach[d.id]?.online
                  ? () => <View style={[styles.dot, { backgroundColor: colors.success }]} />
                  : undefined
            }
            onPress={() => deviceMenu(d)}
          />
        );
      })}
    </Section>
  );
}

function deviceMenu(d: PairedDevice) {
  const { update, devices } = useDevices.getState();
  const computer = d.platform !== 'android' && d.platform !== 'ios';
  const online = !!useReach.getState()[d.id]?.online;
  const choices: Choice[] = [];
  if (d.platform !== 'server') {
    choices.push({
      label: 'Sync now',
      detail: online ? undefined : 'It can’t be reached right now',
      icon: { feather: 'refresh-cw' },
      onPress: () => void syncWith(d.id, undefined, true).catch((e) => notify(`Couldn’t sync with ${d.name}`, errorText(e))),
    });
  }
  choices.push({
    label: 'What it may do here',
    detail: d.access === 'full' ? 'Full access' : 'Sync only',
    icon: { feather: 'shield' },
    onPress: () =>
      choose({
        title: `What ${d.name} may do here`,
        message: `What this device may do there is set on ${d.name}: ${d.permission === 'full' ? 'full access' : d.permission === 'ask' ? 'asks before changes' : 'sync only'}.`,
        choices: ACCESS.map(({ value, label }) => ({
          label,
          detail: value === 'full' ? 'Run chats here, with this device’s models, files and commands' : 'Only keep chats, files and settings in step',
          icon: { feather: value === 'full' ? 'unlock' : 'lock' } as Choice['icon'],
          selected: d.access === value,
          onPress: () => void setAccess(d.id, value).catch((e) => notify('Couldn’t change that', errorText(e))),
        })),
      }),
  });
  if (computer && d.permission === 'full') {
    choices.push({
      label: d.askFirst ? 'Stop asking before changes' : 'Ask before changes',
      detail: `When the agent changes files or runs commands on ${d.name}`,
      icon: { feather: 'help-circle' },
      onPress: () => update(d.id, { askFirst: !d.askFirst }),
    });
  }
  if (computer) {
    choices.push({
      label: 'Change its short name',
      detail: `The agent writes ${d.handle}: before paths on it`,
      icon: { feather: 'edit-2' },
      onPress: () =>
        prompt({
          title: 'Short name',
          message: `What the agent writes before a path on ${d.name}, as in ${d.handle}:C:/notes.txt.`,
          initial: d.handle,
          confirmLabel: 'Save',
          maxLength: 16,
          onSubmit: (text) => update(d.id, { handle: handleFor(text, devices.filter((x) => x.id !== d.id).map((x) => x.handle)) }),
        }),
    });
  }
  choices.push({
    label: 'Unpair',
    icon: { feather: 'trash-2' },
    onPress: () =>
      confirm({
        title: `Unpair ${d.name}?`,
        message: `Both devices keep the chats they have, and stop syncing.${online ? '' : ` ${d.name} can’t be reached right now, so unpair this device there too.`}`,
        confirmLabel: 'Unpair',
        destructive: true,
        onConfirm: () => void unpair(d.id),
      }),
  });
  choose({
    title: d.name,
    message: computer && d.folders.length ? `Folders it shares: ${d.folders.map((f) => f.path).join(', ')}` : undefined,
    choices,
  });
}

// ---- Syncing -----------------------------------------------------------------------------------

function Syncing() {
  const { colors } = useTheme();
  const { autoSync, stayReachable, anywhere, setAutoSync, setStayReachable, setAnywhere } = useDevices();
  const status = useSyncStatus((s) => s.devices);
  const busy = Object.values(status).some((d) => d.running && d.moving);
  const syncing = (
    <Section
      title="Syncing"
      footer="Chats, their files, projects, providers, memories, skills, plugins and agent settings sync directly between your devices. Subscriptions and plugin accounts are signed in on each device, and projects in a folder of your own stay on their computer. A chat’s menu can stop its syncing."
    >
      <ToggleRow icon="repeat" title="Sync automatically" detail="Whenever the devices can reach each other" value={autoSync} onValueChange={setAutoSync} />
      <Row
        icon="refresh-cw"
        title={busy ? 'Syncing…' : 'Sync now'}
        chevron={false}
        disabled={busy}
        trailing={busy ? () => <SyncIcon size={17} color={colors.textSecondary} /> : undefined}
        onPress={() =>
          void syncNow().then(
            () => {
              const failed = useDevices.getState().devices.filter((d) => d.platform !== 'server' && !useReach.getState()[d.id]?.online);
              if (failed.length) notify(`Can’t reach ${failed.map((d) => d.name).join(', ')}`, 'Open Clanker there, and check that both devices are on the same network.');
            },
            (e) => notify('Couldn’t sync', errorText(e))
          )
        }
      />
      {Platform.OS === 'android' && (
        <ToggleRow
          icon="radio"
          title="Stay reachable in background"
          detail="Other devices can sync and run chats here while Clanker is closed. Shows a notification and uses some battery."
          value={stayReachable}
          onValueChange={setStayReachable}
        />
      )}
    </Section>
  );
  if (!canAnywhere()) return syncing;
  return (
    <>
      {syncing}
      <Section
        title="Experimental"
        footer="Connects your devices without a VPN or the same network. Turn it on here and on the other device while they can reach each other, so each learns how to find the other. They find each other through public servers of iroh, the library that does this, which see when and from where your devices connect. What your devices send stays encrypted between them, also when it goes through a relay."
      >
        <ToggleRow icon="globe" title="Connect from any network" detail="Also when the devices aren’t on the same Wi-Fi or VPN" value={anywhere} onValueChange={setAnywhere} />
      </Section>
    </>
  );
}

// ---- This computer (desktop app) --------------------------------------------------------------

function ThisComputer() {
  const { colors } = useTheme();
  const [view, setView] = useState<HostView | null>(null);
  const [name, setName] = useState('');
  const [port, setPort] = useState('');
  const [error, setError] = useState('');

  const apply = useCallback((v: HostView) => {
    setView(v);
    setName(v.name);
    setPort(String(v.lanPort));
  }, []);
  useFocusEffect(
    useCallback(() => {
      hostSettings().then(apply, (e) => setError(errorText(e)));
    }, [apply])
  );

  const save = async (patch: Parameters<typeof hostSettings>[0]) => {
    try {
      apply(await hostSettings(patch));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  };
  const addFolder = async () => {
    const picked = await pickPaths({ kind: 'folder', title: 'Share a folder with paired devices' }).catch(() => []);
    if (!picked.length || !view) return;
    const path = picked[0].path.replace(/\\/g, '/');
    if (view.folders.some((f) => f.path.toLowerCase() === path.toLowerCase())) return;
    await save({ folders: [...view.folders, { path, label: picked[0].name }] });
  };

  if (!view) return error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : null;
  return (
    <Disclosure title="Advanced">
      <Section
        title="Shared folders"
        footer="On paired devices with full access, the agent can work in these folders from a chat that runs there. Chats that run on this computer don’t need them."
      >
        {view.folders.map((f) => (
          <Row
            key={f.path}
            icon="folder"
            title={f.label}
            detail={f.path}
            trailing={() => (
              <Pressable hitSlop={10} onPress={() => void save({ folders: view.folders.filter((x) => x.path !== f.path) })} accessibilityLabel={`Stop sharing ${f.label}`}>
                <Feather name="x" size={18} color={colors.textTertiary} />
              </Pressable>
            )}
          />
        ))}
        <Row icon="plus" title="Share a folder" tint="link" chevron={false} onPress={addFolder} />
      </Section>
      <Section
        title="This computer"
        footer={
          view.lan.listening
            ? `Paired devices reach it at ${view.addresses.join(', ') || `port ${view.lanPort}`}.`
            : view.lan.error
              ? `Other devices can’t reach it: ${view.lan.error}`
              : 'It starts listening once a device is paired.'
        }
      >
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: colors.textTertiary }]}>Name</Text>
          <Input value={name} onChangeText={setName} onBlur={() => name.trim() && name !== view.name && void save({ name })} maxLength={60} />
        </View>
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: colors.textTertiary }]}>Port</Text>
          <Input
            value={port}
            onChangeText={(t) => setPort(t.replace(/\D/g, ''))}
            onBlur={() => Number(port) !== view.lanPort && Number(port) > 0 && void save({ lanPort: Number(port) })}
            keyboardType="number-pad"
            maxLength={5}
          />
        </View>
      </Section>
      {!!error && <Text style={[styles.error, { color: colors.danger }]}>{error}</Text>}
    </Disclosure>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  busy: { flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center', paddingVertical: 16 },
  error: { marginHorizontal: 16, marginBottom: 16, fontSize: 13 },
  field: { paddingHorizontal: 16, paddingVertical: 10, gap: 6 },
  fieldLabel: { fontSize: 13 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  code: { borderRadius: 14, padding: 20, alignItems: 'center', gap: 16, marginBottom: 24 },
  access: { width: '100%', maxWidth: 420, gap: 10 },
  note: { fontSize: 13, lineHeight: 18, textAlign: 'center', maxWidth: 420 },
  waiting: { height: 232 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
});
