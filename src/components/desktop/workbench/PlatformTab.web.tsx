import { Text } from 'react-native';
import { useTheme } from '@/lib/theme';
import { isDesktop } from '@/platform/desktop';
import type { WorkbenchTab } from '@/store/workbench';
import { BrowserTab } from './BrowserTab';
import { FileTab } from './FileTab';
import { TerminalTab } from './TerminalTab';

export const terminalDetail = 'Start a shell on the connected computer';

export function PlatformTab({ tab, visible }: { tab: WorkbenchTab; visible: boolean }) {
  const { colors } = useTheme();
  if (tab.kind === 'browser') return <BrowserTab tab={tab} visible={visible} />;
  if (tab.kind === 'file') return <FileTab tabId={tab.id} uri={tab.uri ?? ''} visible={visible} />;
  if (!isDesktop()) return <Text style={{ color: colors.textSecondary, padding: 24 }}>Open Clanker through a desktop host to use its terminal.</Text>;
  return <TerminalTab tab={tab} visible={visible} />;
}
