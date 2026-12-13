import { useEffect, useLayoutEffect, useRef, useState, type ComponentRef, type RefObject } from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextInputInstance, type TextStyle } from 'react-native';
import type { MentionSpan } from '@/lib/mentions';

type Props = {
  /** The composer's text box; on the web, a <textarea>. */
  input: RefObject<TextInputInstance | null>;
  spans: MentionSpan[];
  /** The text box's font, size, line height and padding, so the copy lines up with it exactly. */
  textStyle: StyleProp<TextStyle>;
  color: string;
  mentionColor: string;
};

/**
 * Colors the mentions in the desktop composer. A web <textarea> draws all its text in one style,
 * so the text is drawn again behind it with the mentions in color, and the textarea's own text is
 * made transparent (its caret and selection still show). Laid out with the same font and padding,
 * the copy sits exactly under the typed text; it follows the textarea's scrolling and leaves room
 * for its scrollbar. Web only: the native text box colors its runs itself.
 */
export function MentionBackdrop({ input, spans, textStyle, color, mentionColor }: Props) {
  const box = useRef<ComponentRef<typeof View>>(null);
  // The width the textarea's scrollbar takes, once it has more lines than it shows.
  const [gutter, setGutter] = useState(0);

  const follow = () => {
    const area = input.current as unknown as HTMLTextAreaElement | null;
    const node = box.current as unknown as HTMLElement | null;
    if (!area || !node) return;
    node.scrollTop = area.scrollTop;
    return area;
  };

  // After each change of text, the copy has its new lines and can scroll as far as the textarea.
  useLayoutEffect(() => {
    follow();
  });

  useEffect(() => {
    const area = input.current as unknown as HTMLTextAreaElement | null;
    if (!area) return;
    const measure = () => {
      follow();
      setGutter(area.offsetWidth - area.clientWidth);
    };
    measure();
    area.addEventListener('scroll', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(area);
    return () => {
      area.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  // A textarea shows a last, empty line after a final line break; a block of text drops it.
  const last = spans[spans.length - 1];
  const trail = last?.text.endsWith('\n') ? '​' : '';

  return (
    <View ref={box} pointerEvents="none" style={styles.box} aria-hidden>
      <Text style={[textStyle, { color, paddingRight: gutter }]}>
        {spans.map((s, i) =>
          s.mention ? (
            <Text key={i} style={{ color: mentionColor }}>
              {s.text}
            </Text>
          ) : (
            s.text
          )
        )}
        {trail}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden' },
});
