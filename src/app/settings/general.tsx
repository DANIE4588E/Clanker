import { router } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Row, Section, ToggleRow } from '@/components/Form';
import { SegmentedControl } from '@/components/SegmentedControl';
import { friendlyModelName } from '@/lib/modelNames';
import { setNotificationsEnabled } from '@/lib/notifications';
import { isDesktop } from '@/platform/desktop';
import { useTheme } from '@/lib/theme';
import { useMemory } from '@/store/memory';
import { resolveTaskModel, useSettings, type FollowUpMode } from '@/store/settings';

const FOLLOW_UPS: { value: FollowUpMode; label: string; icon: 'list' | 'corner-down-right' }[] = [
  { value: 'queue', label: 'Queue', icon: 'list' },
  { value: 'steer', label: 'Steer', icon: 'corner-down-right' },
];

/** Settings → General: how chats behave. */
export default function GeneralScreen() {
  const { colors } = useTheme();
  const hasCustomInstructions = useSettings((s) => !!s.customInstructions);
  const memory = useSettings((s) => s.memory);
  const setMemory = useSettings((s) => s.setMemory);
  const notifications = useSettings((s) => s.notifications);
  const showArchived = useSettings((s) => s.showArchived);
  const setShowArchived = useSettings((s) => s.setShowArchived);
  const titleGeneration = useSettings((s) => s.titleGeneration);
  const setTitleGeneration = useSettings((s) => s.setTitleGeneration);
  const suggestions = useSettings((s) => s.suggestions);
  const setSuggestions = useSettings((s) => s.setSuggestions);
  const followUpSuggestions = useSettings((s) => s.followUpSuggestions);
  const setFollowUpSuggestions = useSettings((s) => s.setFollowUpSuggestions);
  const followUp = useSettings((s) => s.followUp);
  const setFollowUp = useSettings((s) => s.setFollowUp);
  const compression = useSettings((s) => s.compression);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const titleModel = useSettings((s) => resolveTaskModel(s.endpoints, s.titleModel)?.model);
  const suggestionModel = useSettings((s) => resolveTaskModel(s.endpoints, s.suggestionModel)?.model);
  const followUpSuggestionModel = useSettings((s) => resolveTaskModel(s.endpoints, s.followUpSuggestionModel)?.model);
  const modelName = (model: string | undefined, fallback: string) =>
    model ? `Uses ${friendly ? friendlyModelName(model) || model : model}` : fallback;
  const memoryCount = useMemory((s) => s.memories.filter((m) => !m.projectId).length);

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Section title="Chats">
        <Row
          icon="edit-3"
          title="Custom instructions"
          detail="Set defaults for how models respond"
          value={hasCustomInstructions ? 'Set' : undefined}
          onPress={() => router.push('/settings/custom-instructions')}
        />
        <ToggleRow
          icon="bookmark"
          title="Memory"
          detail={memoryCount ? `${memoryCount} saved memor${memoryCount === 1 ? 'y' : 'ies'}` : 'Remember things about you across chats'}
          value={memory}
          onValueChange={setMemory}
          onPress={() => router.push('/settings/memory')}
        />
        <ToggleRow
          icon="type"
          title="Generate titles"
          detail={modelName(titleModel, "Name each chat with the chat's model")}
          value={titleGeneration}
          onValueChange={setTitleGeneration}
          onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'title' } })}
        />
        <ToggleRow
          icon="message-circle"
          title="Starter prompts"
          detail={modelName(suggestionModel, 'Ideas on new chats, from the selected model')}
          value={suggestions}
          onValueChange={setSuggestions}
          onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'suggestions' } })}
        />
        <ToggleRow
          icon="corner-down-right"
          title="Follow-up prompts"
          detail={modelName(followUpSuggestionModel, "A next message after each reply, from the chat's model")}
          value={followUpSuggestions}
          onValueChange={setFollowUpSuggestions}
          onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'followUps' } })}
        />
        <ToggleRow
          icon="bell"
          title="Notifications"
          detail={
            isDesktop()
              ? "When a reply finishes or has a question while Clanker isn't in front, and whenever the always-on agent sends something"
              : 'When a reply finishes or has a question while Clanker is in the background, and whenever the always-on agent sends something'
          }
          value={notifications}
          onValueChange={setNotificationsEnabled}
        />
        <ToggleRow
          icon="archive"
          title="Show archived chats"
          detail="List archived chats in the sidebar and in projects"
          value={showArchived}
          onValueChange={setShowArchived}
        />
        <Row
          icon="minimize-2"
          title="Auto-compression"
          value={`${compression.trigger}% → ${compression.target}%`}
          onPress={() => router.push('/settings/context')}
        />
      </Section>

      <Section
        title="Sending during a reply"
        footer={
          followUp === 'steer'
            ? 'Messages join the reply at its next step, so the model can change course mid-task.'
            : 'Messages wait above the box and go out one by one when the reply is done. Steer any of them in early from there.'
        }
      >
        <View style={styles.segment}>
          <SegmentedControl options={FOLLOW_UPS} value={followUp} onChange={setFollowUp} />
        </View>
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  segment: { padding: 12 },
});
