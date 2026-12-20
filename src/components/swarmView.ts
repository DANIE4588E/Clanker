import type { SwarmRun, SwarmTask, SwarmTaskStatus } from '@/lib/swarm/core';
import type { Colors } from '@/lib/theme';

const labels = { planning: 'Planning', running: 'Running', verifying: 'Verifying', fixing: 'Fixing', done: 'Completed', stopped: 'Stopped', error: 'Failed' };
const priority: Record<SwarmTaskStatus, number> = { blocked: 0, failed: 1, running: 2, todo: 3, skipped: 4, done: 5 };

export function overview(run: SwarmRun, colors: Colors) {
  const tasks = run.order.map((id) => run.tasks[id]).filter(Boolean).sort((a, b) => priority[a.status] - priority[b.status]);
  const done = tasks.filter((task) => task.status === 'done').length;
  const active = !['done', 'stopped', 'error'].includes(run.status);
  const blocked = active && tasks.some((t) => t.status === 'blocked');
  const failed = tasks.filter((t) => t.status === 'failed').length;
  const status = blocked ? 'Blocked' : labels[run.status];
  const tone = blocked || run.status === 'error' ? colors.danger : run.status === 'done' ? colors.textSecondary : active ? colors.accentText : colors.textTertiary;
  const count = tasks.length ? `${done} of ${tasks.length} tasks${failed ? ` · ${failed} failed` : ''}` : '';
  return { active, tasks, count, status, tone };
}

// A segment means assignment, a worker update on this attempt, or completion, never elapsed time.
export function taskActivity(run: SwarmRun, task: SwarmTask) {
  const latest = run.messages.slice().reverse().find((m) => m.taskId === task.id && m.from === task.owner &&
    m.at >= (task.startedAt ?? 0) && (m.kind === 'note' || m.kind === 'finding' || m.kind === 'blocker'));
  const waiting = task.dependsOn.filter((id) => run.tasks[id]?.status !== 'done').map((id) => run.tasks[id]?.title || id);
  const text = task.result || task.error || task.blockedReason || latest?.text || (waiting.length ? `Waiting for ${waiting.join(', ')}` : task.brief || task.deliverable);
  const steps = task.status === 'done' ? 3 : latest ? 2 : task.startedAt != null ? 1 : 0;
  return { text, steps };
}

export function agentUsage(run: SwarmRun) {
  const rows = run.agents.map((agent) => ({ agent, tokens: agent.input + agent.output }));
  const idle = rows.filter(({ agent, tokens }) => agent.kind !== 'lead' && !tokens && !agent.calls && !agent.taskId && !agent.startedAt && agent.status !== 'working');
  return { busy: rows.filter((row) => !idle.includes(row)), idle, peak: Math.max(1, ...rows.map((r) => r.tokens)) };
}
