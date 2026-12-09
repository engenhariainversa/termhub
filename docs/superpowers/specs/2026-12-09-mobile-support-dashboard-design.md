# Ticket dashboard in the mobile app (TER-1294)

Status: follow-up of TER-1250 (`2026-12-09-support-dashboard-design.md`, the web dashboard) and TER-1281 (the
portal in the app, `2026-12-09-mobile-support-portal-design.md`). Epic TER-1234. Ships dark behind the
`organizations` flag.

## What the person sees

- **Who**: admins and approvers of an organization (`approve_tickets`). A collaborator never sees it; the
  server answers 403 anyway.
- **A portal-only admin or approver** (no main-app grant): a **Chamados** tab next to Suporte and Ajustes.
- **Anyone else who approves somewhere**: Ajustes → Suporte → "Painel de chamados" (`/support-dashboard`).
- The screen mirrors the web: organization chips (only the ones the person approves in; the last one is kept on
  the phone), filters by status, severity and project (project only with two or more), and every ticket with
  severity, status, card, project, date, who opened it, the PR with its state and CI (`CI verde 3/3`),
  attachment count, the triage's justification folded under "Justificativa da triagem (IA | regras fixas)" and
  the decision once taken. Tickets awaiting approval come first. The list is read again every 30 s while the
  screen is open and the app in front, and on pull to refresh.
- **Aprovar** (a ticket held at the PR, undecided, not over) asks for the PIN: approving merges the PR within the
  project's autonomy level, an irreversible approval like every other one the app re-asks the PIN for.
- **Recusar** (anything not refused nor over, PR not merged) opens a sheet for the reason (3 to 2000 characters,
  the collaborator reads it in the portal). No PIN: refusing undoes nothing on GitHub that cannot be redone. A PR
  termhub could not close is said in a notice ("feche por lá").

JS only, ships by OTA, no `expo.version` bump.

## Server

- The mobile app already mounts the support routes (TER-1281), so `GET /dashboard`, `POST .../approve` and
  `POST .../refuse` are reachable at `/api/m/v1/support/orgs/:orgId/...` with the same membership and
  `approve_tickets` checks as the web.
- New: `SupportRouteDeps.confirmApproval`, called on approve after the ticket is known to be approvable and before
  the approval is written. The mobile mount passes `supportApprovalPin(session)`: a decision challenge for
  `supportApproveActionId(ticketId)` (`support-approve:<id>`) signed `support_approve` (`proofOk`, as the chat's
  approvals); without one, 401 `PIN_REQUIRED`; a wrong PIN counts towards the device lock. The web passes none:
  its session is the browser's.
- Contract (`@termhub/mobile-api`): `supportDashboardTicket` (tolerant enums), `supportApproveBody`,
  `supportRefuseBody`, `supportRefuseResponse`, `supportApproveActionId`, and `support_approve` in `PinDecision`.

## Not in this card

A push to approvers when a ticket waits for them (needs the triage pipeline to notify; separate card).

## Impact on other users

None while `organizations` is off (the default). With it on, only admins and approvers of an organization get the
dashboard; collaborators and people in no organization see nothing new. Approving from the phone needs the PIN,
the web is unchanged.

CLIs covered: not applicable (no agent involved; the merge after approval follows the existing automation).
