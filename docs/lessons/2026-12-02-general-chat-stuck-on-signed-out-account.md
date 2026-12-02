---
symptom: "This chat's Claude account is not signed in on this machine. Sign in there (claude, then /login) and send the message again. — on every message of the general chat (/chat), earlier \"subscription refused\""
tags: [chat, account-fallback, claude-login, subscription, general-chat]
evidence: fixed
card: TER-1229
pr: https://github.com/engenhariainversa/termhub/pull/621
agent: claude
date: 2026-12-02
---
## Cause

The general chat (`/chat`, the account-wide `chat_conversations` row) runs on the pair stored on that
row: `machine_id` and `ai_account_id` (null = the machine's default login), set by the host picker
(`POST /api/chat/host`). The person's row still named a login whose subscription had ended and that was
later signed out. Removing that account from every project's Setup changed nothing: the general chat
never reads the Setups.

Only the usage limit (`USAGE_LIMIT`, TER-588) ever moved a chat to another account. `AUTH_FAILED`
(`authentication_failed` in the CLI's stream) and `SUBSCRIPTION_BLOCKED` (TER-1195) ended the turn as
they were, on every message, and the concierge had no tool to move the general chat
(`set_chat_account` took only project chats).

## Fix

- `set_chat_account` without `project_id` moves the general chat to any Claude account of the
  person's agent machines (PR #620). That is how the chat was unblocked, without touching the database.
- `pickUsable` (`apps/server/src/chat/account-fallback.ts`): on `AUTH_FAILED` / `SUBSCRIPTION_BLOCKED`
  before the answer said anything, the turn goes to the next usable account (project order for a
  project chat, else the person's own accounts, same machine first), with an `account_unusable`
  notice. The general chat stays on the account that took over (`moveHostKeepingSession`), and a
  project chat leaves the failing one aside for an hour (`markUnusable`).
- The web picker lists every account as "label · machine"; the app's sheet marks the one in use.

## How to check

`npx vitest run src/chat/service.test.ts -t TER-1229` in `apps/server`. In production the log shows
`chat: account cannot run, answering on another account` with `reason`. Which account a general chat
uses: the host line at the top of /chat, or `set_chat_account` (its answer names `previous`).
A stale MCP client keeps the old `set_chat_account` schema (project_id required) until it reconnects:
call it from a fresh session.
