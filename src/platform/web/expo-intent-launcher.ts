/** expo-intent-launcher is Android-only; the desktop app never launches intents. */
export async function startActivityAsync(): Promise<never> {
  throw new Error('Android intents are not available in the desktop app.');
}
export enum ActivityAction {}
