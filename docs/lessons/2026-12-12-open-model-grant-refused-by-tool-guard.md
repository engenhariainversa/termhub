---
symptom: "update_machine_agent answers \"Atualizar o agente reinicia o agente na máquina e precisa da confirmação da pessoa no chat. Nada foi alterado: proponha a chamada de novo.\" and no confirmation card ever appears"
tags: [gate, open-permissions, concierge, update_machine_agent, install_machine_hooks, set_machine_automation]
evidence: fixed
card: TER-1335
agent: claude
date: 2026-12-12
---
## Cause

Two layers disagreed about who decides. The open permissions model (TER-1164, `chat/open-permissions.ts`)
puts `update_machine_agent`, `install_machine_hooks` and `wake_machine` in the `machines` kind and
`set_machine_automation accept: true` in `automation`: with no block, the gate lets them run with no card
(`executeGranted`, a row born approved with `grant_id = open:<user>:<kind>`). But the tools themselves,
written before TER-1164, refused the concierge's token unless the person had clicked a card:
`if (ctx.token?.gated && !ctx.approval) throw CONFIRMATION_REQUIRED`. The gate deliberately passes
`approval` only for a clicked card (TER-851: it makes typed text the person's), so under the open model
the tool always refused. The row was marked `failed`, nothing was pending, and the model was told to
"propose the call again", which looped. `wake_machine` has no such guard, so it worked.

## Fix

The gate now passes a second argument to the tool run when it let the call through on a grant, a default
or the open model: `ctx.granted = { actionId, grantId }` (`execute` in `chat/gate-runtime.ts`, wired in
`mcp/route.ts`). The guards use `gateAllowed(ctx)` (`control/context.ts`): not the concierge's token, or a
clicked card, or the gate's own grant. `approval` keeps its meaning (only the person's click).

When adding a tool that must never run on the concierge's token behind the gate's back, check
`gateAllowed(ctx)`, never `ctx.approval` alone, unless the tool is core (`openKindOf` returns null) and no
grant can ever cover it.

## How to check

`npx vitest run src/chat/gate-runtime.open.test.ts -t TER-1335` in `apps/server`. In the chat with the open
model on, "atualize o agente da máquina X" runs; with a block "machines: perguntar" it raises a card, and
approving it runs the update.
