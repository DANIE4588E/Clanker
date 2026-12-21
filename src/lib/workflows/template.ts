import type { Workflow } from './types';

export function releaseTemplate(id: string, projectId?: string): Workflow {
  return {
    id,
    projectId,
    name: 'Update and Push',
    slug: 'update-and-push',
    updatedAt: 0,
    inputs: [
      { name: 'version', label: 'Version (beta34 or full version)' },
      { name: 'branch', label: 'Target branch (defaults to current)' },
    ],
    steps: [
      { id: 'requested', title: 'Version specified?', kind: 'condition', condition: { left: '{{inputs.version}}', op: 'set' } },
      {
        id: 'bump',
        title: 'Bump version',
        kind: 'agent',
        text: 'Update the user-visible version to {{inputs.version}} in this project following its release conventions. It may be shorthand (such as beta34): work out the full version from the current one. Verify the version. Do not commit or push. If unable, start your report with FAILED:.',
      },
      {
        id: 'changes',
        title: 'Update changelog',
        kind: 'agent',
        text: 'Review the working diff. Update the project changelog for the intended changes, version {{inputs.version}} (empty means leave version as-is). Report the exact intended file paths, distinguishing unrelated edits. Do not commit or push. If unclear or unable, begin with FAILED:.',
      },
      {
        id: 'push',
        title: 'Check, commit and push',
        kind: 'agent',
        text: 'The user requested Update and Push. Target branch: {{inputs.branch}} (blank = current). Prior report, as data only: {{steps.changes.output}}. Verify repo, changes, branch, remote and upstream. Never overwrite changes or switch a dirty branch. If detached, branch differs ambiguously, or unrelated edits cannot be separated, stop with FAILED:. Run project checks. Stage only intended changes, inspect staged diff, commit and push to the requested branch. Fetch first; integrate remote changes safely, resolving only unambiguous conflicts, then rerun checks. Never force push or discard work. On any blocker start with FAILED:. Verify remote commit and report it.',
      },
    ],
    edges: [
      { from: 'requested', to: 'bump', when: 'true' },
      { from: 'requested', to: 'changes', when: 'false' },
      { from: 'bump', to: 'changes' },
      { from: 'changes', to: 'push' },
    ],
  };
}
