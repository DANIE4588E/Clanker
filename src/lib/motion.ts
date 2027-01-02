import { Platform } from 'react-native';
import { Easing } from 'react-native-reanimated';

/**
 * How menus, sheets and folding sections move. An iPhone gets the system's own curve, which starts
 * quickly and takes its time to settle; at the shorter times used elsewhere most of the way is
 * covered in the first few frames, which reads as a jump there.
 */
const IOS = Platform.OS === 'ios';
const SYSTEM = Easing.bezier(0.32, 0.72, 0, 1);

export const entering = (duration: number) =>
  IOS ? { duration: Math.round(duration * 1.5), easing: SYSTEM } : { duration, easing: Easing.bezier(0.23, 1, 0.32, 1) };

export const leaving = (duration: number) =>
  IOS ? { duration: Math.round(duration * 1.5), easing: SYSTEM } : { duration, easing: Easing.bezier(0.3, 0, 0.8, 0.6) };

/** A section folding open or shut, and controls changing places. */
export const FOLD = { duration: 340, easing: SYSTEM };

/** What moves along with an iPhone's keyboard, in about the time the keyboard takes. */
export const WITH_KEYBOARD = { duration: 350, easing: SYSTEM };
