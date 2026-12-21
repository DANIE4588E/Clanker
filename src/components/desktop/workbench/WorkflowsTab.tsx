import { WorkflowPanel } from '@/components/WorkflowPanel';
import { useWorkbench, type WorkbenchTab } from '@/store/workbench';

/**
 * The workbench's Workflows tab: the workflow runs of the chat or project on screen, and what each
 * step did (see components/WorkflowPanel). The run shown is kept on the tab, so a reply's run link
 * opens that one here.
 */
export function WorkflowsTab({ tab }: { tab: WorkbenchTab }) {
  const [kind, a, b] = useWorkbench((s) => s.key).split(':');
  const chatId = kind === 'chat' ? a : undefined;
  // A project's own workbench, or the one kept for new chats started in it.
  const projectId = kind === 'project' ? a : kind === 'new' && a === 'project' ? b : undefined;
  return (
    <WorkflowPanel
      // Asked for another run or workflow, the tab starts over on it rather than staying put.
      key={`${tab.runId ?? ''}:${tab.workflowId ?? ''}:${tab.workflowRequest ?? 0}`}
      chatId={chatId}
      projectId={projectId}
      runId={tab.runId}
      workflowId={tab.workflowId}
    />
  );
}
