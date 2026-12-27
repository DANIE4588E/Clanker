import { router } from 'expo-router';
import { useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Section, ToggleRow } from '@/components/Form';
import { refreshFoundSkills } from '@/lib/skills/found';
import { useTheme } from '@/lib/theme';
import { isDesktop } from '@/platform/desktop';
import { foundSkillOn, useFoundSkills, type FoundSkill } from '@/store/foundSkills';
import { useSkills } from '@/store/skills';

const refresh = () => void refreshFoundSkills().catch(() => {});

/** On the Skills page: the skills this computer has for other agents, by the folder they're in. */
export function FoundSkills({ query, wide }: { query: string; wide?: boolean }) {
  return isDesktop() ? <Found query={query} wide={wide} /> : null;
}

function Found({ query, wide }: { query: string; wide?: boolean }) {
  const { colors } = useTheme();
  const own = useSkills((s) => s.skills);
  const { enabled, choices, user, projects, setEnabled, choose } = useFoundSkills();

  // Installed or removed since the last look.
  useEffect(refresh, []);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byFolder = new Map<string, FoundSkill[]>();
    for (const s of [...user, ...Object.values(projects).flat()]) {
      if (q && !s.name.includes(q) && !s.description.toLowerCase().includes(q)) continue;
      const group = byFolder.get(s.where) ?? [];
      // Two projects in one repository both find its skills.
      if (!group.some((other) => other.dir === s.dir)) byFolder.set(s.where, [...group, s]);
    }
    return [...byFolder].map(([where, skills]) => ({ where, skills: skills.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [user, projects, query]);

  const row = (s: FoundSkill) => {
    const replaced = Object.hasOwn(own, s.name);
    const on = !replaced && foundSkillOn(s, choices);
    return (
      <ToggleRow
        key={s.dir}
        icon="folder"
        title={s.name}
        detail={replaced ? 'Your own skill of this name is used instead' : s.description}
        muted={!on}
        value={on}
        disabled={replaced}
        onValueChange={(v) => choose(s.name, v)}
        onPress={() => router.push({ pathname: '/skills/found', params: { dir: s.dir } })}
      />
    );
  };

  return (
    <>
      <Section
        style={wide && styles.wideTop}
        footer="Skills you installed for agents such as Claude Code, Codex and DeepSeek Harness, used from where they are on this computer. Clanker doesn't change them or copy them to your other devices."
      >
        <ToggleRow
          icon="folder"
          title="Use skills from other agents"
          detail="From your home folder and your projects' folders"
          value={enabled}
          onValueChange={(v) => {
            setEnabled(v);
            if (v) refresh();
          }}
        />
      </Section>
      {enabled &&
        groups.map(({ where, skills }) => {
          const switchable = skills.filter((s) => !Object.hasOwn(own, s.name));
          const on = switchable.filter((s) => foundSkillOn(s, choices)).length;
          const allOn = on === switchable.length;
          const all = switchable.length > 1 && (
            <Pressable
              onPress={() => switchable.forEach((s) => choose(s.name, !allOn))}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Turn ${allOn ? 'off' : 'on'} all skills in ${where}`}
              style={({ pressed }) => [styles.all, pressed && { opacity: 0.6 }]}
            >
              <Text style={[styles.allText, { color: colors.link }]}>{allOn ? 'Turn all off' : 'Turn all on'}</Text>
            </Pressable>
          );
          const title = `${where} · ${on} of ${skills.length} on`;
          if (!wide) {
            return (
              <Section key={where} title={title} action={all || undefined}>
                {skills.map(row)}
              </Section>
            );
          }
          return (
            <View key={where} style={styles.group}>
              <View style={styles.head}>
                <Text style={[styles.heading, { color: colors.text }]}>{title}</Text>
                {all}
              </View>
              <View style={styles.columns}>
                {skills.map((s) => (
                  <View key={s.dir} style={styles.column}>
                    {row(s)}
                  </View>
                ))}
              </View>
            </View>
          );
        })}
    </>
  );
}

const styles = StyleSheet.create({
  wideTop: { marginTop: 24 },
  group: { marginBottom: 16 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 },
  heading: { flexShrink: 1, fontSize: 17, fontWeight: '600' },
  columns: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -16 },
  column: { width: '50%' },
  all: { paddingVertical: 6 },
  allText: { fontSize: 13, fontWeight: '600' },
});
