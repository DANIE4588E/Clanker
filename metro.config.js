// Learn more https://docs.expo.dev/guides/customizing-metro
const crypto = require('crypto');
const path = require('path');
const { getConfig } = require('expo/config');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

/**
 * Web builds have the app config (its version, name and so on) written into expo-constants as it's
 * transformed, but Metro's cache doesn't know the result depends on it: after a version bump, the
 * desktop app would still be built with the old version. With the config in the cache's key, a change
 * to it starts a fresh cache.
 */
const { exp } = getConfig(__dirname, { isPublicConfig: true, skipSDKVersionRequirement: true });
config.cacheVersion = crypto.createHash('sha1').update(JSON.stringify([config.cacheVersion, exp])).digest('hex');

/**
 * The desktop app runs the web build (desktop/README.md). There, native-only modules are swapped for
 * versions backed by the desktop's Rust host, so the app's code uses the same imports everywhere.
 * Phone builds are untouched: this applies only when bundling for web.
 */
const shimDir = path.join(__dirname, 'src', 'platform', 'web');
const WEB_SHIMS = {
  'expo-document-picker': 'expo-document-picker.ts',
  'expo-file-system': 'expo-file-system.ts',
  'expo-haptics': 'expo-haptics.ts',
  'expo-image': 'expo-image.tsx',
  'expo-image-manipulator': 'expo-image-manipulator.ts',
  'expo-image-picker': 'expo-image-picker.ts',
  'expo-intent-launcher': 'expo-intent-launcher.ts',
  'expo-secure-store': 'expo-secure-store.ts',
  'expo-sharing': 'expo-sharing.ts',
  'expo-web-browser': 'expo-web-browser.ts',
  'llama.rn': 'llama.rn.ts',
  'react-native-webview': 'react-native-webview.tsx',
};

/** iPhone builds draw the app's Feather icons as SF Symbols (src/platform/ios/Feather.tsx). */
const iosShimDir = path.join(__dirname, 'src', 'platform', 'ios');
const FEATHER = '@expo/vector-icons/Feather';

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'ios' && moduleName === FEATHER && !context.originModulePath.startsWith(iosShimDir)) {
    return { type: 'sourceFile', filePath: path.join(iosShimDir, 'Feather.tsx') };
  }
  const shim = platform === 'web' && WEB_SHIMS[moduleName];
  // A shim importing the module it wraps gets the real one.
  if (shim && !context.originModulePath.startsWith(shimDir)) {
    return { type: 'sourceFile', filePath: path.join(shimDir, shim) };
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
