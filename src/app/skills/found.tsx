import { Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Row, Section, ToggleRow } from '@/components/Form';
import { Markdown } from '@/components/Markdown';
import { parseSkillMd, readFoundMd } from '@/lib/skills';
import { foundPath, foundSkillFiles } from '@/lib/skills/found';
import { useTheme } from '@/lib/theme';
import { formatSize } from '@/lib/workspace';
import { foundSkillOn, useFoundSkills } from '@/store/foundSkills';
import { useSkills } from '@/store/skills';

/** A skill installed on this computer for another agent: what it says and where it is. Read only. */
export default function FoundSkillScreen() {
  const { colors } = useTheme();
  const { dir } = useLocalSearchParams<{ dir: string }>();
  const skill = useFoundSkills((s) => [...s.user, ...Object.values(s.projects).flat()].find((k) => k.dir === dir));
  const on = useFoundSkills((s) => !!skill && foundSkillOn(skill, s.choices));
  const choose = useFoundSkills((s) => s.choose);
  const replaced = useSkills((s) => !!skill && Object.hasOwn(s.skills, skill.name));
  const [files, setFiles] = useState<{ path: string; size: number }[]>([]);

  const body = useMemo(() => {
    try {
      return skill ? parseSkillMd(readFoundMd(skill)).body : '';
    } catch {
      return '';
    }
  }, [skill]);

  useEffect(() => {
    if (!skill) return;
    let gone = false;
    foundSkillFiles(skill).then(
      (found) => !gone && setFiles(found ?? []),
      () => {}
    );
    return () => {
      gone = true;
    };
  }, [skill]);

  if (!skill) {
    return (
      <View style={[styles.gone, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title: '' }} />
        <Text style={{ color: colors.textTertiary }}>This skill is no longer on this computer.</Text>
      </View>
    );
  }

  return (
    <ScrollView style={{ backgroundColor: colors.background }} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: skill.name }} />
      <Text style={[styles.description, { color: colors.text }]}>{skill.description}</Text>
      <Text selectable style={[styles.meta, { color: colors.textTertiary }]}>
        {foundPath(skill)}
      </Text>

      <Section
        footer={
          replaced
            ? 'Your own skill of this name is used instead.'
            : skill.manual
              ? 'This skill asks to be used only when you name it, so models aren’t told about it. Type @ and its name in a message to use it.'
              : undefined
        }
      >
        <ToggleRow
          icon="power"
          title={skill.manual ? 'Available with @' : 'Offer to models'}
          detail={skill.manual ? undefined : 'Listed in chats with tools, loaded when a task matches'}
          value={on && !replaced}
          disabled={replaced}
          onValueChange={(v) => choose(skill.name, v)}
        />
      </Section>

      <Text style={[styles.heading, { color: colors.textTertiary }]}>Instructions</Text>
      <View style={[styles.body, { backgroundColor: colors.surface }]}>
        {body ? <Markdown value={body} /> : <Text style={{ color: colors.textTertiary }}>No instructions.</Text>}
      </View>

      {files.length > 0 && (
        <Section title={`Files · ${files.length}`}>
          {files.map((f) => (
            <Row key={f.path} icon="file-text" title={f.path} value={formatSize(f.size)} />
          ))}
        </Section>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, paddingBottom: 48 },
  gone: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  description: { fontSize: 16, lineHeight: 23, marginHorizontal: 4 },
  meta: { fontSize: 13, marginHorizontal: 4, marginTop: 8, marginBottom: 24 },
  heading: { fontSize: 13, fontWeight: '600', marginHorizontal: 16, marginBottom: 8 },
  body: { borderRadius: 16, paddingHorizontal: 16, paddingVertical: 8, marginBottom: 24 },
});
