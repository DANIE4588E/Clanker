import Feather from '@expo/vector-icons/Feather';
import { router, Stack } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { DesktopPageHeader, HeaderPillButton, pageColumn } from '@/components/desktop/DesktopPage';
import { Row, Section, ToggleRow } from '@/components/Form';
import { FoundSkills } from '@/components/FoundSkills';
import { addSkill, SKILL_ICONS } from '@/components/SkillActions';
import { friendlyModelName } from '@/lib/modelNames';
import { useWideLayout } from '@/lib/layout';
import { useTheme } from '@/lib/theme';
import { resolveTaskModel, useSettings } from '@/store/settings';
import { useSkills } from '@/store/skills';

/** Every skill, with switches for which ones models are offered and for learning new ones. */
export default function SkillsScreen() {
  const { colors } = useTheme();
  const skills = useSkills((s) => s.skills);
  const setEnabled = useSkills((s) => s.setEnabled);
  const learn = useSettings((s) => s.skillsAuto);
  const setLearn = useSettings((s) => s.setSkillsAuto);
  const tools = useSettings((s) => s.tools);
  const skillModel = useSettings((s) => resolveTaskModel(s.endpoints, s.skillModel)?.model);
  const friendly = useSettings((s) => s.friendlyModelNames);
  const [query, setQuery] = useState('');
  // A desktop window: a page header with search and Add, and the skills in two columns.
  const wide = useWideLayout();

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(skills)
      .filter((s) => !q || s.name.includes(q) || s.description.toLowerCase().includes(q))
      .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
  }, [skills, query]);
  const total = Object.keys(skills).length;
  const on = Object.values(skills).filter((s) => s.enabled).length;

  const open = (name: string) => router.push({ pathname: '/skills/skill', params: { name } });
  const modelName = skillModel && (friendly ? friendlyModelName(skillModel) || skillModel : skillModel);

  const skillRow = (s: (typeof list)[number]) => (
    <ToggleRow
      key={s.name}
      icon={SKILL_ICONS[s.source]}
      title={s.name}
      detail={s.description}
      muted={!s.enabled}
      value={s.enabled}
      onValueChange={(v) => setEnabled(s.name, v)}
      onPress={() => open(s.name)}
    />
  );

  if (wide) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <DesktopPageHeader
          title="Skills"
          subtitle="Teach models how to do particular kinds of task: the steps, scripts and know-how that worked before"
          search={{ value: query, onChange: setQuery, placeholder: 'Search skills' }}
          actions={<HeaderPillButton label="Add" icon="plus" onPress={addSkill} />}
        />
        <ScrollView contentContainerStyle={[pageColumn, styles.wideContent]} keyboardShouldPersistTaps="handled">
          {!tools && (
            <Text style={[styles.wideNote, { color: colors.textTertiary }]}>
              Turn on files & code in Settings → Agent for models to use skills.
            </Text>
          )}
          <Section>
            <ToggleRow
              icon="zap"
              title="Learn from tasks"
              detail={modelName ? `Save and improve skills, with ${modelName}` : 'Models save and improve skills as they work'}
              value={learn}
              onValueChange={setLearn}
              onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'skills' } })}
            />
          </Section>
          <Text style={[styles.wideHeading, { color: colors.text }]}>
            {total ? `Skills · ${on} of ${total} on` : 'Skills'}
          </Text>
          <View style={styles.columns}>
            {list.map((s) => (
              <View key={s.name} style={styles.column}>
                {skillRow(s)}
              </View>
            ))}
          </View>
          {!total && (
            <View style={styles.empty}>
              <Feather name="book-open" size={24} color={colors.textTertiary} />
              <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
                No skills yet. Install some, write your own, or let models learn them from your tasks.
              </Text>
            </View>
          )}
          {!!total && !list.length && <Text style={[styles.none, { color: colors.textTertiary }]}>No skills found</Text>}
          <FoundSkills query={query} wide />
        </ScrollView>
      </View>
    );
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic"
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable onPress={addSkill} hitSlop={10} accessibilityLabel="Add skill">
              <Feather name="plus" size={24} color={colors.text} />
            </Pressable>
          ),
        }}
      />
      <Text style={[styles.intro, { color: colors.textTertiary }]}>
        {'Skills teach models how to do particular kinds of task: the steps, scripts and know-how that worked before. ' +
          "Models see each skill's description and load the whole skill when a task calls for it." +
          (tools ? '' : ' Turn on files & code in Settings → Agent for models to use them.')}
      </Text>

      <Section footer="After a reply with five or more tool calls, one extra request asks a model whether the task is worth keeping as a skill, or showed a skill it used to be wrong. Models with tools can also save and fix skills as they work.">
        <ToggleRow
          icon="zap"
          title="Learn from tasks"
          detail={modelName ? `Save and improve skills, with ${modelName}` : 'Models save and improve skills as they work'}
          value={learn}
          onValueChange={setLearn}
          onPress={() => router.push({ pathname: '/settings/task-model', params: { task: 'skills' } })}
        />
      </Section>

      {total > 4 && (
        <View style={[styles.search, { backgroundColor: colors.surface }]}>
          <Feather name="search" size={16} color={colors.textTertiary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search skills"
            placeholderTextColor={colors.textTertiary}
            style={[styles.searchInput, { color: colors.text }]}
          />
        </View>
      )}

      <Section title={total ? `Skills · ${on} of ${total} on` : 'Skills'} footer={total ? 'Tap a skill to read, edit or remove it.' : undefined}>
        {list.map(skillRow)}
        {!total && (
          <View style={styles.empty}>
            <Feather name="book-open" size={24} color={colors.textTertiary} />
            <Text style={[styles.emptyText, { color: colors.textTertiary }]}>
              No skills yet. Install some, write your own, or let models learn them from your tasks.
            </Text>
          </View>
        )}
        {!!total && !list.length && <Text style={[styles.none, { color: colors.textTertiary }]}>No skills found</Text>}
        <Row icon="plus" title="Add skill" tint="link" onPress={addSkill} />
      </Section>
      <FoundSkills query={query} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  wideContent: { paddingBottom: 48 },
  wideNote: { fontSize: 13, lineHeight: 18, marginBottom: 16 },
  wideHeading: { fontSize: 17, fontWeight: '600', marginTop: 8, marginBottom: 8 },
  columns: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -16 },
  column: { width: '50%' },
  content: { padding: 16, paddingBottom: 48 },
  intro: { fontSize: 13, lineHeight: 18, marginHorizontal: 16, marginBottom: 24 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 12, marginBottom: 16 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 9 },
  empty: { alignItems: 'center', gap: 10, paddingVertical: 28, paddingHorizontal: 28 },
  emptyText: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  none: { textAlign: 'center', paddingVertical: 20, fontSize: 14 },
});
