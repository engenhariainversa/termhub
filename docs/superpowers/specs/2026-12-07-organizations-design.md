# Organizations: corporate account, members by domain and roles (TER-1247)

Status: part 1 of the epic TER-1234 (corporate environment + support portal with automatic fixes).
Decisions by Pedro on 2026-12-07 (memory `note:1lbz8gkb6fie`, and the questions answered in the tab
that wrote this spec). Ships dark behind the `organizations` flag. The cards that build on it —
TER-1248 (support portal), TER-1249 (ticket pipeline), TER-1250 (ticket dashboard) — are **not**
implemented here; this spec only lays the base they need.

## Why

A company wants its people to open support tickets for its apps, and those tickets to be fixed by
agents running on the company's own AI accounts and GitHub, under the company's rules. That needs a
place for the company in termhub: an organization with members, roles and its own projects and
accounts, next to (never instead of) the personal workspace every user has today.

## Decisions

| Question | Decision |
| --- | --- |
| Roles | `admin` (members, projects, accounts, rules), `approver` (approves tickets, TER-1250), `collaborator` (only the portal and their own tickets, TER-1248). |
| Who works in the org's projects (board, terminals, machines) | **One owner, the org as a layer.** A project, machine, AI account or integration keeps its single `owner_id`. The organization adds membership, roles, which projects belong to it and accept tickets, and the exclusivity of accounts. Other admins manage members and rules on the org's screens but do not see the owner's terminals. The `owner_id` scope (`auth/scope.ts`) does not change. |
| E-mail domain | Only **collaborators** must have an address in one of the org's domains. Admins and approvers may use any address (a consultant, a supplier). |
| Moving a project between organizations | Out for now. Only personal ↔ org, by the project's owner, who must be an admin of that org. |
| Billing | Later. |

## A person with a personal account and several organizations

This is the normal case, not an edge: Pedro keeps his personal projects and administers one or more
client organizations at the same time.

- A user has **one** personal workspace (rows they own with `organization_id` null, exactly as today)
  and **any number of memberships**, each with its own role. Being admin of A and collaborator of B
  is fine; the role is per organization.
- Instance roles (`roles`, the permission matrix) and organization roles are independent. Joining an
  org never changes a person's instance role, and an instance admin is not an admin of every org.
- **Isolation between organizations** (every check below is by organization id, never by role name):
  - a member of A never sees anything of B: org routes answer 404 for an org the person is not a
    member of, like a row that does not exist;
  - a ticket (TER-1248) can only target a project of its own organization that accepts tickets;
  - an AI account or integration exclusive to org A never runs in a project of org B, nor in a
    personal project (§Exclusivity);
  - the chat memory never carries a decision or note across that line (§Memory).
- **Screens:** the org's screens (members, domains, projects, and later rules and the ticket
  dashboard) carry an **organization selector** listing the person's memberships. The personal
  workspace (home, project list) keeps showing everything the person owns, grouped: personal projects
  first, then one group per organization.

## Data model

All additive; every new column is nullable or has a default, so the previous release keeps working
during the blue/green window.

```prisma
enum OrganizationRole { admin approver collaborator }

model Organization {
  id        String   @id
  name      String
  /// Lowercase e-mail domains collaborators must belong to (exact match on the part after "@").
  domains   String[] @default([])
  createdBy String?  @map("created_by")   // user, SetNull
  createdAt DateTime @default(now()) @map("created_at")
  members   OrganizationMember[]
  projects  Project[]
  aiAccounts AiAccount[]
  integrations Integration[]
  @@map("organizations")
}

model OrganizationMember {
  organizationId String           @map("organization_id")   // Cascade
  userId         String           @map("user_id")           // Cascade
  role           OrganizationRole
  invitedBy      String?          @map("invited_by")        // SetNull
  createdAt      DateTime         @default(now()) @map("created_at")
  @@id([organizationId, userId])
  @@index([userId])
  @@map("organization_members")
}
```

- `projects.organization_id` (nullable, FK SetNull) — null = personal. `projects.support_enabled`
  (boolean, default false) — the project accepts tickets from the org's portal; only meaningful while
  `organization_id` is set, and cleared when the project leaves the org.
