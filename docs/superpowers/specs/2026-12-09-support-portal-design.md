# Support portal: collaborators open tickets with attachments (TER-1248)

Status: part 2 of the epic TER-1234. Builds on the organizations of TER-1247
(`2026-12-07-organizations-design.md`) and the decisions in memory `note:1lbz8gkb6fie`. Ships dark behind the
`organizations` flag. TER-1249 (triage and pipeline) and TER-1250 (ticket dashboard and approval) are **not**
implemented here; this spec leaves the hooks they plug into.

## What the person sees

- `/portal/:orgId` in the web: the organization's own address. A person in several organizations picks one in a
  selector at the top; `/portal` alone opens the first membership.
- A form: title, description, project (only the organization's projects with "Recebe chamados" on), and any
  number of attachments (up to 10) of any kind: image, video, audio, PDF, Office, text, or any other file.
- Below it, **only the person's own tickets** in that organization, newest first, each with its status, project
  and card reference.
- A person whose only access is an organization (the instance role `ORG_MEMBER`, no grant in the main app) is
  taken from every main-app page to `/portal`: they see the portal and nothing else. Someone who also has the
  main app (an admin of the org, say) reaches the portal from Configurações → Organizações.

## Data model (additive)

```prisma
model SupportTicket {
  id             String   @id
  organizationId String   // Cascade: the org's history goes with the org
  projectId      String?  // SetNull: a deleted project leaves the ticket "Encerrado"
  taskId         String?  @unique // SetNull: the card it became; a deleted card closes the ticket
  createdBy      String?  // SetNull: the org keeps its tickets when the person deletes their account
  title          String
  description    String
  severity       String?  // TER-1249 writes it (baixa | média | crítica); null until triage exists
  createdAt, updatedAt
  @@index([organizationId, createdBy, createdAt])
}

model SupportAttachment {
  id, organizationId (Cascade), ticketId? (Cascade), uploadedBy? (SetNull),
  name, mime, kind, bytes, sha256, createdAt
}
```

Bytes live on the chat-files volume under `<CHAT_FILES_DIR>/.support/<organization_id>/<id>` (the dot keeps
the chat sweep, which reads `<dir>/<user_id>`, away from it), through the same `diskStore`. An upload is first
unbound (`ticket_id` null) and is bound when the ticket is sent; the hourly sweep (the chat one's code, with an
adapter keyed by organization) removes unbound rows older than 24 h and files with no row.

Kinds come from the chat's sniffer (`image`, `pdf`, `docx`, `xlsx`, `audio`, `video`, `text`, same limits); any
other file is accepted as `file` (`application/octet-stream`, up to 20 MB) — the portal is for "any file", and
a download is always `attachment` with `nosniff` and a sandbox CSP, so nothing in it runs. Per organization the
attachments may hold up to `SUPPORT_FILES_QUOTA_BYTES` (default 5 GB).

## Server (`/api/support`, behind `requireFeature('organizations')`)

Registered like `/orgs`: the gate is the membership (`orgFor(…, 'open_tickets')`), not the instance matrix, so a
collaborator with `ORG_MEMBER` reaches it. Every route takes the organization from the path and answers 404 for
an organization the person is not a member of.

| Route | What |
| --- | --- |
| `GET /orgs/:orgId/projects` | the org's projects that accept tickets: `{ id, name }` only |
| `POST /orgs/:orgId/attachments?name=` | raw upload, unbound, by the person |
| `DELETE /orgs/:orgId/attachments/:id` | an unbound upload of the person |
| `POST /orgs/:orgId/tickets` | `{ project_id, title, description, attachment_ids }` → ticket + card |
| `GET /orgs/:orgId/tickets` | the person's own tickets in that org, with status |
| `GET /attachments/:id` | download: the uploader, a member with `approve_tickets` in its org, or the owner of the ticket's project |

Creating a ticket:
1. the project must have `organization_id = orgId`, `support_enabled` and not be archived (else 400
   `SUPPORT_PROJECT`); each attachment id must be the person's, of this org and unbound (else 400
   `SUPPORT_ATTACHMENT`); at most 20 tickets per person per hour (429 `SUPPORT_RATE`);
2. a **bug** card is created in that project (`tasks.create`, top of its first to-do column, the board updates
   live): the title is the ticket's, the description is the ticket's followed by who opened it, from which
   organization, and the attachment list with download links;
3. the ticket row is written with `task_id` and the attachments are bound, in one transaction; if that fails the
   card is removed;
4. `organization.ticket_create` goes to the security trail, then the hooks run (below).

Status, derived from the card, never stored (`support/status.ts`): `open` (backlog or a to-do column),
`in_progress` (any doing column, waiting ones included), `resolved` (done), `closed` (card or project gone).

## Hooks for the next cards

- `support/hooks.ts` — `SupportHooks.onTicketCreated(ticket, card)`, called after the commit, failures only
  logged. Empty today; **TER-1249** plugs the triage there (write `severity`, tag the card for automatic work or
  hold it at the PR).
- `support_tickets.severity` — nullable, already returned by the API; TER-1249 fills it.
- `support/status.ts` `ticketStatus(card)` — the one place the portal's status is computed; **TER-1250** adds
  `awaiting_approval` / `refused` there (and the refusal reason column) without touching the portal.
- `repos.supportTickets.findByTask(taskId)` — from a card back to its ticket, for the pipeline and the dashboard.
- The `approve_tickets` org action (TER-1247) already lets admins and approvers download attachments; the
  dashboard's list route (TER-1250) goes in the same plugin.

## Isolation

Every query is by organization id, never by role name: the project, the attachments and the ticket list are all
filtered by the organization in the path, and the person must be its member. A member of A gets 404 for B, cannot
send a ticket to a project of B through A, cannot bind an upload made in B, and never sees another person's
tickets. Tests cover each line.

## Out of scope

Mobile (the app has no portal yet: card opened); triage, severity and automatic work (TER-1249); the dashboard,
approval and notifying the collaborator of changes (TER-1250); text extraction of attachments for agents
(TER-1249 decides how the agent reads them).

**CLIs covered:** not applicable — the portal creates cards; no agent is started or read here (TER-1249 does that).

## Impact on other users

None while `organizations` is off (the default): no route answers, the portal route redirects home, nothing on
disk. With the flag on, only members of an organization see the portal; a project only receives tickets when its
org admin turned "Recebe chamados" on, and then gets bug cards at the top of its first to-do column. Opt-in per
instance or per person (flag override), and per project.
