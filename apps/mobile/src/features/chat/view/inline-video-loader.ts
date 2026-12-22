// The video player, where the binary has one (TER-1362). `expo-video` is a native module that came with
// 0.9.0; the same bundle also goes over the air to older builds (ota-runtimes.js), where importing it
// throws. So it is looked up at run time, as `services/clipboard.ts` does, and only then required.
import { requireOptionalNativeModule } from 'expo';
import type { InlineVideo } from './inline-video';

let cached: typeof InlineVideo | null | undefined;

/** The inline player, or null on a binary without the module: the video then stays a file card. */
export function inlineVideo(): typeof InlineVideo | null {
  if (cached === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      cached = requireOptionalNativeModule('ExpoVideo') ? (require('./inline-video') as { InlineVideo: typeof InlineVideo }).InlineVideo : null;
    } catch {
      cached = null;
    }
  }
  return cached;
}
