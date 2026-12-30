/**
 * Faster on-device dictation on arm64 phones.
 *
 * whisper.rn 0.7 builds its engine for armv8.2 + fp16 at most. ggml picks its kernels when it is
 * compiled, so without `dotprod` or `i8mm` the quantised speech models (Q4_0 Parakeet, Q5_0
 * Whisper) run on the slow fallback, although nearly every phone since about 2018 has dotprod and
 * those since about 2022 have i8mm too. This adds one library for each and makes the loader pick the
 * best one the CPU reports. Phones without them load the same library as before.
 *
 * whisper.rn has no option for this, so prebuild edits its sources in node_modules. Running it
 * again changes nothing, and it stops the build if an update moves the code it hooks into.
 */
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const TAG = '@clanker fast-speech';

function patchCMake(contents) {
  if (contents.includes(TAG)) return contents;
  const anchor = /^([ \t]*)build_library\("rnwhisper_v8fp16_va_2".*$/m;
  if (!anchor.test(contents)) throw new Error('withFastSpeech: whisper.rn CMakeLists.txt has no rnwhisper_v8fp16_va_2 library to extend.');
  return contents.replace(anchor, (line, indent) =>
    [
      `${indent}# ${TAG}`,
      `${indent}build_library("rnwhisper_v8_dotprod_i8mm" "arm" "-march=armv8.2-a+fp16+dotprod+i8mm")`,
      `${indent}build_library("rnwhisper_v8_dotprod" "arm" "-march=armv8.2-a+fp16+dotprod")`,
      line,
    ].join('\n')
  );
}

function patchLoader(contents) {
  if (contents.includes(TAG)) return contents;
  const anchor = /^([ \t]*)if \(hasFp16 && tryLoadLibrary\("rnwhisper_v8fp16_va_2"\)\) \{/m;
  if (!anchor.test(contents)) throw new Error('withFastSpeech: whisper.rn RNWhisper.java no longer loads rnwhisper_v8fp16_va_2.');
  return contents.replace(anchor, (line, indent) =>
    [
      `${indent}// ${TAG}: /proc/cpuinfo calls dotprod "asimddp".`,
      `${indent}boolean hasDotprod = hasFp16 && cpuFeatures.contains(" asimddp");`,
      `${indent}if (hasDotprod && cpuFeatures.contains(" i8mm") && tryLoadLibrary("rnwhisper_v8_dotprod_i8mm")) {`,
      `${indent}  libsLoaded = true;`,
      `${indent}  return true;`,
      `${indent}}`,
      `${indent}if (hasDotprod && tryLoadLibrary("rnwhisper_v8_dotprod")) {`,
      `${indent}  libsLoaded = true;`,
      `${indent}  return true;`,
      `${indent}}`,
      line,
    ].join('\n')
  );
}

function patchFile(file, patch) {
  const before = fs.readFileSync(file, 'utf8');
  const after = patch(before);
  if (after !== before) fs.writeFileSync(file, after);
}

module.exports = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const main = path.join(cfg.modRequest.projectRoot, 'node_modules', 'whisper.rn', 'android', 'src', 'main');
      patchFile(path.join(main, 'CMakeLists.txt'), patchCMake);
      patchFile(path.join(main, 'java', 'com', 'rnwhisper', 'RNWhisper.java'), patchLoader);
      return cfg;
    },
  ]);

module.exports.patchCMake = patchCMake;
module.exports.patchLoader = patchLoader;
