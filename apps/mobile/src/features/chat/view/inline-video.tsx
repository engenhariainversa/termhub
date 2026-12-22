import { useEvent } from 'expo';
import { VideoView, useVideoPlayer } from 'expo-video';
import { useEffect } from 'react';

/**
 * A video file playing in place, with the system's controls and full screen (TER-1362). Importing this
 * file reaches the `expo-video` native module, which older binaries lack: only `inlineVideo()` may load it.
 */
export function InlineVideo({ uri, label, onError }: { uri: string; label: string; onError(): void }) {
  const player = useVideoPlayer(uri, (p) => p.play());
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  useEffect(() => {
    if (status === 'error') onError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  return <VideoView player={player} nativeControls contentFit="contain" accessibilityLabel={label} style={{ width: '100%', height: '100%' }} />;
}
