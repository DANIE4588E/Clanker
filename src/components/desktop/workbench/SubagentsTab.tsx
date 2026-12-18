import { SubagentsView } from '@/components/Subagents';
import { useSideChatId } from '@/store/sideChats';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';

/**
 * The workbench's Subagents tab: every subagent the chat on screen started, live, and what each
 * did in full (see components/Subagents). The agent shown is kept on the tab, so a reply's
 * "Watch it work" opens it here.
 */
export function SubagentsTab({ tab }: { tab: WorkbenchTab }) {
  const chatId = useSideChatId();
  return (
    <SubagentsView
      conversationId={chatId}
      selected={tab.agent}
      onSelect={(agent) => useWorkbench.getState().updateTab(tab.id, { agent })}
    />
  );
}
