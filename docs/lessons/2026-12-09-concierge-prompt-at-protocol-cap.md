---
symptom: "concierge-prompt.test.ts: expected 8332 to be less than or equal to 8000 (fits the protocol cap with the longest project prompt)"
tags: [chat, concierge, prompt, mcp]
evidence: fixed
card: TER-1309
agent: claude
date: 2026-12-09
---
## Cause

`ORCHESTRATOR_PROMPT` (`apps/server/src/chat/concierge-prompt.ts`) plus the longest project prompt
(4000 characters) must fit the protocol's `append_system_prompt` cap of 8000. On 2026-12-09 the
orchestrator prompt was 3997 characters: one character of room. Any new rule line (TER-1309's was 332
characters) breaks the test.

## Fix

Put tool-specific guidance in the description of the MCP tool it is about (`apps/server/src/mcp/tools.ts`),
which the concierge reads when it uses the tool and which has no such cap. TER-1309's "propose the
words in a ```reply fence" rule went into `send_input`'s description (`PROPOSED_REPLY_NOTE`) instead of
the orchestrator prompt. Only rules that apply to every turn belong in the prompt; to add one there,
shorten another first.

## How to check

`npx vitest run src/chat/concierge-prompt.test.ts` in `apps/server` (node:22) passes.
