import { SwarmBoard } from '@/components/SwarmBoard';
import { useWorkbench } from '@/store/workbench';

export function SwarmBoardTab() {
  const key = useWorkbench((s) => s.key);
  return <SwarmBoard chatId={key.startsWith('chat:') ? key.slice(5) : null} />;
}