- `ai_accounts.exclusive_organization_id` (nullable, FK SetNull).
- `integrations.organization_id` (nullable, FK SetNull) — the integration may only serve the org's
  projects.
- A system role `ORG_MEMBER` (`is_system`, not admin, **no grants**), seeded by the migration: the
  instance role of a person who exists only because an organization invited them. With no grants they
  see nothing of the main app; the portal and the dashboard are reached through org membership
  (TER-1248/1250).

Deleting an organization is allowed only when it has no projects (the admin moves them back to
personal first); memberships cascade, exclusive accounts and integrations go back to "any project of
the owner" (SetNull), and the change is written to the security trail.

## Organization rules (server)

New module `apps/server/src/orgs/`:

- `permissions.ts`: `orgCan(role, action)` over a fixed map — `manage_members`, `manage_projects`,
  `manage_accounts`, `manage_rules` (admin); `approve_tickets` (admin, approver); `open_tickets`
  (every role). Handlers ask `orgCan`, never compare role names.
- `scope.ts`: `orgScoped(repos, user).org(id, action?)` loads the org and the person's membership;
  not a member (or no `action` grant) → 404 / 403 the same way `scoped()` does for rows. Instance
  admins in "view as" do **not** get org access by it; support goes through "view as" the member.
- `domains.ts`: normalise (`lowercase`, trim, no `@`, valid hostname), and `emailInDomains(email, org)`.

Repositories (`db/repositories/organizations.ts`): create, rename, set domains, delete, list for a
user (with role), members (list, add, set role, remove), and the project/account/integration links.
Every structural change (members, roles) runs in one transaction that locks the org row, so two
admins cannot remove each other and leave it without one.

### Routes (`/api/orgs`, behind `requireFeature('organizations')`)

The gate of these routes is the membership, not the instance matrix: a collaborator invited with
`ORG_MEMBER` has no grants and must still reach their organization. So the plugin is registered like
`/account` and `/legal` (any signed-in person), and the two routes that act on instance-owned things
declare their resource explicitly in `config`: `POST /orgs` → `organizations:create`, attaching or
detaching a project → `projects:update` (on top of `scoped().project`, the owner check).

| Route | Who | What |
| --- | --- | --- |
| `GET /orgs` | anyone signed in | the person's memberships `[{ id, name, role, domains }]` |
| `POST /orgs` | instance grant `organizations:create` (admins bypass) | create; the creator becomes `admin` |
| `PATCH /orgs/:id` | `manage_rules` | name, domains |
| `DELETE /orgs/:id` | `manage_rules` | only without projects (409 `ORG_HAS_PROJECTS`) |
| `GET /orgs/:id/members` | `manage_members` | members with name, e-mail, role, invited/last login |
| `POST /orgs/:id/members` | `manage_members` | `{ email, role }`; see below |
| `PATCH /orgs/:id/members/:userId` | `manage_members` | change role |
| `DELETE /orgs/:id/members/:userId` | `manage_members`, or the member leaving | remove |
| `GET /orgs/:id/projects` | `manage_projects` | the org's projects (name, key, owner, `support_enabled`) |
| `POST /orgs/:id/projects` | `manage_projects` **and** owner of the project | attach a personal project (`scoped().project`); a project already in another org → 409 `PROJECT_IN_OTHER_ORG` |
| `PATCH /orgs/:id/projects/:projectId` | `manage_projects` | `support_enabled` |
| `DELETE /orgs/:id/projects/:projectId` | `manage_projects` **and** owner | back to personal; clears `support_enabled` |

Adding a member by e-mail:
- `collaborator` whose domain is not one of the org's → 400 `ORG_DOMAIN` ("Só e-mails de
  {{domains}} podem entrar como colaborador"). Changing a member's role to `collaborator` applies the
  same check. An org without domains cannot have collaborators yet.
- The e-mail has an account → membership only (their instance role is untouched) + a notification
  e-mail "Você entrou na organização X".
- No account → the user is created with `ORG_MEMBER`, then the existing invite side effects run
  (Cloudflare Access allowlist + invite e-mail), extracted from `routes/users.ts` into a shared helper.
- Already a member → 409 `ORG_MEMBER_EXISTS`.

