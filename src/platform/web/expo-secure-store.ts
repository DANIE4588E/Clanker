/**
 * expo-secure-store for the desktop app's web build: the OS keychain (Windows Credential Manager,
 * macOS Keychain, Secret Service), through the desktop host.
 */
import { localJson } from '../desktop';

export const AFTER_FIRST_UNLOCK = 0;
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 1;
export const ALWAYS = 2;
export const WHEN_PASSCODE_SET_THIS_DEVICE_ONLY = 3;
export const ALWAYS_THIS_DEVICE_ONLY = 4;
export const WHEN_UNLOCKED = 5;
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 6;

export type SecureStoreOptions = { keychainService?: string; requireAuthentication?: boolean };

const keyOf = (key: string, options?: SecureStoreOptions) => (options?.keychainService ? `${options.keychainService}:${key}` : key);

export async function isAvailableAsync() {
  return true;
}

export async function getItemAsync(key: string, options?: SecureStoreOptions): Promise<string | null> {
  const r = await localJson<{ value: string | null }>('/local/secrets/get', { key: keyOf(key, options) });
  return r.value ?? null;
}

export async function setItemAsync(key: string, value: string, options?: SecureStoreOptions) {
  await localJson('/local/secrets/set', { key: keyOf(key, options), value });
}

export async function deleteItemAsync(key: string, options?: SecureStoreOptions) {
  await localJson('/local/secrets/delete', { key: keyOf(key, options) });
}

export function getItem(): never {
  throw new Error('Use getItemAsync in the desktop app.');
}
export function setItem(): never {
  throw new Error('Use setItemAsync in the desktop app.');
}
export function canUseBiometricAuthentication() {
  return false;
}
