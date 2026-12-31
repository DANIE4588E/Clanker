import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomInset } from '@/components/tabFrameContext';
import { browserSignIn, settleConnecting } from '@/components/PluginActions';
import { PluginTile } from '@/components/PluginIcon';
import { QrCode } from '@/components/QrCode';
import { talks } from '@/lib/agent/core';
import * as Haptics from '@/lib/haptics';
import {
  checkDeviceAuth,
  connectWithToken,
  needsClientSetup,
  openInBrowser,
  redirectRegistered,
  redirectUriFor,
  signInKind,
  startDeviceAuth,
  type DeviceSession,
} from '@/lib/plugins/auth';
import { pluginById, pluginGranted, type PluginDef } from '@/lib/plugins/catalog';
import { PROVIDERS, type TokenConfig } from '@/lib/plugins/providers';
import { cancelWhatsAppLink, hideLinkCode, linkWhatsApp, showLinkCode, whatsappStatus, type WhatsAppStatus } from '@/lib/whatsapp';
import { desktopConfig } from '@/platform/desktop';
import { useTheme } from '@/lib/theme';
import { AGENT_ID, useAgent } from '@/store/agent';
import { selfDeviceId } from '@/store/devices';
import { usePlugins } from '@/store/plugins';

type Mode = 'setup' | 'device' | 'token' | 'qr';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Connecting a plugin when it takes more than the system browser: a pasted token, GitHub's device
 * code, or (once, when the build has no OAuth client for the provider) setting one up. OAuth
 * sign-ins themselves open in the system browser straight from the plugin list.
 */
export default function ConnectScreen() {
  const { colors } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const plugin = pluginById(id);
  const done = useRef(false);
  // Set when the browser sign-in takes over; it settles the row's spinner itself.
  const handedOff = useRef(false);
  const [mode, setMode] = useState<Mode | null>(() => {
    if (!plugin || plugin.provider === 'none') return null;
    if (needsClientSetup(plugin.provider)) return 'setup';
    const kind = signInKind(plugin.provider);
    return kind === 'device' || kind === 'token' || kind === 'qr' ? kind : 'setup';
  });

  // The plugin's row spins while this is open, however it was opened.
  useEffect(() => {
    if (plugin && !usePlugins.getState().connecting) usePlugins.getState().setConnecting(plugin.id);
    return () => {
      if (!handedOff.current) settleConnecting(done.current);
    };
  }, [plugin]);

  if (!plugin || !mode) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <SheetHeader title="Connect" />
      </View>
    );
  }

  const finish = () => {
    if (!pluginGranted(plugin)) {
      throw new Error(`Access for ${plugin.title} wasn’t allowed. Try again and allow everything ${PROVIDERS[plugin.provider].title} asks for.`);
    }
    usePlugins.getState().install(plugin.id);
    done.current = true;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    router.back();
  };

  const afterSetup = () => {
    const kind = signInKind(plugin.provider);
    if (kind === 'oauth') {
      handedOff.current = true;
      router.back();
      void browserSignIn(plugin);
    } else setMode(kind === 'device' ? 'device' : 'token');
  };

  switch (mode) {
    case 'setup':
      return <ClientSetup plugin={plugin} onDone={afterSetup} />;
    case 'device':
      return <DeviceSignIn plugin={plugin} onSignedIn={finish} onUseToken={() => setMode('token')} />;
    case 'token':
      return <TokenSignIn plugin={plugin} onSignedIn={finish} />;
    case 'qr':
      return <WhatsAppLink plugin={plugin} onLinked={finish} />;
  }
}

function SheetHeader({ title }: { title: string }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.sheetHeader, { paddingTop: insets.top + 6, borderBottomColor: colors.border }]}>
      <Pressable onPress={() => router.back()} hitSlop={10} accessibilityLabel="Close" style={styles.headerButton}>
        <Feather name="x" size={24} color={colors.text} />
      </Pressable>
      <Text numberOfLines={1} style={[styles.sheetTitle, { color: colors.text }]}>
        {title}
      </Text>
      <View style={styles.headerButton} />
    </View>
  );
}