Last admin: removing, demoting or the leave of the only admin → 409 `ORG_LAST_ADMIN`.
Deleting one's own account (TER-720) is never blocked by this: the membership cascades with the account,
and the organization may be left without an admin. Its projects were the owner's and go with the
account as before; what is left (an empty organization or one whose projects belong to other members)
is handled by a follow-up card (instance admin can name a new admin), not by refusing the deletion.

As built in TER-1265:
- `GET /account/deletion` answers `sole_admin_orgs` (the organizations only this person administers, and who
  would take over); the web deletion dialog lists them and suggests promoting someone first. It never blocks.
- In the purge's transaction, after the account's projects are gone and before the memberships cascade, each
  organization the person belonged to is locked (id order) and: deleted when no member and no project is left;
  handed to the **oldest approver** when the person was its last admin; otherwise left without an admin (a
  collaborator never becomes admin on its own). Promotions are audited as `organization.member_role` with
  `via: account_deletion`, a deleted organization as `organization.delete`, and the promoted person gets an e-mail.
- The instance admin, with the grant `organizations:update`, sees the organizations without an admin in
  Configurações → Organizações: `GET /orgs/without-admin`, `POST /orgs/without-admin/:id/admin` (names a member;
  409 `ORG_HAS_ADMIN` once it has one) and `DELETE /orgs/without-admin/:id` (only without projects). Audited with
  `via: instance_admin`.
