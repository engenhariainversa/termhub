import type { TChatAttachment } from '@/services/api/contract';

type Source = { uri: string; headers: Record<string, string> };
type Clip = Pick<TChatAttachment, 'id' | 'name'>;
type Sign = (id: string) => Promise<Source>;

/**
 * A sent audio attachment as a file in the app's cache, for the bubble's player (TER-1036). The
 * download is one signed request: a DPoP proof is single-use, and a player streaming the URL itself
 * would ask again for each range it buffers. A clip already in the cache is not fetched again.
 */
export const cachedAudio = (a: Clip, sign: Sign): Promise<string> => cachedClip(a, sign, 'chat-audio', '.m4a');

/** The same for a published video, played in place (TER-1362). */
export const cachedVideo = (a: Clip, sign: Sign): Promise<string> => cachedClip(a, sign, 'chat-video', '.mp4');

async function cachedClip(a: Clip, sign: Sign, prefix: string, fallbackExt: string): Promise<string> {
  // Loaded on demand, like the transport's upload: `expo-file-system` reaches its native module at
  // import time, and the bubble is rendered by tests where none exists.
  const { File, Paths } = await import('expo-file-system');
  const ext = /\.[a-z0-9]{1,5}$/i.exec(a.name)?.[0] ?? fallbackExt;
  const file = new File(Paths.cache, `${prefix}-${a.id}${ext}`);
  if (file.exists) return file.uri;
  const source = await sign(a.id);
  const done = await File.downloadFileAsync(source.uri, file, { headers: source.headers });
  return done.uri;
}
