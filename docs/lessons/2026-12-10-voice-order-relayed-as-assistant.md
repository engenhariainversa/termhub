---
symptom: "the tab refused an order the person gave by audio: the relayed message reached it as \"the termhub chat assistant sent this message on its own\""
tags: [chat, audio, on_behalf_of, origin-note, tabs]
evidence: fixed
card: TER-1308
agent: claude
date: 2026-12-10
---
## Cause

The ref the concierge passes as `on_behalf_of` (`message:<id>`) came only from the typed text:
`messageRefLine` returned null for an empty `text`, and `verifyOnBehalfOf` resolved refs only through
the memory item `indexMessage` writes, which skips an empty message. A message of audio alone therefore
had no ref, so `send_input` could only mark the text as the assistant's own, and the tab rightly refused
to act on it. The origin note also quoted `message.text` only, so even a valid ref would have shown the
tab an empty quote.

## Fix

TER-1308: a ready transcript of an audio attachment (`spokenTranscripts`) counts as the person's words.
The ref line is written once the transcript is ready (held turn, or the late-transcript wake via
`lateMessageRefLine`). `verifyOnBehalfOf` accepts a user message with a ready transcript even before
memory indexed it. The message is indexed again with its transcript when it settles, and the origin
note quotes the transcript marked "by voice — audio transcribed by termhub (attachment <id> «name»)".
A pending, failed or empty transcript, and a video, back nothing.

## How to check

Send a voice message in a project chat asking the concierge to relay something to a tab. The
concierge's run text starts with "[termhub] The person sent the message below as audio; its ref is
message:…", and the tab's origin note quotes the transcript as the person's words.
`npx vitest run src/chat/service.test.ts src/terminal/origin-note.test.ts src/control/terminals.test.ts`.
