---
symptom: "EXC_BREAKPOINT (SIGTRAP) ___UIApplicationEvaluateRuntimeIssueForNoSceneLifecycleAdoption_block_invoke: the TestFlight app closes as soon as it opens"
tags: [mobile, ios, testflight, xcode, expo, crash]
evidence: fixed
card: TER-1362
pr: https://github.com/engenhariainversa/termhub/pull/666
agent: claude
date: 2026-12-23
---
## Cause

0.9.0 (202612221931) was the first store build made with Xcode 27, so it links the iOS 27 SDK. On iOS 27
UIKit stops any such app at launch when it has not adopted the UIScene life cycle, and the Expo 57
prebuild template still creates its window in the AppDelegate. It dies before any JS runs: neither the
OTA nor the new `expo-video` module had a part in it, and no OTA can fix it. The same binary opens fine
on iOS 26, which makes the crash easy to miss on an older simulator.

App Store Connect had no trace of it: `betaFeedbackCrashSubmissions` only lists what a tester sends.

## Fix

`apps/mobile/plugins/with-scene-lifecycle.js`: the Info.plist gets a window scene handled by Expo's
`EXExpoAppSceneDelegate`, and the AppDelegate becomes an `ExpoReactNativeFactoryProvider` that no longer
creates the window or starts React Native. Prebuild fails if the template changes. It is a native change,
so it needs a new version and a new build (0.9.1).

## How to check

Before uploading a build made with a new Xcode, open a Release build on a simulator of that Xcode's iOS
**and** of the previous one: `xcodebuild build -configuration Release -sdk iphonesimulator`, then
`xcrun simctl install` / `launch`, and look for `~/Library/Logs/DiagnosticReports/termhub-*.ips` on the Mac.
