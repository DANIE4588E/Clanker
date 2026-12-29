const { withAndroidManifest } = require('expo/config-plugins');

// Incremental prebuild reuses the old image-picker removal marker even after the
// opt-out is gone. Restore only the permission explicitly requested by Clanker.
module.exports = (config) => withAndroidManifest(config, (mod) => {
  const audio = 'android.permission.RECORD_AUDIO';
  if (mod.android?.permissions?.includes(audio)) {
    for (const { $ } of mod.modResults.manifest['uses-permission'] ?? []) {
      if ($['android:name'] === audio && $['tools:node'] === 'remove') delete $['tools:node'];
    }
  }
  return mod;
});
