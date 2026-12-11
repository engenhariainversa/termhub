---
symptom: "Answering a tab's question card closes it as \"Respondida na aba\" (409 TAB_PROMPT_CHANGED), nothing reaches the tab, and the answer is not in memory"
tags: [chat, tab-questions, screen-check, claude-code, memory]
evidence: fixed
card: TER-1318
agent: claude
date: 2026-12-11
---
## Cause

Before typing a card's answer, `answerTabQuestion` reads the tab and checks that the dialog is still
there: the last non-blank line must hold the footer `DIALOG_FOOTER` (`apps/server/src/chat/permission-dialog.ts`).
The check compared `Esc to cancel` with the case. Claude Code 2.1.346 writes its footers in lower case:

- question: `↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel`
- permission: `tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`

With no footer found, the server took the dialog for gone, closed the card as `answered_in_tab` and
answered 409 without typing anything. That code path also threw the person's choice away, so it never
became a decision in memory. Found on the EI rebrand card (4 questions): the app log showed only
`POST /api/chat/tab-questions/<id>/answer` → 409, with no `tab question not recognised on screen` line,
because that line is only logged when a footer is seen.

`monitor/cli-dialogs.ts` had the same assumption (`^Esc to …` with a capital E at the start of the line,
and `Type something.` with a period where 2.1.346 shows `Type something else`).

## Fix

- `dialogFooterVisible` compares without case. `CLAUDE_FOOTER` in `cli-dialogs.ts` is case-insensitive and
  also matches the hint after a `·`; `QUESTION_MARKS` accepts `Type something else`.
- A click on a card the tab has moved past still records the choice as a decision (trust `person`), so
  the chat does not have to ask again.
- Real 2.1.346 captures are in `apps/server/src/chat/fixtures/tab-questions/screen-*-2.1.346.txt`.

## How to check

`npm test -w @termhub/server -- src/chat/tab-question-answer.test.ts src/chat/permission-dialog.test.ts src/monitor/cli-dialogs.test.ts`
(tests marked TER-1318). When a new Claude Code version ships, capture its question and permission
dialogs in a throwaway tmux server (`tmux -L th-test`, `claude --permission-mode default`) and compare
the last line with the fixtures. A 409 on `/answer` with no `not recognised on screen` log line means the
footer was not seen at all.
