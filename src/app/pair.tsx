import { Redirect, useLocalSearchParams } from 'expo-router';
import { pairingFromParams } from '@/lib/remote/pairing';
import { useBackends } from '@/store/backends';

/**
 * Where a clanker://pair link lands when the phone's camera opens a bridge's QR code. The backend
 * editor checks and tests it; a bridge that's already saved opens as that backend, keeping its chats.
 * A computer's device code (kind=device) goes to Settings → Devices instead.
 */
export default function PairScreen() {
  const params = useLocalSearchParams();
  const device = [params.kind].flat()[0] === 'device';
  const bridgeId = pairingFromParams(params)?.bridgeId;
  const saved = useBackends((s) => (bridgeId ? s.remotes.find((b) => b.bridgeId === bridgeId) : undefined));
  // A computer's code for Settings → Devices rather than a bridge.
  if (device) return <Redirect href={{ pathname: '/settings/devices', params: { pair: JSON.stringify(params) } }} />;
  return (
    <Redirect
      href={{ pathname: '/settings/backend', params: { ...(saved ? { id: saved.id } : {}), pair: JSON.stringify(params) } }}
    />
  );
}
