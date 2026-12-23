// An iOS binary built with Xcode 27 closes at launch on iOS 27 without the UIScene life cycle
// (docs/lessons/2026-12-23-ios-app-closes-on-launch-xcode-27.md).
const { sceneAppDelegate, SCENE_MANIFEST } = require('../plugins/with-scene-lifecycle') as {
  sceneAppDelegate(src: string): string;
  SCENE_MANIFEST: { UISceneConfigurations: { UIWindowSceneSessionRoleApplication: { UISceneDelegateClassName: string }[] } };
};
const { plugins } = (require('../app.json') as { expo: { plugins: (string | [string, unknown])[] } }).expo;

const TEMPLATE = `@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?
  var reactNativeFactory: RCTReactNativeFactory?

    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
FirebaseApp.configure()
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif
}
`;

it('hands the window and React Native to the scene delegate, and keeps Firebase', () => {
  const out = sceneAppDelegate(TEMPLATE);
  expect(out).toContain('class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {');
  expect(out).not.toContain('UIWindow(frame:');
  expect(out).not.toContain('startReactNative(');
  expect(out).toContain('FirebaseApp.configure()');
  expect(out).toContain('reactNativeFactory = factory');
});

it('stops the prebuild when the template changed or Firebase is not there', () => {
  expect(() => sceneAppDelegate(TEMPLATE.replace('ExpoAppDelegate {', 'Other {'))).toThrow(/class declaration/);
  expect(() => sceneAppDelegate(TEMPLATE.replace('in: window', 'in: other'))).toThrow(/still creates/);
  expect(() => sceneAppDelegate(TEMPLATE.replace('FirebaseApp.configure()\n', ''))).toThrow(/Firebase/);
});

it('is on in app.json, before the Firebase plugin, with the Expo scene delegate', () => {
  const names = plugins.map((p) => (Array.isArray(p) ? p[0] : p));
  const at = names.indexOf('./plugins/with-scene-lifecycle');
  expect(at).toBeGreaterThanOrEqual(0);
  expect(at).toBeLessThan(names.indexOf('@react-native-firebase/app'));
  expect(SCENE_MANIFEST.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0]?.UISceneDelegateClassName).toBe('EXExpoAppSceneDelegate');
});
