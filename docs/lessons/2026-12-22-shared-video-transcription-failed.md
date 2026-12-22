---
symptom: "failed: transcription failed (falhou: transcrição falhou) on a video published with share_file"
tags: [chat, attachments, whisper, video, safari, range]
evidence: fixed
card: TER-1362
agent: claude
date: 2026-12-22
---
## Cause

`shareFile` queued every file for extraction like an upload, and the extraction of a video is a whisper
transcription. A screen recording with no audio track cannot be decoded (422), so the row became
`failed` / `TRANSCRIPTION_FAILED`, and neither screen had a video player anyway.

Two traps next to it:

- `setExtracted` replaces the whole `meta`, so a finished extraction drops `meta.source = 'machine'`. Do not
  rely on it alone for rows extracted before this fix: the role of the message (`assistant`) also tells a
  published file.
- Safari only plays a `<video>` from a server that answers `Range` with 206; the download route sent 200.

## Fix

- `isSharedVideo` (`db/repositories/chat-attachments.ts`): `share_file` stores its videos `ready` and never
  queues them; the queue settles one left pending; a migration repairs the stored ones.
- `GET /chat/attachments/:id` answers a single byte range (`parseRange` in `chat/attachments/upload.ts`).
- The web shows a player (`SharedVideo` in `MessageAttachments.tsx`).

## How to check

Publish an `.mp4` with no sound with `share_file`: the message arrives with the player at once.
`GET …/attachments/<id>` with `Range: bytes=0-1` answers 206 and `content-range: bytes 0-1/<size>`.
