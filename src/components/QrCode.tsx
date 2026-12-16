import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { encode } from 'uqr';

/** A QR code, always dark on white with its quiet margin, which cameras need in dark mode too. */
export function QrCode({ text, size, label }: { text: string; size: number; label: string }) {
  const { path, width } = useMemo(() => {
    const qr = encode(text, { ecc: 'L', border: 3 });
    const path = qr.data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join('');
    return { path, width: qr.size };
  }, [text]);
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: size, height: size, borderRadius: 12, overflow: 'hidden', backgroundColor: '#fff' }}>
      <Svg width={size} height={size} viewBox={`0 0 ${width} ${width}`}>
        <Path d={path} fill="#000" />
      </Svg>
    </View>
  );
}