function Steps({ steps }: { steps: string[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.steps}>
      {steps.map((step, i) => (
        <View key={step} style={styles.step}>
          <View style={[styles.stepNumber, { backgroundColor: colors.surface }]}>
            <Text style={[styles.stepNumberText, { color: colors.text }]}>{i + 1}</Text>
          </View>
          <Text style={[styles.stepText, { color: colors.text }]}>{step}</Text>
        </View>
      ))}
    </View>
  );
}

function OpenButton({ label, url }: { label: string; url: string }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => void openInBrowser(url)}
      style={({ pressed }) => [styles.secondary, { borderColor: colors.border }, pressed && { opacity: 0.6 }]}
    >
      <Feather name="external-link" size={17} color={colors.text} />
      <Text style={[styles.secondaryText, { color: colors.text }]}>{label}</Text>
    </Pressable>
  );
}

// ---- Device code (GitHub) ---------------------------------------------------------------------

function DeviceSignIn({ plugin, onSignedIn, onUseToken }: { plugin: PluginDef; onSignedIn: () => void; onUseToken: () => void }) {
  const { colors } = useTheme();
  const bottomInset = useBottomInset();
  const provider = PROVIDERS[plugin.provider];
  const [session, setSession] = useState<DeviceSession | null>(null);
  const [failure, setFailure] = useState('');
  const [working, setWorking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const signedIn = useRef(onSignedIn);
  useEffect(() => {
    signedIn.current = onSignedIn;
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let current: DeviceSession | null = null;

    const check = async () => {
      if (!current || checking || controller.signal.aborted) return;
      checking = true;
      clearTimeout(timer);
      try {
        const result = await checkDeviceAuth(current, controller.signal);
        if (controller.signal.aborted) return;
        if ('account' in result) {
          setWorking(true);
          signedIn.current();
          return;
        }
        timer = setTimeout(check, result.wait * 1000);
      } catch (e) {
        if (!controller.signal.aborted) {
          setWorking(false);
          setFailure(message(e));
        }
      } finally {
        checking = false;
      }
    };

    // Timers can stall while GitHub's page is in front, so check as soon as the app is back.
    const sub = AppState.addEventListener('change', (state) => state === 'active' && void check());

    void (async () => {
      try {
        const s = await startDeviceAuth(plugin.provider);
        if (controller.signal.aborted) return;
        current = s;
        setSession(s);
        // Copied up front, so it's ready to paste on GitHub's page.
        await Clipboard.setStringAsync(s.userCode).catch(() => {});
        setCopied(true);
        void openInBrowser(s.verificationUri);
        timer = setTimeout(check, s.interval * 1000);
      } catch (e) {
        if (!controller.signal.aborted) setFailure(message(e));
      }
    })();

    return () => {
      controller.abort();
      clearTimeout(timer);
      sub.remove();
    };
  }, [plugin.provider, attempt]);

  const retry = () => {
    setSession(null);
    setFailure('');
    setWorking(false);
    setAttempt((n) => n + 1);
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <SheetHeader title={`Connect ${plugin.title}`} />
      <View style={[styles.form, { paddingBottom: bottomInset + 32 }]}>
        <PluginTile id={plugin.id} size={60} />
        <Text style={[styles.formTitle, { color: colors.text }]}>Enter this code on {provider.title}</Text>
        <Text style={[styles.formLead, { color: colors.textSecondary }]}>
          {session
            ? `${provider.title} opened in your browser. Sign in, paste the code and authorize Clanker, then come back here.`
            : 'Getting a code…'}
        </Text>

        <View style={[styles.codeCard, { backgroundColor: colors.surface }]}>
          <Text selectable style={[styles.code, { color: colors.text }]}>
            {session?.userCode ?? '····-····'}
          </Text>
          {session && (
            <Pressable
              onPress={() => {
                void Clipboard.setStringAsync(session.userCode);
                setCopied(true);
              }}
              hitSlop={8}
              style={[styles.copy, { backgroundColor: colors.chrome }]}
            >
              <Feather name={copied ? 'check' : 'copy'} size={15} color={colors.text} />
              <Text style={[styles.copyText, { color: colors.text }]}>{copied ? 'Copied' : 'Copy'}</Text>
            </Pressable>
          )}
        </View>

        {session && !failure && (
          <View style={styles.waiting}>
            <ActivityIndicator color={colors.textTertiary} />
            <Text style={[styles.waitingText, { color: colors.textSecondary }]}>{working ? 'Connecting…' : 'Waiting for you to authorize…'}</Text>
          </View>
        )}
        {!!failure && <Text style={[styles.failure, { color: colors.danger }]}>{failure}</Text>}

        {failure ? (
          <Pressable onPress={retry} style={({ pressed }) => [styles.cta, { backgroundColor: colors.text, opacity: pressed ? 0.8 : 1 }]}>
            <Text style={[styles.ctaText, { color: colors.background }]}>Get a new code</Text>
          </Pressable>
        ) : (
          session && <OpenButton label={`Open ${provider.title} again`} url={session.verificationUri} />
        )}

        <Pressable onPress={onUseToken} hitSlop={8} style={styles.textButton}>
          <Text style={[styles.textButtonLabel, { color: colors.link }]}>Use a token instead</Text>
        </Pressable>
      </View>
    </View>
  );
}

// ---- A code to scan or type in (WhatsApp) -----------------------------------------------------

/** WhatsApp shows the boxes for it as two halves. */
const halves = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

function WhatsAppLink({ plugin, onLinked }: { plugin: PluginDef; onLinked: () => void }) {
  const { colors } = useTheme();
  const bottomInset = useBottomInset();
  const [agreed, setAgreed] = useState(false);
  const [status, setStatus] = useState<WhatsAppStatus | null>(null);
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  // A phone can't scan its own screen, so there it starts with the number.
  const onPhone = !desktopConfig();
  const [byNumber, setByNumber] = useState(onPhone);
  const [number, setNumber] = useState('');
  /** The number a code was asked for. */
  const [phone, setPhone] = useState('');
  const [copied, setCopied] = useState(false);
  // The next link waits until the one before it is called off.
  const cancelling = useRef<Promise<void>>(Promise.resolve());
  const digits = number.replace(/\D/g, '');
  const whole = digits.length >= 8 && digits.length <= 15 && !digits.startsWith('0');
  // An agent on another device answers through that one's link.
  const watch = useAgent((s) => (s.agents[AGENT_ID]?.config.runOn === selfDeviceId() ? s.agents[AGENT_ID].config.watch : undefined));
  const does = watch && [watch.whatsapp && 'answer new messages without asking you first', talks({ watch }) && 'join in when anyone says “Clanker” in a chat'].filter(Boolean).join(', and ');
  const linked = useRef(onLinked);
  useEffect(() => {
    linked.current = onLinked;
  });

  useEffect(() => {
    if (!agreed || (byNumber && !phone)) return;
    let over = false;
    let shown = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const s = await whatsappStatus();
        if (over) return;
        if (s.state === 'connected') {
          over = true;
          usePlugins.getState().setAccount('whatsapp', { name: s.account ?? 'WhatsApp', scopes: [], connectedAt: Date.now() });
          linked.current();
          return;
        }
        setStatus(s);
        if (s.state === 'error' || s.state === 'loggedOut') {
          setFailure(s.error ?? 'The link didn’t work.');
          return;
        }
        if (s.account) setFailure('');
        else if (s.code && s.code !== shown) {
          shown = s.code;
          showLinkCode(halves(s.code));
        } else if (shown && !s.code) {
          // One entered at the last moment still goes through, so it keeps looking.
          setFailure('The code ran out.');
        }
        timer = setTimeout(look, 1000);
      } catch (e) {
        if (!over) setFailure(message(e));
      }
    };
    void cancelling.current.then(() => {
      if (!over) linkWhatsApp(byNumber ? phone : undefined).then(look, (e) => !over && setFailure(message(e)));
    });
    return () => {
      // Closed or tried again before it was linked. A link already made stays.
      if (!over) cancelling.current = cancelWhatsAppLink().catch(() => {});
      over = true;
      clearTimeout(timer);
      hideLinkCode();
    };
  }, [agreed, byNumber, phone, attempt]);

  const again = () => {
    setFailure('');
    setStatus(null);
    setCopied(false);
    setAttempt((n) => n + 1);
  };
  const change = (toNumber: boolean) => {
    setByNumber(toNumber);
    setPhone('');
    again();
  };
  const asking = byNumber && !phone;
  const scanned = !!status?.account;
  const code = byNumber ? status?.code : status?.qr;
  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <SheetHeader title={`Connect ${plugin.title}`} />
      <KeyboardAwareScrollView contentContainerStyle={[styles.form, { paddingBottom: bottomInset + 32 }]} keyboardShouldPersistTaps="handled">
        <PluginTile id={plugin.id} size={60} />
        <Text style={[styles.formTitle, { color: colors.text }]}>{!agreed ? 'Link your WhatsApp' : asking ? 'Your WhatsApp number' : byNumber ? 'Enter this code in WhatsApp' : 'Scan this with your phone'}</Text>
        {!agreed ? (
          <>
            <Text style={[styles.formLead, { color: colors.textSecondary }]}>
              Clanker links to your number like WhatsApp Web, so it can read your chats and write from your number.
            </Text>
            <View style={[styles.note, { backgroundColor: colors.surface }]}>
              <Feather name="alert-triangle" size={18} color={colors.danger} />
              <Text style={[styles.noteText, { color: colors.text }]}>
                WhatsApp has no official way to do this for personal numbers. This link is against its terms, and WhatsApp can suspend or ban your number for it. Automatic replies add to that risk.
              </Text>
            </View>
            <View style={[styles.note, { backgroundColor: colors.surface }]}>
              <Feather name="hard-drive" size={18} color={colors.textSecondary} />
              <Text style={[styles.noteText, { color: colors.text }]}>
                Your messages are kept {onPhone ? 'in this phone’s app storage' : 'unencrypted on this computer'} until you remove the plugin. What an agent reads goes to the model you use and into its chat, which may sync to your other devices.
              </Text>
            </View>
            {onPhone && (
              <View style={[styles.note, { backgroundColor: colors.surface }]}>
                <Feather name="smartphone" size={18} color={colors.textSecondary} />
                <Text style={[styles.noteText, { color: colors.text }]}>
                  New messages come in while Clanker is running. The ones you miss arrive when you open it again.
                </Text>
              </View>
            )}
            {!!does && (
              <View style={[styles.note, { backgroundColor: colors.surface }]}>
                <Feather name="corner-up-left" size={18} color={colors.textSecondary} />
                <Text style={[styles.noteText, { color: colors.text }]}>
                  Your always-on agent will {does}. You can turn that off in this plugin’s settings.
                </Text>
              </View>
            )}
            <Pressable onPress={() => setAgreed(true)} accessibilityRole="button" style={({ pressed }) => [styles.cta, { backgroundColor: colors.text, opacity: pressed ? 0.8 : 1 }]}>
              <Text style={[styles.ctaText, { color: colors.background }]}>Link anyway</Text>
            </Pressable>
          </>
        ) : asking ? (
          <>
            <Text style={[styles.formLead, { color: colors.textSecondary }]}>Enter the number you use WhatsApp with, starting with the country code. WhatsApp then gives you a code to link with.</Text>
            <View style={[styles.field, { backgroundColor: colors.surface }]}>
              <TextInput
                value={number}
                onChangeText={setNumber}
                placeholder="+65 9123 4567"
                placeholderTextColor={colors.textTertiary}
                keyboardType="phone-pad"
                autoComplete="tel"
                textContentType="telephoneNumber"
                accessibilityLabel="WhatsApp number with country code"
                autoFocus
                onSubmitEditing={() => whole && setPhone(digits)}
                style={[styles.fieldInput, { color: colors.text }]}
              />
            </View>
            <Pressable
              onPress={() => setPhone(digits)}
              disabled={!whole}
              accessibilityRole="button"
              style={({ pressed }) => [styles.cta, { backgroundColor: colors.text, opacity: !whole ? 0.4 : pressed ? 0.8 : 1 }]}
            >
              <Text style={[styles.ctaText, { color: colors.background }]}>Get a code</Text>
            </Pressable>
            <Pressable onPress={() => change(false)} hitSlop={8} accessibilityRole="button" style={styles.textButton}>
              <Text style={[styles.textButtonLabel, { color: colors.link }]}>{onPhone ? 'WhatsApp is on another phone' : 'Scan a code instead'}</Text>
            </Pressable>
          </>
        ) : (
          <>
            <Steps
              steps={
                byNumber
                  ? [
                      'Open WhatsApp and tap its notification about linking a device. Without one, go to Settings (on Android: ⋮) → Linked devices → Link a device → Link with phone number instead.',
                      'Enter this code.',
                      'Come back to Clanker.',
                    ]
                  : ['Open WhatsApp on your phone.', 'Go to Settings (on Android: ⋮) → Linked devices → Link a device.', 'Point the phone at this code.']
              }
            />
            {byNumber && status?.code && !failure && (
              <View style={[styles.codeCard, { backgroundColor: colors.surface }]}>
                <Text selectable style={[styles.code, { color: colors.text }]}>
                  {halves(status.code)}
                </Text>
                <Pressable
                  onPress={() => {
                    void Clipboard.setStringAsync(status.code!);
                    setCopied(true);
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  style={[styles.copy, { backgroundColor: colors.chrome }]}
                >
                  <Feather name={copied ? 'check' : 'copy'} size={15} color={colors.text} />
                  <Text style={[styles.copyText, { color: colors.text }]}>{copied ? 'Copied' : 'Copy'}</Text>
                </Pressable>
              </View>
            )}
            {!byNumber && status?.qr && !failure && (
              <View style={styles.qr}>
                <QrCode text={status.qr} size={264} label="Code to scan with WhatsApp on your phone" />
              </View>
            )}
            {failure ? (
              <>
                <Text style={[styles.failure, { color: colors.danger }]}>{failure}</Text>
                <Pressable
                  onPress={again}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.cta, { backgroundColor: colors.text, opacity: pressed ? 0.8 : 1 }]}
                >
                  <Text style={[styles.ctaText, { color: colors.background }]}>Try again</Text>
                </Pressable>
              </>
            ) : (
              <View style={[styles.waiting, styles.centered]}>
                <ActivityIndicator color={colors.textTertiary} />
                <Text style={[styles.waitingText, { color: colors.textSecondary }]}>{scanned ? 'Linking…' : code ? (byNumber ? 'Waiting for WhatsApp…' : 'Waiting for your phone…') : 'Getting a code…'}</Text>
              </View>
            )}
            {!scanned && (
              <Pressable onPress={() => change(true)} hitSlop={8} accessibilityRole="button" style={styles.textButton}>
                <Text style={[styles.textButtonLabel, { color: colors.link }]}>{byNumber ? 'Change the number' : 'Link with a phone number instead'}</Text>
              </Pressable>
            )}
          </>
        )}
      </KeyboardAwareScrollView>
    </View>
  );
}

