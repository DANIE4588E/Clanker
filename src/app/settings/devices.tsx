import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { choose, confirm, notify, prompt } from '@/components/Dialogs';
import { Input, Row, Section, ToggleRow } from '@/components/Form';
import { QrScanner } from '@/components/QrScanner';
import { RemoteDevice } from '@/lib/devices/client';
import { syncWith, useSyncStatus } from '@/lib/devices/sync';
import { devicePairingFromParams, pairDevice, parseDeviceLink, type DevicePairing } from '@/lib/devices/pairing';
import { useTheme } from '@/lib/theme';
import { isDesktop, localJson, pickPaths } from '@/platform/desktop';
import { handleFor, useDevices, type DevicePermission, type PairedDevice } from '@/store/devices';

type HostPeer = {
  id: string;
  name: string;
  permission: DevicePermission;
  createdAt: number;
  lastSeen: number;
  joined: boolean;
  platform?: string | null;
};
type HostView = {
  deviceId: string;
  name: string;
  os: string;
  shell: string;
  lanEnabled: boolean;
  lanPort: number;
  lan: { listening: boolean; port: number; error?: string | null };
  addresses: string[];
  folders: { path: string; label: string }[];
  peers: HostPeer[];
};
type PairCode = { peerId: string; link: string; svg: string };

const PERMISSIONS: { value: DevicePermission; title: string; detail: string }[] = [
  { value: 'read', title: 'Read only', detail: 'Read and search the shared folders' },
  { value: 'ask', title: 'Ask first', detail: 'Changes and commands need a yes on that device' },
  { value: 'full', title: 'Full access', detail: 'Change files and run commands in the shared folders' },
];
const permissionTitle = (p: DevicePermission) => PERMISSIONS.find((x) => x.value === p)!.title;

function ago(ms?: number) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Devices: in the desktop app, what this computer shares with paired devices; everywhere, the
 * computers this app may use. Paired computers lend the agent their shared folders and shell
 * (`handle:path` in tools), sync chats, and can take over a turn.
 */
export default function DevicesScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ pair?: string }>();
  const [scanning, setScanning] = useState(false);
  const [pairing, setPairing] = useState(false);
  const handled = useRef<string | undefined>(undefined);

  const add = useCallback(async (code: DevicePairing) => {
    setPairing(true);
    try {
      const device = await pairDevice(code);
      notify(`Paired with ${device.name}`, `The agent can use it as ${device.handle}: paths like ${device.handle}:${device.folders[0]?.path ?? 'C:/folder'}/notes.txt.`);
    } catch (e) {
      notify("Couldn't pair", errorText(e));
    } finally {
      setPairing(false);
    }
  }, []);

  // A pairing link opened from outside the app (camera, another app) lands here.
  useEffect(() => {
    if (!params.pair || handled.current === params.pair) return;
    handled.current = params.pair;
    try {
      const code = devicePairingFromParams(JSON.parse(params.pair));
      // After this render, since pairing shows its progress.
      if (code) setTimeout(() => void add(code), 0);
      else notify('Not a pairing code', 'That link isn’t a device pairing code from Clanker on a computer.');
    } catch {}
  }, [params.pair, add]);

  const pasteLink = () =>
    prompt({
      title: 'Pair with a computer',
      message: 'In Clanker on that computer, open Settings → Devices → Pair a device, copy the link and paste it here.',
      placeholder: 'clanker://pair?kind=device…',
      confirmLabel: 'Pair',
      onSubmit: (text) => {
        const code = parseDeviceLink(text);
        if (code) void add(code);
        else notify('Not a pairing code', 'Copy the whole link from the computer’s pairing code.');
      },
    });

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {isDesktop() && <ThisComputer />}
      <PairedDevices />
      <Section footer="Pairing codes come from Clanker on a computer: Settings → Devices → Pair a device. Both devices need the same network (or a VPN such as Tailscale).">
        {Platform.OS !== 'web' && <Row icon="camera" title="Scan a pairing code" onPress={() => setScanning(true)} disabled={pairing} />}
        <Row icon="link" title="Paste a pairing link" onPress={pasteLink} disabled={pairing} />
      </Section>
      {pairing && (
        <View style={styles.busy}>
          <ActivityIndicator color={colors.textSecondary} />
          <Text style={{ color: colors.textSecondary }}>Pairing…</Text>
        </View>
      )}
      {Platform.OS !== 'web' && (
        <QrScanner
          visible={scanning}
          onClose={() => setScanning(false)}
          hint="Point the camera at the pairing code in Clanker on the computer."
          onScan={(data) => {
            const code = parseDeviceLink(data);
            if (code) {
              setScanning(false);
              void add(code);
            }
            return !!code;
          }}
        />
      )}
    </ScrollView>
  );
}

