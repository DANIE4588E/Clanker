import { cloneElement, Fragment, isValidElement, memo, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { Alert, StyleSheet, Text, View, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native';
import { MarkedLexer, MarkedTokenizer, Renderer, useMarkdown, type MarkedStyles } from 'react-native-marked';
import { FileMentions } from '@/lib/fileMentions';
import { INLINE_MATH, MATH_LANG, PENDING_MATH_LANG, prepareMathFrom, type PreparedMath } from '@/lib/math';
import { openWorkspaceFile } from '@/lib/openFile';
import { fonts, useTheme, type Colors } from '@/lib/theme';
import { useWorkspace } from '@/lib/useWorkspace';
import { Chart, parseChart } from './Chart';
import { CodeBlock } from './CodeBlock';
import { useFindMarker, type Marker } from './FindHighlight';
import { ChatImage, ImageCards, parseImages } from './ImageCards';
import { MarkdownTable } from './MarkdownTable';
import { InlineMath, MathBlock } from './MathView';
import { SelectionArea, useSelectable } from './SelectionArea';
import { useFadeNodes } from './StreamFade';
import { SKIP_SELECTION } from '../../modules/clanker-selection';

type StudyBlock = { parse: (text: string) => unknown; Card: ComponentType<{ source: string }> };

// The study cards and the diagram (with its web view) load the first time a reply has one, rather
// than at launch.
/* eslint-disable @typescript-eslint/no-require-imports */
/** The study plugin's blocks (see lib/study), by their fence's language. */
const STUDY_BLOCKS = new Map<string, { load: () => StudyBlock; pending: string }>([
  [
    'quiz',
    {
      load: () => {
        const m = require('./study/Quiz') as typeof import('./study/Quiz');
        return { parse: m.parseQuiz, Card: m.Quiz };
      },
      pending: 'Writing quiz…',
    },
  ],
  [
    'flashcards',
    {
      load: () => {
        const m = require('./study/Flashcards') as typeof import('./study/Flashcards');
        return { parse: m.parseFlashcards, Card: m.Flashcards };
      },
      pending: 'Making flashcards…',
    },
  ],
  [
    'slides',
    {
      load: () => {
        const m = require('./study/Slides') as typeof import('./study/Slides');
        return { parse: m.parseSlides, Card: m.Slides };
      },
      pending: 'Making slides…',
    },
  ],
  [
    'circuit',
    {
      load: () => {
        const m = require('./study/Circuit') as typeof import('./study/Circuit');
        return { parse: m.parseCircuit, Card: m.Circuit };
      },
      pending: 'Drawing circuit…',
    },
  ],
]);

const loadDiagram = () => (require('./study/Diagram') as typeof import('./study/Diagram')).Diagram;
const loadWidget = () => require('./Widget') as typeof import('./Widget');
const loadWidgetTitle = () => (require('@/lib/widget') as typeof import('@/lib/widget')).widgetTitle;
/* eslint-enable @typescript-eslint/no-require-imports */

/** Image destinations that this Markdown will render, including images in cards. */
export function markdownImageSources(value: string): string[] {
  const sources: string[] = [];
  type Token = ReturnType<typeof MarkedLexer>[number];
  function collect(tokens: Token[]) {
    for (const token of tokens) {
      if (token.type === 'image') sources.push(token.href);
      if (token.type === 'code' && token.lang?.trim().split(/\s+/)[0]?.toLowerCase() === 'images') {
        for (const card of parseImages(token.text) ?? []) sources.push(card.url);
      }
      if (token.type === 'list') collect(token.items);
      if (token.type === 'table') {
        for (const cell of [...token.header, ...token.rows.flat()]) collect(cell.tokens);
      }
      if ('tokens' in token && token.tokens) collect(token.tokens);
    }
  }
  collect(MarkedLexer(value, { gfm: true }));
  return sources;
}

/** Shown in place of a chart or image block whose JSON is still streaming in. */
function Pending({ label }: { label: string }) {
  const { colors } = useTheme();
  return (
    <View nativeID={SKIP_SELECTION} style={[styles.pending, { backgroundColor: colors.surface }]}>
      <Text style={{ color: colors.textTertiary, fontSize: 14 }}>{label}</Text>
    </View>
  );
}

class ChatRenderer extends Renderer {
  /** True while the text is still streaming, so an unfinished visual block is expected rather than broken. */
  constructor(
    private live: boolean,
    /** Finds the workspace files the text names, which then open on a tap; null without a workspace. */
    private mentions: FileMentions | null,
    private linkColor: string,
    /** Off inside a selection area, which selects the text across blocks itself. */
    private textSelectable: boolean,
    /** Highlights find-in-chat matches in the text; null while not finding. */
    private mark: Marker | null = null
  ) {
    super({ selectable: textSelectable });
  }

  private marked(text: string | ReactNode[]): string | ReactNode[] {
    return typeof text === 'string' && this.mark ? this.mark(text) : text;
  }

  private open(path: string) {
    const ws = this.mentions?.ws;
    if (!ws) return;
    openWorkspaceFile(ws, path).catch((e) => Alert.alert('Could not open file', e instanceof Error ? e.message : String(e)));
  }

  private keys = 0;

  /**
   * The base renderer's keys keep counting up across parses, so every re-render (each streamed
   * token) gave every element a new key and remounted it, reloading images and charts. Counting
   * from zero on each parse keys elements by position, which earlier content doesn't change.
   */
  reset() {
    this.keys = 0;
  }

  getKey(): string {
    return `md-${this.keys++}`;
  }

  code(raw: string, language?: string, _container?: ViewStyle, _text?: TextStyle): ReactNode {
    const lang = language?.trim().split(/\s+/)[0]?.toLowerCase();
    // While the closing fence streams in, the block's text briefly ends in "\n`" or "\n``": a code
    // block would grow a line and lose it, and a chart or image block would turn invalid and drop
    // back to its placeholder for a token, remounting its images.
    const text = this.live ? raw.replace(/\n`{1,2}$/, '') : raw;
    // Charts and cards take the block's text rather than the parsed object, so their memo holds
    // while text after them streams in.
    if (lang === MATH_LANG) return <MathBlock key={this.getKey()} tex={text} />;
    if (lang === PENDING_MATH_LANG) return <Pending key={this.getKey()} label="Writing math…" />;
    // Selections pass over charts' and cards' labels.
    if (lang === 'chart') {
      if (parseChart(text)) {
        return (
          <View key={this.getKey()} nativeID={SKIP_SELECTION}>
            <Chart source={text} />
          </View>
        );
      }
      if (this.live) return <Pending key={this.getKey()} label="Drawing chart…" />;
    } else if (lang === 'images') {
      if (parseImages(text)) {
        return (
          <View key={this.getKey()} nativeID={SKIP_SELECTION}>
            <ImageCards source={text} />
          </View>
        );
      }
      if (this.live) return <Pending key={this.getKey()} label="Loading images…" />;
    } else if (lang && STUDY_BLOCKS.has(lang)) {
      const block = STUDY_BLOCKS.get(lang)!;
      const { parse, Card } = block.load();
      // Study cards keep the user's progress, so they appear only once their JSON is whole.
      if (parse(text)) {
        return (
          <View key={this.getKey()} nativeID={SKIP_SELECTION}>
            <Card source={text} />
          </View>
        );
      }
      if (this.live) return <Pending key={this.getKey()} label={block.pending} />;
    } else if (lang === 'widget') {
      // A widget's page runs as a whole, so it waits for its block to close.
      if (this.live) {
        const title = loadWidgetTitle()(text);
        return <Pending key={this.getKey()} label={title ? `Building “${title}”…` : 'Building widget…'} />;
      }
      if (!text.trim()) return null;
      const { Widget } = loadWidget();
      return (
        <View key={this.getKey()} nativeID={SKIP_SELECTION}>
          <Widget source={text} />
        </View>
      );
    } else if (lang === 'mermaid') {
      // Mermaid can't be checked until it's drawn, so it waits for the block to close.
      if (this.live) return <Pending key={this.getKey()} label="Drawing diagram…" />;
      const Diagram = loadDiagram();
      return (
        <View key={this.getKey()} nativeID={SKIP_SELECTION}>
          <Diagram source={text.trim()} />
        </View>
      );
    }
    return <CodeBlock key={this.getKey()} code={text} language={language} streaming={this.live} findable />;
  }

  image(uri: string, alt?: string, _style?: ImageStyle, title?: string): ReactNode {
    return <ChatImage key={this.getKey()} src={uri} alt={alt} title={title} />;
  }

  codespan(text: string, styles?: TextStyle): ReactNode {
    if (text.startsWith(INLINE_MATH)) return <InlineMath key={this.getKey()} tex={text.slice(INLINE_MATH.length)} />;
    const path = this.mentions?.resolve(text);
    // The base codespan is a plain text node, which text() makes too, and takes marked text.
    if (!path) return this.mark ? super.text(this.marked(text), styles) : super.codespan(text, styles);
    return (
      <Text
        selectable={this.textSelectable}
        key={this.getKey()}
        accessibilityRole="link"
        onPress={() => this.open(path)}
        style={[styles, { color: this.linkColor }]}
      >
        {this.marked(text)}
      </Text>
    );
  }

  text(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    const parts = typeof text === 'string' && this.mentions ? this.mentions.split(text) : null;
    if (!parts || parts.length < 2) return super.text(this.marked(text), styles);
    return (
      <Text selectable={this.textSelectable} key={this.getKey()} style={styles}>
        {parts.map((part, i) =>
          typeof part === 'string' ? (
            <Fragment key={i}>{this.marked(part)}</Fragment>
          ) : (
            <Text key={i} accessibilityRole="link" onPress={() => this.open(part.path)} style={{ color: this.linkColor }}>
              {this.marked(part.text)}
            </Text>
          )
        )}
      </Text>
    );
  }

  // Inline elements whose text the parser hands over as a plain string, not through text().
  strong(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.strong(this.marked(children), styles);
  }

  em(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.em(this.marked(children), styles);
  }

  del(children: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.del(this.marked(children), styles);
  }

  heading(text: string | ReactNode[], styles?: TextStyle): ReactNode {
    return super.heading(this.marked(text), styles);
  }

  escape(text: string, styles?: TextStyle): ReactNode {
    return this.mark ? super.text(this.marked(text), styles) : super.escape(text, styles);
  }

  link(children: string | ReactNode[], href: string, styles?: TextStyle, title?: string): ReactNode {
    // A link to a workspace file ("[report](report.pdf)") opens it rather than going to the web.
    const path = /^(https?|mailto|tel):/i.test(href) ? null : this.mentions?.resolve(href);
    children = this.marked(children);
    if (!path) return super.link(children, href, styles, title);
    return (
      <Text selectable={this.textSelectable} key={this.getKey()} accessibilityRole="link" onPress={() => this.open(path)} style={styles}>
        {children}
      </Text>
    );
  }

  table(header: ReactNode[][], rows: ReactNode[][][]): ReactNode {
    return <MarkdownTable key={this.getKey()} header={header} rows={rows} />;
  }
}

function markdownStyles(colors: Colors): MarkedStyles {
  const heading: TextStyle = { color: colors.text, fontWeight: '600', borderBottomWidth: 0, paddingBottom: 0 };
  return {
    text: { color: colors.text, fontSize: 16, lineHeight: 26 },
    strong: { color: colors.text, fontSize: 16, lineHeight: 26, fontWeight: '600' },
    em: { color: colors.text, fontSize: 16, lineHeight: 26 },
    strikethrough: { color: colors.text, fontSize: 16, lineHeight: 26 },
    paragraph: { paddingVertical: 6 },
    link: { color: colors.link, fontStyle: 'normal', fontSize: 16, lineHeight: 26 },
    h1: { ...heading, fontSize: 24, lineHeight: 32, marginTop: 14, marginBottom: 6 },
    h2: { ...heading, fontSize: 21, lineHeight: 28, marginTop: 14, marginBottom: 6 },
    h3: { ...heading, fontSize: 18, lineHeight: 26, marginTop: 12, marginBottom: 4 },
    h4: { ...heading, fontSize: 17, lineHeight: 24, marginTop: 10, marginBottom: 4 },
    h5: { ...heading, fontSize: 16, lineHeight: 24 },
    h6: { ...heading, fontSize: 16, lineHeight: 24 },
    codespan: {
      fontFamily: fonts.mono,
      fontSize: 14,
      color: colors.text,
      backgroundColor: colors.inlineCode,
    },
    blockquote: { borderLeftColor: colors.border, borderLeftWidth: 3, paddingLeft: 12, opacity: 1 },
    hr: { borderBottomColor: colors.border, borderBottomWidth: 1, marginVertical: 16 },
    li: { color: colors.text, fontSize: 16, lineHeight: 26 },
    list: { marginVertical: 2 },
  };
}

// A link reference definition ("[1]: https://…") serves links anywhere in the text, so text with
// one is parsed whole rather than block by block.
const REFERENCE = /^ {0,3}\[[^\]]+\]:/m;

type Split = { text: string; blocks: string[] };

/**
 * The top-level blocks of `text` (each with the blank lines after it), reusing `prev`, the split of
 * text it continues: of that, only the last block (which more text may still extend) is lexed
 * again, so streamed text costs as much as its last block rather than all of it.
 */
function splitBlocks(text: string, prev: Split | null): string[] {
  if (REFERENCE.test(text)) return [text];
  const settled = prev && text.startsWith(prev.text) ? prev.blocks.slice(0, -1) : [];
  let start = settled.reduce((n, b) => n + b.length, 0);
  const rest = text.slice(start);
  const tokens = MarkedLexer(rest, { gfm: true });
  // A block is settled once another one starts after it; the last stays open.
  const lastBlock = tokens.findLastIndex((t) => t.type !== 'space');
  let at = 0;
  let block = '';
  for (let i = 0; i < lastBlock; i++) {
    const raw = tokens[i].raw;
    if (!rest.startsWith(raw, at)) break;
    block += raw;
    at += raw.length;
    if (tokens[i + 1].type !== 'space' && block.trim()) {
      settled.push(block);
      start += block.length;
      block = '';
    }
  }
  return [...settled, text.slice(start)];
}

// Models sometimes switch to HTML emphasis in prose after a widget. Match only
// plain, paired tags at inline token boundaries, leaving code and fences alone.
const HTML_EMPHASIS = /^<(b|strong|i|em)>([\s\S]+?)<\/\1>/i;
class ChatTokenizer extends MarkedTokenizer {
  override tag(src: string) {
    // Let the emphasis tokenizer below consume the pair as one token.
    return HTML_EMPHASIS.test(src) ? undefined : super.tag(src);
  }

  override emStrong(src: string, maskedSrc: string, prevChar?: string) {
    const match = HTML_EMPHASIS.exec(src);
    if (!match) return super.emStrong(src, maskedSrc, prevChar);
    const [raw, tag, text] = match;
    const type: 'strong' | 'em' = /^(b|strong)$/i.test(tag) ? 'strong' : 'em';
    return { type, raw, text, tokens: this.lexer.inlineTokens(text) };
  }
}

/** One top-level block, parsed again only when its own text changes. */
const MarkdownBlock = memo(function MarkdownBlock({ value, live }: { value: string; live: boolean }) {
  const { colors, scheme } = useTheme();
  const styles = useMemo(() => markdownStyles(colors), [colors]);
  const theme = useMemo(
    () => ({ colors: { text: colors.text, link: colors.link, code: colors.codeBg, border: colors.border } }),
    [colors]
  );
  const ws = useWorkspace();
  const selectable = useSelectable();
  const mark = useFindMarker();
  // Made again when the reply finishes (live turns off), so files written while it streamed are found.
  const [revision, setRevision] = useState(0);
  const { renderer, mentions } = useMemo(() => {
    const mentions = ws && new FileMentions(ws);
    return { mentions, renderer: new ChatRenderer(live, mentions, colors.link, selectable, mark) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, ws, colors.link, selectable, mark, revision]);
  useEffect(() => {
    if (!mentions || live) return;
    let disposed = false;
    void mentions.findMissing().then((found) => {
      if (found && !disposed) setRevision((n) => n + 1);
    }).catch(() => {}); // Unreadable folders just leave the name as text.
    return () => { disposed = true; };
  }, [mentions, live, value]);
  // useMarkdown parses during this render whenever the text changed.
  renderer.reset();
  const tokenizer = useMemo(() => new ChatTokenizer(), []);
  const elements = useMarkdown(value, { colorScheme: scheme, styles, theme, renderer, tokenizer });
  const rendered = useFadeNodes(elements, live, colors.text);
  return (
    <>
      {/* Blocks are keyed by position: the renderer keys a block after its children, so the block
          still streaming in would otherwise get a new key, and remount, with every inline token. */}
      {rendered.map((element, i) =>
        isValidElement(element) ? cloneElement(element, { key: i }) : <Fragment key={i}>{element}</Fragment>
      )}
    </>
  );
});

function MarkdownInner({ value: raw, live = false }: { value: string; live?: boolean }) {
  // Prepared from where the text so far was, so streamed text with math costs its newest lines
  // rather than all of it (see prepareMathFrom).
  const [math, setMath] = useState<PreparedMath>(() => prepareMathFrom(raw, live, null));
  let prepared = math;
  if (math.raw !== raw || math.live !== live) {
    prepared = prepareMathFrom(raw, live, math);
    setMath(prepared);
  }
  const value = prepared.out;
  const [split, setSplit] = useState<Split>(() => ({ text: value, blocks: splitBlocks(value, null) }));
  let blocks = split.blocks;
  if (split.text !== value) {
    blocks = splitBlocks(value, split);
    setSplit({ text: value, blocks });
  }
  return (
    <SelectionArea>
      {blocks.map((block, i) => (
        <MarkdownBlock key={i} value={block} live={live && i === blocks.length - 1} />
      ))}
    </SelectionArea>
  );
}

export const Markdown = memo(MarkdownInner);

const styles = StyleSheet.create({
  pending: { height: 140, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginVertical: 10 },
});
