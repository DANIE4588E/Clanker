import type { ElementContent } from 'hast';
import { useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEventHandler, type ReactNode } from 'react';
import { colorFor, highlight, palettes, type Palette } from '@/lib/syntax';
import { useTheme } from '@/lib/theme';

const aliases = new Map(Object.entries({
  mjs: 'js', cjs: 'js', mts: 'ts', cts: 'ts', jsonc: 'json', jsonl: 'json',
  htm: 'html', xhtml: 'html', vue: 'xml', svelte: 'xml', mdx: 'md',
  zsh: 'bash', env: 'ini', gql: 'graphql', patch: 'diff', kts: 'kotlin',
}));

function languageFor(name: string) {
  const lower = name.toLowerCase();
  if (lower === 'makefile') return lower;
  const ext = lower.split('.').pop();
  if (!ext || !lower.includes('.') || ext === 'txt') return null;
  return aliases.get(ext) ?? ext;
}

function tokens(nodes: ElementContent[], palette: Palette): ReactNode[] {
  return nodes.map((node, i) => {
    if (node.type === 'text') return node.value;
    if (node.type !== 'element') return null;
    const color = colorFor(node.properties.className, palette);
    return <span key={i} style={{ color }}>{tokens(node.children, palette)}</span>;
  });
}

// Both layers need identical metrics, including across token boundaries.
const metrics: CSSProperties = {
  position: 'absolute', inset: 0, width: '100%', height: '100%',
  border: 'none', padding: '10px 12px', margin: 0, boxSizing: 'border-box',
  fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace',
  fontSize: 13, lineHeight: '19px', fontVariantLigatures: 'none', tabSize: 4, whiteSpace: 'pre',
};

/** Leave input, selection, scrolling and undo to the native textarea. The inert layer
 * underneath only paints text, so syntax spans never change the caret or saved value. */
export function CodeInput({ name, value, wrap, onChange, onKeyDown }: {
  name: string;
  value: string;
  /** Long lines wrap, rather than scroll sideways. */
  wrap?: boolean;
  onChange: (text: string) => void;
  onKeyDown: KeyboardEventHandler<HTMLTextAreaElement>;
}) {
  const { colors, scheme } = useTheme();
  const area = useRef<HTMLTextAreaElement>(null);
  const ink = useRef<HTMLDivElement>(null);
  const painted = useMemo(() => {
    const language = languageFor(name);
    // Don't run grammars or build thousands of spans on every edit of a huge file.
    if (!language || !value || value.length > 100_000) return null;
    const tree = highlight(value.replace(/\r\n?/g, '\n'), language, 100_000);
    return tree ? tokens(tree.children as ElementContent[], palettes[scheme]) : null;
  }, [name, value, scheme]);

  function syncScroll() {
    const el = area.current;
    if (!el || !ink.current) return;
    ink.current.style.transform = `translate(${-el.scrollLeft}px, ${-el.scrollTop}px)`;
    // Wrapped lines break where the textarea's do, which its scrollbar narrows.
    ink.current.style.width = wrap ? `${el.clientWidth}px` : '100%';
  }
  useLayoutEffect(() => {
    syncScroll();
    if (!wrap || !area.current) return;
    const resized = new ResizeObserver(syncScroll);
    resized.observe(area.current);
    return () => resized.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [painted, wrap]);
  const layer: CSSProperties = wrap ? { ...metrics, whiteSpace: 'pre-wrap', overflowWrap: 'break-word' } : metrics;

  return (
    <div style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', background: colors.background }}>
      {painted && (
        <div aria-hidden="true" ref={ink} style={{ ...layer, color: colors.text, pointerEvents: 'none', userSelect: 'none' }}>
          {painted}
        </div>
      )}
      <textarea
        ref={area} value={value} spellCheck={false} wrap={wrap ? 'soft' : 'off'} autoCapitalize="off" autoComplete="off"
        aria-label={name} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} onScroll={syncScroll}
        style={{
          ...layer, resize: 'none', outline: 'none', overflow: 'auto',
          color: painted ? 'transparent' : colors.text, caretColor: colors.text, background: 'transparent',
        }}
      />
    </div>
  );
}
