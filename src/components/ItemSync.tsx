import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Text, View } from 'react-native';
import { useSyncStatus, type SyncStatus } from '@/lib/devices/sync';
import { useTheme } from '@/lib/theme';
import { formatSize } from '@/lib/workspace';
import { useChats } from '@/store/chats';
import { useDevices } from '@/store/devices';
import { SyncIcon } from './SyncIcon';

type Props = { projectId?: string | null; chatId?: string | null; off?: boolean; compact?: boolean };

function fileLabel({ work, progress }: SyncStatus, subject: string) {
  if (work?.phase === 'checking') {
    const count = work.count ? ` · ${work.checked} of ${work.count}` : '';
    return `Checking ${subject}${count}`;
  }
  if (work?.phase === 'verifying') return `Verifying ${subject}`;
  let label = `Syncing ${subject}`;
  if (!progress) return label;
  const { total, remaining, bytes, size } = progress;
  if (total && remaining) label += ` · ${total - remaining + 1} of ${total}`;
  else if (remaining) label += ` · ${remaining} left`;
  if (size && (size > 512 * 1024 || !remaining)) label += ` · ${formatSize(bytes)} / ${formatSize(size)}`;
  return label;
}

/** A project page includes its chats. An open chat can see its shared project files,
 * but a project transfer shouldn't light up every individual chat in a list. */
function activity(status: SyncStatus, { projectId, chatId }: Props) {
  const { work, batch } = status;
  const matches = (id: string) => chatId ? id === chatId : !!projectId && useChats.getState().conversations[id]?.projectId === projectId;
  if (projectId && work?.place === `project:${projectId}`) return fileLabel(status, 'project files');
  if (work?.place.startsWith('chat:') && matches(work.place.slice(5))) return fileLabel(status, 'chat files');
  if (work?.chats?.some(matches)) return fileLabel(status, 'attachments');
  if (batch?.some((key) => key.startsWith('c:') && matches(key.slice(2)))) return chatId ? 'Syncing chat' : 'Syncing project chats';
  if (!chatId && projectId && batch?.includes(`p:${projectId}`)) return 'Syncing project';
}

export function ItemSync(props: Props) {
  const { colors } = useTheme();
  // Select just the displayed string: chunk updates never redraw the chat or its list.
  const label = useSyncStatus(({ devices }) => {
    if (props.off) return 'Chat sync off';
    for (const [id, status] of Object.entries(devices)) {
      if (!status.running) continue;
      const text = activity(status, props);
      if (!text) continue;
      if (props.compact) return 'Syncing';
      const peer = useDevices.getState().devices.find((d) => d.id === id);
      return peer ? `${text} · ${peer.name}` : text;
    }
  });
  if (!label) return null;
  const color = props.off ? colors.textSecondary : colors.accentText;
  const icon = props.off ? (
    <MaterialCommunityIcons name="sync-off" size={15} color={color} accessibilityLabel={label} />
  ) : <SyncIcon size={14} color={color} />;
  if (props.compact) return icon;
  return (
    <View accessible accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16, paddingBottom: 8 }}>
      {icon}
      <Text numberOfLines={2} style={{ color, fontSize: 13, flexShrink: 1, fontVariant: ['tabular-nums'] }}>{label}</Text>
    </View>
  );
}
