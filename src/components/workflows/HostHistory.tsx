import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { remoteHistory } from '@/lib/devices/workflowHistory';
import { useTheme } from '@/lib/theme';

export function HostHistory({ host, project, open }: {
  host: { id: string; name: string }; project?: string; open: (id: string) => void;
}) {
  const { colors: c } = useTheme();
  const [version, refresh] = useState(0);
  const [rows, setRows] = useState<Awaited<ReturnType<typeof remoteHistory>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let gone = false;
    void remoteHistory(host.id, project).then((list) => {
      if (!gone) {
        setError('');
        setRows(list);
      }
    }).catch((e) => {
      if (!gone) setError(e instanceof Error ? e.message : String(e));
    });
    return () => { gone = true; };
  }, [host.id, project, version]);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ flex: 1, fontWeight: '600', color: c.text }}>Recent runs on {host.name}</Text>
        <Pressable accessibilityRole="button" onPress={() => refresh((n) => n + 1)} style={{ paddingVertical: 10 }}>
          <Text style={{ color: c.accentText }}>Refresh</Text>
        </Pressable>
      </View>
      {!!error && <Text style={{ color: c.textSecondary }}>{error}</Text>}
      {!error && !rows?.length && <Text style={{ color: c.textSecondary }}>{rows ? 'No runs yet' : 'Loading…'}</Text>}
      {rows?.map((r) => (
        <Pressable key={r.id} accessibilityRole="button" onPress={() => open(r.id)}
          style={{ borderTopWidth: 1, borderColor: c.border, paddingVertical: 10, gap: 4 }}>
          <Text style={{ color: c.text, fontWeight: '500' }}>{r.name}</Text>
          <Text style={{ color: c.textSecondary }}>{r.trustOnly ? 'Trusted without running' : r.status} · {new Date(r.startedAt).toLocaleString()}</Text>
        </Pressable>
      ))}
    </View>
  );
}
