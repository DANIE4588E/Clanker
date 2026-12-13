/** expo-haptics for the desktop app: a PC has nothing to buzz, so every call does nothing. */
export enum ImpactFeedbackStyle {
  Light = 'light',
  Medium = 'medium',
  Heavy = 'heavy',
  Soft = 'soft',
  Rigid = 'rigid',
}
export enum NotificationFeedbackType {
  Success = 'success',
  Warning = 'warning',
  Error = 'error',
}
export enum AndroidHaptics {}
export async function impactAsync(_style?: ImpactFeedbackStyle) {}
export async function notificationAsync(_type?: NotificationFeedbackType) {}
export async function selectionAsync() {}
export async function performAndroidHapticsAsync() {}