- An integration exclusive to an organization with no admin can be freed by its owner alone (an AI account
  never needed the organization's grant to be freed).

`/auth/me` gains `organizations: [{ id, name, role }]` (empty while the flag is off) so the next cards
can route a collaborator to the portal. The mobile contract (`meResponse`) gets the same field,
defaulted to `[]`.

The instance resource catalog gets `organizations` ("Organizações"); no role is granted it by the
migration, so only instance admins can create organizations until an admin grants `create` to a role.

## Exclusivity (AI accounts and integrations)

`usableIn(account, project)` (`ai/exclusive.ts`) becomes `usableIn(account, project: { id,
organization_id } | null)`:

- `exclusive_project` set → only that project (unchanged);
- else `exclusive_organization` set → only a project whose `organization_id` is that org (never a
  personal project, never `null`, i.e. never the account-wide chat);
- else → anywhere, as today.

An account is exclusive to a project **or** to an organization, never both: setting one clears the
other. Making an account org-exclusive requires being its owner and `manage_accounts` in that org.
Every caller of `usableIn` (start_agent, account swap, automation placement, chat host, project setup,
runs routing, chat fallbacks) passes the project row it already has; the audit event
(`account_exclusive_blocked` / `_changed`) gains `organization_id`. The MCP tool
`set_ai_account_exclusive` gains `organization_id` (exactly one of the two, or both null to clear).

Integrations: `integrationUsableIn(integration, project)` with the same rule. Saving a project's setup
refuses an integration of another org (400, same message family). The runtime readers that load an
integration by id from a setup (`setup/tickets-sync.ts`, `repos/discovery.ts`, `automation/merge.ts`,
`ci/sync.ts`, `control/tickets.ts`, `control/integrations.ts`) check it too, so an integration made
org-exclusive after the setup was saved stops being used instead of leaking.

**CLIs covered:** Claude Code ✅ · Codex ✅ · Cursor — (no account type, TER-1125) · Gemini ⚠️ (the rule
holds on its account row, but a Gemini account never starts an agent, TER-1124). The rule is on the account
row, whatever its provider, and every path that picks an account goes through `usableIn`.

## Memory

`search_memory` and the concierge's automatic answers read other projects of the person when a project
has little history (TER-1169, `otherProjectsReach`). That reach is held to the **same organization
group**: a personal project reads only the person's other personal projects; a project of org A reads
only the person's other projects of org A. Concretely, `otherProjectsReach` returns the allowed project
ids (`projects.listIdsForOwnerInOrg(ownerId, organization_id | null)`) and the decision and note
queries filter by them. User-scoped notes recorded in a project follow the same line; notes and
decisions with no project stay global, as today. Lessons (verified or not) follow it too.

As built (PR 3), the line is drawn in SQL against the anchoring project, not with an id list, so it holds
on every read anchored in a project and not only when the reach is on: `search_memory` (items and
decisions, the thin reach through `group`), a project's rules (`currentNotes`), the precedents a card is
suggested from (`nearest`), and the calibration replay. The concierge's `answer_tab_question` and the
automatic answer re-check the cited precedents in JS (`orgs/memory.ts` `sameOrgGroup`): one from another
group only ever backs a suggestion (`other_project`), never `auto`. The account-wide chat, with no
project, still reads everything of the person.

## Web

- Configurações → **Organizações** (behind the flag): the organization selector, then tabs Geral
  (name, domains, delete), Membros (add by e-mail + role, change role, remove, leave), Projetos (attach
  one of my projects, `support_enabled` switch, detach). "Criar organização" for those with the grant.
- AI accounts and integrations: the exclusivity control becomes "Nenhuma / Projeto / Organização".
- Project list on the home page: grouped — personal, then one group per organization — only while
  the person has at least one membership (and the flag); otherwise unchanged. As built (PR 4), the
  sidebar is left as it is: it already holds the person's own groups with drag and drop, and a second
  grouping on top of them would fight those; a follow-up can add an organization filter there.
- As built, the exclusivity control stays one select: "Não", then "Organização: X" for the organizations
  the person admins, then the projects. Integrations get an "Organização" select.
- All copy through `t()` with pt-BR keys and en/es entries (`src/locales/{en,es}/orgs.json`); the new
  folder `components/orgs/` is already under the guarded `components/`.

Mobile: no organization management in the app in this card. `/me` carries the memberships so TER-1248
can decide what the app shows to a collaborator.

## Guided onboarding (TER-1269)

A walkthrough so a company starts without help: `/organizations/start` creates the organization (name, domains,
what each role does) and `/organizations/:id/start?step=…` resumes it. Steps: organization → first project (create
one through the usual project form and move it in, or bring a personal one; its GitHub repository from the setup;
"Recebe chamados") → accounts (mark one's own AI accounts and GitHub integrations as exclusive to the
organization) → people (several e-mails at once, a role each; resend a pending invite, filter pending invites) →
governance (domains, who approves, each project's autonomy, what a collaborator sees) → a "ready" checklist, also
shown on the organization's panel in Configurações → Organizações.

- What is done is always computed from what exists (`orgs/onboarding.ts`); the only state kept is
  `organizations.onboarding` (JSON, nullable): the skipped steps and when governance was reviewed.
- Routes in their own plugin under `/orgs`, same flag and membership gate: `GET|PUT /orgs/:id/onboarding`
  (`manage_rules`), `POST /orgs/:id/members/:userId/invite` (`manage_members`; 409 `ORG_INVITE_ACCEPTED` once the
  person has signed in; audited as `organization.member_reinvite`).
- The support portal (TER-1248), the triage (TER-1249) and the dashboard (TER-1250) show as "Em breve" and never
  block "ready". The autonomy level is shown, and changed only by the project's owner in its Setup.
- Entry points: "Criar com o passo a passo" in Configurações → Organizações, the checklist there, and a link on the
  landing's /enterprise page. A signed-out visit to an onboarding path returns there after the login (only those
  paths; every other deep link is unchanged).

## Delivery

Stacked PRs, each green on its own:

1. Spec, plan, schema + migration, repositories, `orgs/` rules, `/api/orgs` routes, `/auth/me` field, flag.
2. Exclusivity of AI accounts and integrations (server + MCP).
3. Memory held to the organization group.
4. Web: Organizações screens, exclusivity selectors, grouped project list, i18n.

## Impact on other users

None while `organizations` is off (the default): no route answers, no screen shows, the new columns are
null and every existing project, account and integration behaves exactly as today. With the flag on, a
person with no membership sees only the "Organizações" entry (if granted `create`); the memory change
only narrows the cross-project reach for projects that belong to an organization, and personal
projects keep reading each other. Opt-in at the instance (or per person, through the flag override).

## Out of scope

Billing; DNS verification of domains (a domain never grants membership by itself, an admin always adds
the person); several people operating the org's terminals (the "admins share the workspace" option);
moving a project between organizations; the portal, the pipeline and the dashboard (TER-1248/1249/1250).
