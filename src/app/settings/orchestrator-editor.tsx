import { router, Stack, useLocalSearchParams } from 'expo-router';
import { OrchestratorEditor } from '@/components/OrchestratorEditor';
import { findOrchestrator, useSettings } from '@/store/settings';

/**
 * Settings → Agent → Orchestrator pairs → one pair: makes a pair, or edits one. Reached with `id` for
 * an existing pair, without it for a new one.
 */
export default function OrchestratorPairScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const pair = useSettings((s) => findOrchestrator(s.orchestrators, id));
  const done = () => (router.canGoBack() ? router.back() : router.replace('/settings/orchestrators'));
  return (
    <>
      <Stack.Screen options={{ title: pair ? 'Edit pair' : 'New pair' }} />
      <OrchestratorEditor key={pair?.id ?? 'new'} pair={pair} onDone={done} />
    </>
  );
}
