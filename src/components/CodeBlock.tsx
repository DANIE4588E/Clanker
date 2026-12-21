import Feather from '@expo/vector-icons/Feather';
import * as Clipboard from 'expo-clipboard';
import type { ElementContent } from 'hast';
import { memo, useMemo, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { colorFor, getLowlight, highlight, palettes, type Palette } from '@/lib/syntax';
import { fonts, useTheme } from '@/lib/theme';
import { SKIP_SELECTION } from '../../modules/clanker-selection';
import { markRanges, matchRanges, useFindStyle, type MatchRange } from './FindHighlight';
import { HorizontalScroll } from './HorizontalScroll';
import { useSelectable } from './SelectionArea';
import { useFadeNodes } from './StreamFade';

/** Find-in-chat matches to mark while rendering: their ranges in the code, and `at`, how far it has got. */
type Marks = { ranges: MatchRange[]; style: TextStyle; at: number };

function renderNodes(nodes: ElementContent[], palette: Palette, marks: Marks | null, keyPrefix = ''): ReactNode[] {
  return nodes.map((node, i) => {
    const key = `${keyPrefix}${i}`;
    if (node.type === 'text') {
      if (!marks) return node.value;
      const marked = markRanges(node.value, marks.at, marks.ranges, marks.style, `${key}.`);
      marks.at += node.value.length;
      return marked;
    }
    if (node.type !== 'element') return null;
    const color = colorFor(node.properties?.className, palette);
    const italic = Array.isArray(node.properties?.className) && node.properties.className.includes('hljs-comment');
    return (
      <Text key={key} style={[color ? { color } : null, italic ? { fontStyle: 'italic' } : null]}>
        {renderNodes(node.children, palette, marks, key + '.')}
      </Text>
    );
  });
}

const FADE_MAX = 4000;

const LIVE_LINES = 20;
// Nor more characters than this, for code with very long lines.
const LIVE_CHARS = 2000;

/** The last `LIVE_LINES` lines of `text`, found from the end so long text costs no more. */
function tail(text: string) {
  let at = text.length;
  for (let i = 0; i < LIVE_LINES && at > 0; i++) at = text.lastIndexOf('\n', at - 1);
  at = Math.max(at, text.length - LIVE_CHARS);
  return at <= 0 ? text : '…' + text.slice(at);
}

const CATCH_UP_LINES = 10;

/** Where the last whole run of `CATCH_UP_LINES` lines in `text` ends. */
function catchUpPoint(text: string) {
  let cut = 0;
  let lines = 0;
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) {
    if (++lines % CATCH_UP_LINES === 0) cut = at + 1;
  }
  return cut;
}

/**
 * Highlighting and laying out all the code again on every update of code that's still streaming
 * in drops frames. `live` code (a tool call being written) shows only its end, unhighlighted.
 * `streaming` code (in an answer) shows whole, highlighted every `CATCH_UP_LINES` lines with the
 * newest lines plain until then. Either is highlighted whole once done.
 */
function CodeBlockInner({
  code,
  language,
  live = false,
  streaming = false,
  findable = false,
}: {
  code: string;
  language?: string;
  live?: boolean;
  streaming?: boolean;
  /** Part of a message's text, which find in chat searches, so its matches are marked (not a tool call's code). */
  findable?: boolean;
}) {
  const { colors, scheme } = useTheme();
  const palette = palettes[scheme];
  const selectable = useSelectable();
  const [copied, setCopied] = useState(false);
  const lang = language?.trim().split(/\s+/)[0]?.toLowerCase() || undefined;
  const text = code.replace(/\n$/, '');

  // The part that's highlighted. A guessed language could change as more code comes in, so code
  // without a known one waits until it's done.
  const settled = live
    ? ''
    : !streaming
      ? text
      : lang && getLowlight().registered(lang)
        ? text.slice(0, catchUpPoint(text))
        : '';
  // Find in chat's matches, found in the whole code so one may run from the highlighted part
  // into the plain end. The highlighting itself is kept, and only the marking redone, as they change.
  const findStyle = useFindStyle();
  const find = findable ? findStyle : null;
  const ranges = useMemo(() => (find && !live ? matchRanges(text, find.needle) : []), [find, live, text]);
  const tree = useMemo(() => (settled ? highlight(settled, lang) : null), [settled, lang]);
  const highlighted = useMemo(() => {
    const marks = find && ranges.length ? { ranges, style: find.style, at: 0 } : null;
    if (tree) return renderNodes(tree.children as ElementContent[], palette, marks);
    return marks ? markRanges(settled, 0, ranges, marks.style, 'h') : settled;
  }, [tree, settled, palette, find, ranges]);
  const trailingText = !live ? text.slice(settled.length) : '';
  const trailing = useMemo(
    () => (find && ranges.length ? markRanges(trailingText, settled.length, ranges, find.style, 't') : trailingText),
    [find, ranges, trailingText, settled.length]
  );
  const bodyNodes = useMemo(
    () => (live ? [tail(text)] : [highlighted, trailing]),
    [live, text, highlighted, trailing]
  );
  // Fading lays the whole block out again many times a second, which long code can't afford: past
  // FADE_MAX its new lines just appear.
  const fadedBody = useFadeNodes(bodyNodes, !live && streaming && text.length <= FADE_MAX, palette.base, { text });

  const copy = async () => {
    await Clipboard.setStringAsync(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.codeBg, borderColor: colors.border }]}>
      <View nativeID={SKIP_SELECTION} style={[styles.header, { backgroundColor: colors.codeHeader }]}>
        <Text style={[styles.lang, { color: colors.textSecondary }]}>{lang ?? 'code'}</Text>
        <Pressable onPress={copy} hitSlop={8} style={styles.copy}>
          <Feather name={copied ? 'check' : 'copy'} size={13} color={colors.textSecondary} />
          <Text style={[styles.copyText, { color: colors.textSecondary }]}>{copied ? 'Copied' : 'Copy'}</Text>
        </Pressable>
      </View>
      <HorizontalScroll contentContainerStyle={styles.body}>
        <Text selectable={selectable} style={[styles.code, { color: palette.base }]}>
          {fadedBody}
        </Text>
      </HorizontalScroll>
    </View>
  );
}

export const CodeBlock = memo(CodeBlockInner);

const styles = StyleSheet.create({
  container: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    marginVertical: 8,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  lang: { fontSize: 12 },
  copy: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  copyText: { fontSize: 12 },
  body: { padding: 14 },
  code: { fontFamily: fonts.mono, fontSize: 13, lineHeight: 20 },
});
