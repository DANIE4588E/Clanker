import { memo, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { useTheme } from '@/lib/theme';
import { HorizontalScroll } from './HorizontalScroll';

// Narrowest a column gets before the table runs past the screen and scrolls sideways.
const MIN_COLUMN = 150;
// The assistant row's side padding.
const GUTTER = 32;
// The table's border, both sides: a table filling the measured room exactly would scroll by this much.
const BORDER = 2;

type Props = { header: ReactNode[][]; rows: ReactNode[][][] };

function MarkdownTableInner({ header, rows }: Props) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  // On a computer the chat is a centred column, often much narrower than the window, so the table
  // measures the room it has there. A phone's chat spans the screen, so the window's width does.
  const [measured, setMeasured] = useState(0);
  const onLayout =
    Platform.OS === 'web' ? (e: LayoutChangeEvent) => setMeasured(Math.floor(e.nativeEvent.layout.width)) : undefined;
  const available = measured ? measured - BORDER : width - GUTTER;
  // Fills the width when the columns fit; otherwise each keeps a readable width and the table scrolls.
  const columnWidth = Math.max(MIN_COLUMN, Math.floor(available / Math.max(header.length, 1)));

  const row = (cells: ReactNode[][], key: string, isHeader: boolean) => (
    <View
      key={key}
      style={[
        styles.row,
        { borderTopColor: colors.border },
        isHeader ? { backgroundColor: colors.codeHeader, borderTopWidth: 0 } : null,
      ]}
    >
      {cells.map((cell, i) => (
        <View
          key={i}
          style={[styles.cell, { width: columnWidth, borderLeftColor: colors.border }, i === 0 && styles.first]}
        >
          {cell}
        </View>
      ))}
    </View>
  );

  return (
    <View onLayout={onLayout}>
      <HorizontalScroll style={styles.scroll} webScrollbar>
        <View style={[styles.table, { borderColor: colors.border }]}>
          {row(header, 'h', true)}
          {rows.map((cells, i) => row(cells, `r${i}`, false))}
        </View>
      </HorizontalScroll>
    </View>
  );
}

export const MarkdownTable = memo(MarkdownTableInner);

const styles = StyleSheet.create({
  scroll: { marginVertical: 8 },
  table: { borderWidth: 1, borderRadius: 8, overflow: 'hidden' },
  row: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  cell: { padding: 8, borderLeftWidth: StyleSheet.hairlineWidth },
  first: { borderLeftWidth: 0 },
});