// ---- Computers this app uses -----------------------------------------------------------------

function PairedDevices() {
  const devices = useDevices((s) => s.devices);
  const sync = useSyncStatus();
  const [online, setOnline] = useState<Record<string, boolean | undefined>>({});

  const check = useCallback(() => {
    for (const d of useDevices.getState().devices) {
      setOnline((o) => ({ ...o, [d.id]: undefined }));
      new RemoteDevice(d)
        .info(undefined, true)
        .then(() => setOnline((o) => ({ ...o, [d.id]: true })))
        .catch(() => setOnline((o) => ({ ...o, [d.id]: false })));
    }
  }, []);
  useFocusEffect(check);

  if (!devices.length) return null;
  return (
    <Section title="Computers this app can use">
      {devices.map((d) => (
        <Row
          key={d.id}
          icon="monitor"
          title={`${d.name}  ·  ${d.handle}`}
          detail={[
            online[d.id] === undefined ? 'Checking…' : online[d.id] ? 'Online' : `Offline · last seen ${ago(d.lastSeen)}`,
            permissionTitle(d.permission),
            d.folders.length ? `${d.folders.length} shared folder${d.folders.length === 1 ? '' : 's'}` : 'No folders shared',
            !d.sync
              ? 'Sync off'
              : sync[d.id]?.running
                ? 'Syncing…'
                : sync[d.id]?.error
                  ? `Sync: ${sync[d.id]!.error}`
                  : sync[d.id]?.at
                    ? `Synced ${ago(sync[d.id]!.at)}`
                    : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          onPress={() => deviceMenu(d, check)}
        />
      ))}
    </Section>
  );
}

function deviceMenu(d: PairedDevice, recheck: () => void) {
  const { update, remove, devices } = useDevices.getState();
  choose({
    title: d.name,
    message: [
      `The agent writes paths on it as ${d.handle}:path.`,
      d.folders.length ? `Shared: ${d.folders.map((f) => f.path).join(', ')}` : 'It shares no folders yet; add them in Clanker there.',
      `Access: ${permissionTitle(d.permission)} (set on that computer).`,
    ].join('\n'),
    choices: [
      { label: 'Check connection', icon: { feather: 'activity' }, onPress: recheck },
      ...(d.sync
        ? [
            {
              label: 'Sync chats now',
              icon: { feather: 'refresh-cw' as const },
              onPress: () =>
                void syncWith(d).then(
                  () => {
                    const st = useSyncStatus.getState()[d.id];
                    notify('Chats synced', `${st?.pulled ?? 0} brought here, ${st?.pushed ?? 0} sent to ${d.name}.`);
                  },
                  (e) => notify("Couldn't sync", errorText(e))
                ),
            },
          ]
        : []),
      ...(d.permission === 'full'
        ? [
            {
              label: d.askFirst ? 'Stop asking before changes' : 'Ask before changes',
              icon: { feather: 'shield' as const },
              onPress: () => update(d.id, { askFirst: !d.askFirst }),
            },
          ]
        : []),
      { label: d.sync ? 'Stop syncing chats' : 'Sync chats', icon: { feather: 'repeat' }, onPress: () => update(d.id, { sync: !d.sync }) },
      {
        label: 'Change handle',
        icon: { feather: 'edit-2' },
        onPress: () =>
          prompt({
            title: 'Handle',
            message: 'What the agent writes before a path on this computer, as in pc:C:/notes.txt.',
            initial: d.handle,
            confirmLabel: 'Save',
            maxLength: 16,
            onSubmit: (text) => {
              const handle = handleFor(text, devices.filter((x) => x.id !== d.id).map((x) => x.handle));
              update(d.id, { handle });
            },
          }),
      },
      {
        label: 'Forget this computer',
        icon: { feather: 'trash-2' },
        onPress: () =>
          confirm({
            title: `Forget ${d.name}?`,
            message: 'The agent can no longer use it, and chats stop syncing with it. To let it in again, pair it again.',
            confirmLabel: 'Forget',
            destructive: true,
            onConfirm: () => remove(d.id),
          }),
      },
    ],
  });
}

// ---- This computer (desktop app) -----------------------------------------------------------

function ThisComputer() {
  const { colors } = useTheme();
  const [view, setView] = useState<HostView | null>(null);
  const [code, setCode] = useState<PairCode | null>(null);
  const [name, setName] = useState('');
  const [port, setPort] = useState('');
  const [error, setError] = useState('');

  const apply = useCallback((v: HostView) => {
    setView(v);
    setName(v.name);
    setPort(String(v.lanPort));
  }, []);
  const refresh = useCallback(() => {
    localJson<HostView>('/local/host', undefined, 'GET').then(apply, (e) => setError(errorText(e)));
  }, [apply]);
  useFocusEffect(refresh);

  // While a code is up, watch for the device that uses it.
  useEffect(() => {
    if (!code) return;
    const timer = setInterval(async () => {
      const v = await localJson<HostView>('/local/host', undefined, 'GET').catch(() => null);
      if (!v) return;
      setView(v);
      if (v.peers.find((p) => p.id === code.peerId)?.joined) setCode(null);
    }, 2000);
    return () => clearInterval(timer);
  }, [code]);

  const save = async (patch: Partial<Pick<HostView, 'name' | 'lanEnabled' | 'lanPort' | 'folders'>>) => {
    try {
      apply(await localJson<HostView>('/local/host/settings', patch));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  };
  const editPeer = async (body: { id: string; permission?: DevicePermission; remove?: boolean; name?: string }) => {
    try {
      apply(await localJson<HostView>('/local/host/peer', body));
    } catch (e) {
      notify('Something went wrong', errorText(e));
    }
  };

  const addFolder = async () => {
    const picked = await pickPaths({ kind: 'folder', title: 'Share a folder with paired devices' }).catch(() => []);
    if (!picked.length || !view) return;
    const path = picked[0].path.replace(/\\/g, '/');
    if (view.folders.some((f) => f.path.toLowerCase() === path.toLowerCase())) return;
    await save({ folders: [...view.folders, { path, label: picked[0].name }] });
  };

  const newCode = async () => {
    if (!view?.lanEnabled) await save({ lanEnabled: true });
    try {
      setCode(await localJson<PairCode>('/local/host/pair', { permission: 'ask' }));
    } catch (e) {
      notify("Couldn't make a code", errorText(e));
    }
  };

  const peerMenu = (p: HostPeer) =>
    choose({
      title: p.name,
      message: `Paired ${ago(p.createdAt)}, last used ${ago(p.lastSeen)}. What it may do in the shared folders:`,
      choices: [
        ...PERMISSIONS.map((x) => ({
          label: `${x.title}${x.value === p.permission ? '  ✓' : ''}`,
          icon: { feather: (x.value === 'read' ? 'eye' : x.value === 'ask' ? 'help-circle' : 'unlock') as 'eye' },
          onPress: () => void editPeer({ id: p.id, permission: x.value }),
        })),
        {
          label: 'Unpair',
          icon: { feather: 'trash-2' },
          onPress: () =>
            confirm({
              title: `Unpair ${p.name}?`,
              message: 'It can no longer use this computer or sync chats with it.',
              confirmLabel: 'Unpair',
              destructive: true,
              onConfirm: () => void editPeer({ id: p.id, remove: true }),
            }),
        },
      ],
    });

  if (!view) {
    return error ? <Text style={[styles.error, { color: colors.danger }]}>{error}</Text> : <ActivityIndicator style={styles.busy} color={colors.textSecondary} />;
  }
  const lanDetail = !view.lanEnabled
    ? 'Off: only this app can use this computer'
    : view.lan.listening
      ? `On at ${view.addresses.join(', ') || `port ${view.lanPort}`}`
      : view.lan.error
        ? `Not listening: ${view.lan.error}`
        : 'Starting…';
  const peers = view.peers.filter((p) => p.joined);

  return (
    <>
      <Section title="This computer" footer="Paired devices reach only the folders shared here. Their agent can read them, and change them or run commands there if you allow it.">
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: colors.textTertiary }]}>Name</Text>
          <Input value={name} onChangeText={setName} onBlur={() => name.trim() && name !== view.name && void save({ name })} maxLength={60} />
        </View>
        <ToggleRow icon="wifi" title="Let paired devices use this computer" detail={lanDetail} value={view.lanEnabled} onValueChange={(v) => void save({ lanEnabled: v })} />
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

      <Section title="Shared folders">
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
        <Row icon="plus" title="Share a folder" tint="link" onPress={addFolder} />
      </Section>

      <Section title="Devices that use this computer">
        {peers.map((p) => (
          <Row
            key={p.id}
            icon={p.platform === 'ios' || p.platform === 'android' ? 'smartphone' : 'monitor'}
            title={p.name}
            detail={`${permissionTitle(p.permission)} · last used ${ago(p.lastSeen)}`}
            onPress={() => peerMenu(p)}
          />
        ))}
        <Row icon="maximize" title="Pair a device" tint="link" onPress={newCode} />
      </Section>

      {code && (
        <View style={[styles.code, { backgroundColor: colors.surface }]}>
          {/* Base64, not `;utf8,`: react-native-web URI-encodes a utf8 SVG data URI itself, so
              encoding it here too broke the image. The SVG is ASCII, so btoa is safe. */}
          <Image source={{ uri: `data:image/svg+xml;base64,${btoa(code.svg)}` }} style={styles.qr} />
          <Text style={[styles.codeText, { color: colors.textSecondary }]}>
            Scan this with Clanker on your phone (Settings → Devices → Scan a pairing code), or copy the link to another computer. It works once, for 30 minutes. New devices start on “Ask first”.
          </Text>
          <View style={styles.codeButtons}>
            <Pressable onPress={() => void Clipboard.setStringAsync(code.link)} style={[styles.button, { borderColor: colors.border }]}>
              <Feather name="copy" size={15} color={colors.text} />
              <Text style={{ color: colors.text }}>Copy link</Text>
            </Pressable>
            <Pressable onPress={() => setCode(null)} style={[styles.button, { borderColor: colors.border }]}>
              <Text style={{ color: colors.text }}>Done</Text>
            </Pressable>
          </View>
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  busy: { flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center', paddingVertical: 16 },
  error: { marginHorizontal: 16, marginBottom: 16, fontSize: 13 },
  field: { paddingHorizontal: 16, paddingVertical: 10, gap: 6 },
  fieldLabel: { fontSize: 13 },
  code: { borderRadius: 14, padding: 20, alignItems: 'center', gap: 14, marginBottom: 24 },
  qr: { width: 240, height: 240, borderRadius: 8 },
  codeText: { fontSize: 13, lineHeight: 18, textAlign: 'center', maxWidth: 420 },
  codeButtons: { flexDirection: 'row', gap: 10 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
});
