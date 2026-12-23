// Older store builds that take the same OTA bundle as the current version.
//
// An update goes to runtime `expo.version` (app.config.js). When a version bump only changed
// native metadata (a privacy manifest, a permission string) and no native module, binaries of the
// previous version run the new JS just as well; listing them here makes every publish also go out
// under their runtime, so a phone that has not installed the newer build still gets the update.
//
// `for` pins the list to the version it was checked against: once `expo.version` moves, the list
// stops applying until someone checks the new native diff and updates `for`. Never list a version
// whose binary lacks a native module the current JS imports. The version bump itself ships to
// TestFlight on its own after the merge ("Mobile TestFlight (hulk)" workflow); review this list in the
// same PR as the bump, not after the build.
module.exports = {
  for: '0.9.1',
  // 0.9.0 → 0.9.1 only fixes how the binary launches (no module the JS sees), so 0.9.0 is listed too.
  // 0.8.0 → 0.9.0 adds the expo-video native module (TER-1362), which the bundle only requires after
  // finding it in the binary (view/inline-video-loader.ts): older builds keep the file card and run the rest.
  // 0.7.1 → 0.8.0 is a clean store build of the JS shipped by OTA since 0.7.1 (TER-1109): no new
  // native module, dependency or config, so 0.7.1 binaries run this JS. 0.7.0 → 0.7.1 added the
  // expo-clipboard native module (TER-994) and 0.6.0 → 0.7.0 modules/key-commands (TER-368),
  // which the composer imports: nothing older than 0.7.1 can run it.
  runtimes: ['0.9.0', '0.8.0', '0.7.1'],
};

/** The extra runtimes to publish to when the app is at `version`. */
module.exports.compatibleRuntimes = function compatibleRuntimes(version, list = module.exports) {
  if (list.for !== version) return [];
  return list.runtimes.filter((runtime) => runtime !== version);
};

if (require.main === module) {
  const { version } = require('./app.json').expo;
  process.stdout.write(module.exports.compatibleRuntimes(version).join('\n'));
}
