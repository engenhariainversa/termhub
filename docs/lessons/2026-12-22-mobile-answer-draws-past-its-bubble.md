---
symptom: "iOS app chat: a long answer draws past its own bubble, over the day line and the rows after it, after \"Conversa compactada\""
tags: [mobile, ios, layout, yoga, markdown, chat]
evidence: observed
card: TER-1361
agent: claude
date: 2026-12-22
---
## Cause

The assistant bubble was `self-start max-w-[92%]`, so it shrank to fit its content. The bubble got
its width from its text, but `react-native-markdown-display` lays out each list item as a row with
the content in `flex: 1` (basis 0). So the height of a list item's text depended on the width of the
bubble that held it. On the device the bubble came out narrow (about 240 pt of the 332 allowed:
basis-0 items add almost nothing to a fit-content width). After the thread re-laid out (the
"Conversa compactada" banner coming into the header), the bubble kept a height that ended before the
answer's last section. The time line sat on top of the text, and "Ainda falta: …" drew below the
bubble, over the next rows. Plain `yoga-layout` in Node lays the same tree out correctly, so the
stale height comes from the native measuring path, not from the flex rules themselves. The screen
only showed the symptom: it was not reproduced on a simulator.

## Fix

An answer with Markdown blocks (a second line, or a list, heading, quote, table or fence on its only
line) takes the column's whole width, `w-[92%]` (`fillsColumn` in
`apps/mobile/src/features/chat/model/answer-width.ts`). The text is then measured against a fixed width
and never against one it depends on. A short one-line answer keeps `max-w-[92%]`.

## How to check

`npx jest src/features/chat` in `apps/mobile`. On the phone, open a chat with a long answer made of
lists and run "Compactar": the bubble spans the column and the answer stays inside it.
