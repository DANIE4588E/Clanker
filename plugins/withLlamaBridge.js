/**
 * Lets llama.rn compile for iOS on React Native 0.88, which no longer declares RCTCxxBridge.
 *
 * llama.rn 0.12.9 reads the JavaScript runtime through that class. 0.13 declares what it needs of
 * it itself instead; this makes the same change to the pinned version, in node_modules, when
 * `expo prebuild` runs for iOS. Android's build isn't touched. Running it again changes nothing, and
 * it stops the build if the code it edits has moved. Delete it once llama.rn is 0.13 or later.
 */
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

const ACCESS = 'RNLlamaBridgeRuntimeAccess';
const PROTOCOL = `@protocol ${ACCESS} <NSObject>
@property (nonatomic, readonly) void *runtime;
@property (nonatomic, readonly) std::shared_ptr<facebook::react::CallInvoker> jsCallInvoker;
@end`;
const ANCHOR = '@implementation RNLlama {';

function patch(contents) {
  // Ours, or a version that has it already.
  if (contents.includes(ACCESS)) return contents;
  if (!contents.includes(ANCHOR) || !contents.includes('RCTCxxBridge *cxxBridge')) {
    throw new Error('withLlamaBridge: llama.rn RNLlama.mm no longer has the code to change.');
  }
  return contents
    .replace(ANCHOR, `${PROTOCOL}\n\n${ANCHOR}`)
    .replace('RCTCxxBridge *cxxBridge', `id<${ACCESS}> cxxBridge`)
    .replaceAll('(RCTCxxBridge *)', `(id<${ACCESS}>)`)
    .replace('cxxBridge.jsCallInvoker ?: bridge.jsCallInvoker', 'cxxBridge.jsCallInvoker');
}

module.exports = (config) =>
  withDangerousMod(config, [
    'ios',
    (mod) => {
      const file = path.join(path.dirname(require.resolve('llama.rn/package.json', { paths: [mod.modRequest.projectRoot] })), 'ios', 'RNLlama.mm');
      const before = fs.readFileSync(file, 'utf8');
      const after = patch(before);
      if (after !== before) fs.writeFileSync(file, after);
      return mod;
    },
  ]);
module.exports.patch = patch;
