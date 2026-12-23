// Moves the iOS app to the UIScene life cycle. UIKit on iOS 27 asserts at launch (EXC_BREAKPOINT in
// _UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption) when an app built with the iOS 27 SDK
// (Xcode 27) has not adopted it. Expo 57 ships a scene delegate, but its prebuild template still creates
// the window in the AppDelegate. So:
// - Info.plist gets one window scene whose delegate is Expo's (Objective-C name EXExpoAppSceneDelegate):
//   it creates the window, starts React Native and forwards URLs and user activities to the AppDelegate.
// - AppDelegate.swift conforms to ExpoReactNativeFactoryProvider and does neither of those anymore.
// Mods run last plugin first, so it is listed before @react-native-firebase/app, which anchors its own
// line on code this one removes.
// When the Expo template changes and the expected code is not there, prebuild fails instead of producing
// an app that closes on launch. Drop this plugin when the template adopts scenes (SDK 58).
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const SCENE_MANIFEST = {
  UIApplicationSupportsMultipleScenes: false,
  UISceneConfigurations: {
    UIWindowSceneSessionRoleApplication: [
      { UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: 'EXExpoAppSceneDelegate' },
    ],
  },
};

/** The AppDelegate of the Expo 57 template, moved to scenes. Throws when the template no longer matches. */
function sceneAppDelegate(original) {
  const src = original
    .replace(/class AppDelegate: ExpoAppDelegate \{/, 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {')
    .replace(/^\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n/m, '')
    .replace(/^\s*factory\.startReactNative\(\s*withModuleName: "main",\s*in: window,\s*launchOptions: launchOptions\)\n/m, '');
  if (!src.includes('ExpoReactNativeFactoryProvider {')) {
    throw new Error('with-scene-lifecycle: AppDelegate class declaration not found');
  }
  if (src.includes('UIWindow(frame:') || src.includes('startReactNative(')) {
    throw new Error('with-scene-lifecycle: the AppDelegate still creates the window or starts React Native');
  }
  if (!src.includes('FirebaseApp.configure()')) {
    throw new Error('with-scene-lifecycle: FirebaseApp.configure() is missing; list this plugin before @react-native-firebase/app');
  }
  return src;
}

module.exports = function withSceneLifecycle(config) {
  const withPlist = withInfoPlist(config, (cfg) => {
    cfg.modResults.UIApplicationSceneManifest = SCENE_MANIFEST;
    return cfg;
  });
  return withAppDelegate(withPlist, (cfg) => {
    if (cfg.modResults.language !== 'swift') throw new Error('with-scene-lifecycle: expected a Swift AppDelegate');
    cfg.modResults.contents = sceneAppDelegate(cfg.modResults.contents);
    return cfg;
  });
};
module.exports.sceneAppDelegate = sceneAppDelegate;
module.exports.SCENE_MANIFEST = SCENE_MANIFEST;
