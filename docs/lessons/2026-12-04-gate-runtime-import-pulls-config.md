---
symptom: "Variáveis de ambiente inválidas: { DATABASE_URL: [ 'Required' ] } / process.exit unexpectedly called with \"1\" in unit tests that never touch the database (gate.test.ts, whatsapp.test.ts, project-ai.test.ts…)"
tags: [tests, imports, config, gate]
evidence: fixed
card: TER-1231
agent: claude
date: 2026-12-04
---
## Cause

`chat/gate-runtime.ts` started importing `tabHasActiveRun` from `automation/follower.ts`. The follower's import chain
reaches the module that validates the environment when it loads (`config`). With that import, every test file that
imports the gate, even indirectly, ran the env check, and with no `DATABASE_URL` it called `process.exit(1)`.
Fifteen test files failed at collection, though nothing in them had changed.

## Fix

Keep `chat/gate-runtime.ts` free of `automation/*` imports. The caller (`mcp/route.ts`, which already imports the
follower through `mcp/tools.ts`) calls `tabHasActiveRun(ctx)` and passes the answer in:
`applyTabGate(ctx, tab, call, { automatic })`.

## How to check

`cd apps/server && npx vitest run src/chat/gate.test.ts src/control/whatsapp.test.ts` with no `DATABASE_URL` in the
environment: the files load and pass. If an import now drags the config in, they fail at collection with the env
message above.
