import { router } from 'expo-router';
import { useState } from 'react';
import { SwarmSettingsHost } from '@/components/SwarmSettings';
import { Platform, ScrollView, StyleSheet } from 'react-native';
import { Row, Section, ToggleRow } from '@/components/Form';
import { useTheme } from '@/lib/theme';
import { countToolsOn, webDetail } from '@/lib/tools/summary';
import { SEARCH_PROVIDERS } from '@/lib/tools/web';
import { useSettings } from '@/store/settings';
import { foundSkillsIn, useFoundSkills } from '@/store/foundSkills';
import { useSkills } from '@/store/skills';

/** Settings → Agent: the tools models can call on this phone. */
export default function AgentScreen() {
  const { colors } = useTheme();
  const [showSwarm, setShowSwarm] = useState(false);
  const lead = useSettings((s) => s.swarmLeadName);
  const board = useSettings((s) => s.swarmBoardPlacement);
  const tools = useSettings((s) => s.tools);
  const setTools = useSettings((s) => s.setTools);
  const disabledTools = useSettings((s) => s.disabledTools);
  const web = useSettings((s) => s.web);
  const setWeb = useSettings((s) => s.setWeb);
  const searchProvider = useSettings((s) => s.search.provider);
  const skillsAuto = useSettings((s) => s.skillsAuto);
  const setSkillsAuto = useSettings((s) => s.setSkillsAuto);
  const depth = useSettings((s) => s.subagentMaxDepth);
  const parallelism = useSettings((s) => s.subagentParallelism);
  const subagentDetail =
    parallelism > 0 ? `Up to ${parallelism} at once, ${depth} ${depth === 1 ? 'level' : 'levels'} deep` : 'Off';
  const ownSkills = useSkills((s) => s.skills);
  const foundCount = useFoundSkills((s) => foundSkillsIn(undefined, ownSkills, s).length);
  const skillCount = Object.values(ownSkills).filter((k) => k.enabled).length + foundCount;
  const pairs = useSettings((s) => s.orchestrators);
  const activePair = useSettings((s) => s.orchestrators.find((p) => p.id === s.activeOrchestratorId));
  const pairDetail = activePair
    ? activePair.name
    : pairs.length
      ? `${pairs.length} pair${pairs.length === 1 ? '' : 's'} saved`
      : 'Pair a planner with an executor';

  const { on, total } = countToolsOn(disabledTools);

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Section title="Tools" footer="Turn these off for models that don't support tool calling.">
        <ToggleRow
          icon="tool"
          title="Files & code"
          detail={
            on === total
              ? `Work with files and run Python${Platform.OS === 'android' ? ', JavaScript and shell commands' : ' and JavaScript'} on this phone`
              : `${on} of ${total} tools on`
          }
          value={tools}
          onValueChange={setTools}
          onPress={() => router.push('/settings/tools')}
        />
        <ToggleRow
          icon="globe"
          title="Web access"
          detail={tools ? webDetail(SEARCH_PROVIDERS[searchProvider].label, disabledTools) : 'Needs files & code'}
          value={web && tools}
          onValueChange={setWeb}
          onPress={() => router.push('/settings/search')}
          disabled={!tools}
        />
        <Row
          icon="git-branch"
          title="Subagents"
          detail={tools ? subagentDetail : 'Needs files & code'}
          onPress={() => router.push('/settings/subagents')}
        />
        <Row icon="users" title="Megaswarm" detail={`${lead} leads${Platform.OS === 'web' ? (board === 'side' ? ' · Side board' : ' · Popup') : ''}`} onPress={() => setShowSwarm(true)} />
        <Row icon="git-merge" title="Orchestrator pairs" detail={pairDetail} onPress={() => router.push('/settings/orchestrators')} />
      </Section>
      <SwarmSettingsHost visible={showSwarm} onClose={() => setShowSwarm(false)} />

      <Section
        title="Skills"
        footer="Models load the skills that match a task. Self-improving skills lets them save what worked on long tasks as new skills, and fix skills that turned out wrong."
      >
        <Row
          icon="book-open"
          title="Skills"
          detail={skillCount ? `${skillCount} offered to models` : 'Install or write skills for models to use'}
          onPress={() => router.push('/skills')}
        />
        <ToggleRow
          icon="zap"
          title="Self-improving skills"
          detail={tools ? 'Save and improve skills from tasks' : 'Needs files & code'}
          value={skillsAuto && tools}
          onValueChange={setSkillsAuto}
          onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'skills' } })}
          disabled={!tools}
        />
      </Section>

      <Section>
        <Row icon="folder" title="Workspace files" onPress={() => router.push('/settings/workspace')} />
      </Section>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
});
