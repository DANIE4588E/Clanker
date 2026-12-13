import { Platform } from 'react-native';

/**
 * Props that hide a purely decorative <Svg> from screen readers. On web (the desktop app)
 * react-native-svg hands its props straight to the DOM <svg>, where React rejects the native
 * accessibility props, so use the ARIA attribute there instead.
 */
export const decorativeSvg =
  Platform.OS === 'web'
    ? ({ 'aria-hidden': true } as const)
    : ({ accessibilityElementsHidden: true, importantForAccessibility: 'no' } as const);
