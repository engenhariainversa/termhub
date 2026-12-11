# Support tickets: approvers' dashboard and approval (TER-1250)

Status: part 4, the last, of the epic TER-1234. Builds on the organizations (TER-1247,
`2026-12-07-organizations-design.md`), the portal (TER-1248, `2026-12-09-support-portal-design.md`) and the triage
pipeline (TER-1249, `2026-12-09-support-ticket-pipeline-design.md`), through the hooks they left. Decisions: memory
`note:1lbz8gkb6fie` ("aprovar o chamado mescla o PR e daí vale o nível de autonomia do projeto"). Ships dark behind
the `organizations` flag.

## What the approver sees

`/support/:orgId` in the web (`/support` alone opens the first organization where the person approves), outside the
app's shell like the portal: an approver may be an `ORG_MEMBER` with no grant in the main app, so `portalAllows`
lets `/support` through. Only organizations where the person is admin or approver are offered; anyone else is sent
to `/portal`. Entry points: Configurações → Organizações → "Abrir painel de chamados", and a "Painel de chamados"
link in the portal's header for admins and approvers.

Every ticket of the organization, newest first with the ones awaiting approval on top, each with:
severity (and the triage's justification and source, folded), project, card reference, status, who opened it
(name and e-mail), the card's PR (an open one first, else the newest; never a PR that only cites the card) with
its state and CI (green/red/running/none, passed/total), attachments and the decision (who, when, the refusal
reason). Filters by status, severity and project; the list reloads every 30 s while visible.

## Decisions

| | Approve | Refuse |
| --- | --- | --- |
| Who | org `approve_tickets` (admin, approver) | same |
| When | `triage_action = pr`, no decision yet, ticket not resolved/closed (the PR may not exist yet: approving early lets it merge as soon as it is ready) | not refused yet (an approved one too), not resolved/closed, PR not merged |
| Effect | `support/hold.ts` lifts the hold; the merge pass runs at once for the project (`automation.merge`). The merge then follows the project's autonomy level, as for any automatic card: within the level termhub merges (and deploys/releases if the level allows), above it the owner's usual merge card in the chat | the card's open PRs are closed on GitHub (the project's integration, through `githubAccess`); the card is untagged (ending its automatic run), gets a "Chamado recusado por X. Motivo: …" block and moves to done. A refused ticket stays held for good, so a PR reopened by hand is never termhub's to merge |
| Audit | `organization.ticket_approve` | `organization.ticket_refuse` (ids and severity, not the reason) |

Both write once (`updateMany` on the expected state): two approvers clicking together get one decision and a 409
`SUPPORT_DECIDED` for the other. Other answers: 409 `SUPPORT_NOT_HELD` (approving a ticket that does not wait),
409 `SUPPORT_CLOSED` (already resolved/closed or PR merged), 404 for another organization's ticket, 403 for a
collaborator. A PR termhub could not close (no integration, read-only token, GitHub down) is returned in
`pulls_not_closed` and the dashboard asks the approver to close it on GitHub; the ticket is refused anyway.

## Data (additive migration)

`support_tickets`: `decision` (`approved` | `refused`), `decided_by` (FK users, SetNull), `decided_at`,
`refusal_reason` (≤ 2000 characters, written by the approver).

## Status (`support/status.ts`)

`ticketStatus` now reads the card, the triage action, the decision and whether the card has an open PR of its own:
`closed` (card or project gone) › `refused` › `resolved` (card done) › `awaiting_approval` (`pr`, not approved,
PR open) › `in_progress` (doing column or an open PR) › `open`. The portal and the dashboard both call it.

## What the collaborator sees

The portal shows the new statuses ("Aguardando aprovação", "Recusado") and, on a refused ticket, the approver's
reason. Never the triage's justification (`severity_reason`): the classifier reads the project folder and the
ticket's text may steer it, so it is for approvers and the board only. The portal's API still returns `severity`
and nothing else of the triage. No push or e-mail to the collaborator in this card: they follow the status in the
portal.

## Push to approvers (TER-1306)

When a ticket enters "Aguardando aprovação" (the status above: `pr`, no decision, the card not done and with an open
PR of its own), the organization's admins and approvers with a paired phone get a push (decision 2026-12-11:
collaborators do not). The status is derived, so `support/approval-push.ts` sweeps every minute for tickets that
entered it and claims each once (`support_tickets.approval_notified_at`, written by an `updateMany` on null; the
migration fills it for the tickets already held when it ships, so nobody gets a burst of old ones). Each recipient
gets a row in `support_approval_pushes`, which leaves by the person's notification rules, the concierge's
(`chat/notices/rules.ts`, level `needs_you`): dropped when that level is off, held through quiet hours and past six
pushes an hour, then sent grouped ("N chamados aguardando aprovação"). A row whose ticket was decided meanwhile, or
whose recipient no longer approves in the organization or has `organizations` off, is dropped. Both colours sweep;
the claims pick one, and a draining colour sends nothing.

The push is a `confirmation` row of the person's notifications, `data: { kind: 'support_approval',
organization_id, ticket_id, count }`, one per organization in the notification center. The tap (and the row in
Notificações) opens `/support-dashboard?org=…&ticket=…`: that organization, with the ticket first and outlined. An
older app opens without routing.

## Server (`/api/support`, behind `requireFeature('organizations')`)

| Route | What |
| --- | --- |
| `GET /orgs/:orgId/dashboard` | the organization's tickets as above (`approve_tickets`) |
| `POST /orgs/:orgId/tickets/:id/approve` | approve |
| `POST /orgs/:orgId/tickets/:id/refuse` | `{ reason }` (3–2000 characters) → refuse; answers `{ ticket, pulls_not_closed }` |

`GithubWriteClient.closePull` (PATCH `state: closed`) is new and optional, like `mergeRules`.

## Out of scope

Mobile (the app has no portal nor dashboard yet: TER-1281 for the portal, a follow-up card for the dashboard);
"classify again"; notifying the collaborator by push or e-mail; the onboarding checklist's "Em breve" items.

**CLIs covered:** not applicable — the dashboard starts and reads no agent. Approving only lifts the merge hold of
the existing automatic work, whose coverage is in `docs/agent-cli-parity.md`; refusing untags the card, which ends
the automatic run the same way for every CLI.

## Impact on other users

None while `organizations` is off (the default): no push is sent (checked per recipient), no route answers and `/support` redirects home. With it on, only
admins and approvers of an organization see the dashboard, and only tickets of their organization. Projects and
cards that did not come from a ticket are untouched; a ticket's PR is merged only after an approval and then within
the project's own autonomy level, never above it.