// ---- Pasted token -----------------------------------------------------------------------------

function TokenSignIn({ plugin, onSignedIn }: { plugin: PluginDef; onSignedIn: () => void }) {
  const { colors } = useTheme();
  const bottomInset = useBottomInset();
  const provider = PROVIDERS[plugin.provider];
  const auth = (provider.auth.kind === 'device' ? provider.auth.token : provider.auth) as TokenConfig;
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  const connect = async () => {
    setBusy(true);
    setFailure('');
    try {
      await connectWithToken(plugin.provider, token);
      onSignedIn();
    } catch (e) {
      setFailure(message(e));
      setBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <SheetHeader title={`Connect ${plugin.title}`} />
      <KeyboardAwareScrollView contentContainerStyle={[styles.form, { paddingBottom: bottomInset + 32 }]} keyboardShouldPersistTaps="handled">
        <PluginTile id={plugin.id} size={60} />
        <Text style={[styles.formTitle, { color: colors.text }]}>Connect {plugin.title}</Text>
        <Text style={[styles.formLead, { color: colors.textSecondary }]}>
          {provider.title} connects with a token from your account. It stays in {desktopConfig() ? 'this computer’s keychain' : 'this phone’s keychain'} and is
          only sent to {provider.title}.
        </Text>
        <Steps steps={auth.steps} />
        <OpenButton label={`Open ${provider.title}`} url={auth.tokenUrl} />

        <View style={[styles.field, { backgroundColor: colors.surface }]}>
          <TextInput
            value={token}
            onChangeText={setToken}
            placeholder={auth.placeholder}
            placeholderTextColor={colors.textTertiary}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            onSubmitEditing={() => token.trim() && void connect()}
            style={[styles.fieldInput, { color: colors.text }]}
          />
          <Pressable
            onPress={async () => {
              const text = await Clipboard.getStringAsync();
              if (text) setToken(text.trim());
            }}
            hitSlop={8}
          >
            <Text style={[styles.paste, { color: colors.link }]}>Paste</Text>
          </Pressable>
        </View>
        {!!failure && <Text style={[styles.failure, { color: colors.danger }]}>{failure}</Text>}

        <Pressable
          onPress={() => void connect()}
          disabled={busy || !token.trim()}
          style={({ pressed }) => [styles.cta, { backgroundColor: colors.text, opacity: !token.trim() ? 0.4 : pressed ? 0.8 : 1 }]}
        >
          {busy ? <ActivityIndicator color={colors.background} /> : <Text style={[styles.ctaText, { color: colors.background }]}>Connect</Text>}
        </Pressable>
      </KeyboardAwareScrollView>
    </View>
  );
}

// ---- One-time client setup --------------------------------------------------------------------

function CopyRow({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  const [copied, setCopied] = useState(false);
  return (
    <Pressable
      onPress={() => {
        void Clipboard.setStringAsync(value);
        setCopied(true);
      }}
      accessibilityHint={`Copies the ${label.toLowerCase()}`}
      style={[styles.copyRow, { backgroundColor: colors.surface }]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[styles.copyRowLabel, { color: colors.textTertiary }]}>{label}</Text>
        <Text selectable style={[styles.copyRowValue, { color: colors.text }]}>
          {value}
        </Text>
      </View>
      <Feather name={copied ? 'check' : 'copy'} size={18} color={colors.textSecondary} />
    </Pressable>
  );
}

function ClientSetup({ plugin, onDone }: { plugin: PluginDef; onDone: () => void }) {
  const { colors } = useTheme();
  const bottomInset = useBottomInset();
  const provider = PROVIDERS[plugin.provider];
  const oauth = provider.auth.kind === 'oauth' ? provider.auth : null;
  const saved = usePlugins((s) => s.clients[plugin.provider]);
  const [clientId, setClientId] = useState(saved?.id ?? provider.builtInClient?.id ?? '');
  const id = clientId.trim();
  // Google returns on a scheme made from the client ID, which only a build that has it can receive —
  // except on Windows and Linux, where Clanker claims that link on this computer when a sign-in starts.
  const perClientScheme = oauth?.redirect === 'google';
  const claimsLinkAtRunTime = (() => {
    const desktop = desktopConfig();
    return !!desktop && (desktop.os === 'windows' || desktop.os === 'linux');
  })();
  const receivable = !oauth || !id || redirectRegistered(plugin.provider, id);
  const steps = claimsLinkAtRunTime ? (provider.setup?.desktopSteps ?? provider.setup?.steps) : provider.setup?.steps;

  const save = () => {
    usePlugins.getState().setClient(plugin.provider, { id });
    onDone();
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <SheetHeader title={`Set up ${provider.title}`} />
      <KeyboardAwareScrollView contentContainerStyle={[styles.form, { paddingBottom: bottomInset + 32 }]} keyboardShouldPersistTaps="handled">
        <PluginTile id={plugin.id} size={60} />
        <Text style={[styles.formTitle, { color: colors.text }]}>One-time setup</Text>
        <Text style={[styles.formLead, { color: colors.textSecondary }]}>
          This build of Clanker has no {provider.title} sign-in client yet. Register one once and every {provider.title} plugin signs in with it.
        </Text>
        {steps && <Steps steps={steps} />}
        {provider.setup && <OpenButton label={`Open ${provider.title} console`} url={provider.setup.consoleUrl} />}

        <View style={[styles.field, { backgroundColor: colors.surface }]}>
          <TextInput
            value={clientId}
            onChangeText={setClientId}
            placeholder="Client ID"
            placeholderTextColor={colors.textTertiary}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.fieldInput, { color: colors.text }]}
          />
        </View>

        {oauth && (!perClientScheme || id) && <CopyRow label="Redirect URI" value={redirectUriFor(plugin.provider, id || 'CLIENT_ID')} />}
        {perClientScheme && id && !receivable && (
          <View style={[styles.note, { backgroundColor: colors.surface }]}>
            <Feather name="alert-triangle" size={18} color={colors.danger} />
            <Text style={[styles.noteText, { color: colors.text }]}>
              {claimsLinkAtRunTime
                ? `That doesn’t look like a ${provider.title} client ID. Check it and try again.`
                : `This build can’t receive ${provider.title}’s redirect for this client yet. Add it to .env.local and make a new build, then add the plugin again.`}
            </Text>
          </View>
        )}
        {perClientScheme && id && !receivable && !claimsLinkAtRunTime && <CopyRow label=".env.local" value={`EXPO_PUBLIC_GOOGLE_PLUGIN_CLIENT_ID=${id}`} />}

        <Pressable
          onPress={save}
          disabled={!id || !receivable}
          style={({ pressed }) => [styles.cta, { backgroundColor: colors.text, opacity: !id || !receivable ? 0.4 : pressed ? 0.8 : 1 }]}
        >
          <Text style={[styles.ctaText, { color: colors.background }]}>Continue to sign in</Text>
        </Pressable>
      </KeyboardAwareScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  sheetTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '600' },
  form: { padding: 24, alignItems: 'stretch' },
  formTitle: { fontSize: 24, fontWeight: '600', marginTop: 16 },
  formLead: { fontSize: 15, lineHeight: 21, marginTop: 8 },
  steps: { gap: 14, marginTop: 24 },
  step: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  stepNumber: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  stepNumberText: { fontSize: 13, fontWeight: '600' },
  stepText: { flex: 1, fontSize: 15, lineHeight: 21, paddingTop: 2 },
  secondary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 48, borderRadius: 24, borderWidth: 1, marginTop: 24 },
  secondaryText: { fontSize: 16, fontWeight: '500' },
  codeCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 18, borderRadius: 16, marginTop: 24 },
  code: { flex: 1, fontSize: 28, fontWeight: '700', letterSpacing: 2, fontVariant: ['tabular-nums'] },
  copy: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 17 },
  copyText: { fontSize: 14, fontWeight: '500' },
  waiting: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 20 },
  waitingText: { fontSize: 15 },
  centered: { justifyContent: 'center' },
  qr: { alignItems: 'center', marginTop: 24 },
  textButton: { alignSelf: 'center', marginTop: 20 },
  textButtonLabel: { fontSize: 15, fontWeight: '500' },
  copyRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, marginTop: 14 },
  copyRowLabel: { fontSize: 12 },
  copyRowValue: { fontSize: 15, marginTop: 2 },
  note: { flexDirection: 'row', gap: 10, padding: 14, borderRadius: 14, marginTop: 14 },
  noteText: { flex: 1, fontSize: 14, lineHeight: 20 },
  field: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 14, paddingHorizontal: 16, marginTop: 14 },
  fieldInput: { flex: 1, fontSize: 16, paddingVertical: 14 },
  paste: { fontSize: 15, fontWeight: '500' },
  failure: { fontSize: 14, lineHeight: 20, marginTop: 14 },
  cta: { height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', marginTop: 24 },
  ctaText: { fontSize: 17, fontWeight: '600' },
});
