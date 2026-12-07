# Organizations (TER-1247) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give termhub organizations (members by domain, roles admin/approver/collaborator, org projects that accept tickets, AI accounts and integrations exclusive to the org) as a layer over the per-owner scope, without changing personal accounts.

**Architecture:** New tables `organizations` and `organization_members`; nullable `organization_id` on projects and integrations, `exclusive_organization_id` on AI accounts. Org routes are gated by membership (`orgs/scope.ts` + `orgCan`), not by the instance permission matrix; the owner scope (`auth/scope.ts`) is untouched. Exclusivity goes through the existing `usableIn` choke point, extended with the project's organization. Cross-project memory is held to the same organization group.

**Tech Stack:** Fastify + zod + Prisma (Postgres) on the server, vitest; React + i18next on the web.

**Spec:** `docs/superpowers/specs/2026-12-07-organizations-design.md`

## Global Constraints

- Everything behind the feature flag `organizations` (default false): routes use `requireFeature('organizations', repos)`, web uses `useFeatureFlag('organizations')`.
- Migrations additive and backward compatible with the previous release (nullable columns / defaults only).
- Routes never import Prisma; go through `apps/server/src/db/repositories`. Every input validated with zod.
- Never compare org roles by name in handlers: ask `orgCan(role, action)`.
- Instance-owned rows (projects, AI accounts, integrations) still load through `scoped(repos, request)`.
- UI copy in pt-BR through `t()`, en/es entries in the same PR, `npm run i18n:check -w @termhub/web` passes; server messages through `msg()` with en/es in `apps/server/src/i18n/locales/{en,es}/`.
- Commit messages in English, imperative. PRs carry "Impact on other users" and "CLIs covered".
- Verify with Docker `node:22` (typecheck server, build web and landing) before every push; DB tests against a throwaway `th-test-db` Postgres.

---

## PR 1 — Base: schema, repositories, org rules, routes

### Task 1: Schema and migration

**Files:**
- Modify: `apps/server/prisma/schema.prisma` (new enum + 2 models; fields on `Project`, `AiAccount`, `Integration`, `User` relations)
- Create: `apps/server/prisma/migrations/20261207120000_organizations/migration.sql`

**Produces:** tables `organizations(id, name, domains text[], created_by, created_at)`, `organization_members(organization_id, user_id, role, invited_by, created_at)` PK (organization_id, user_id), index on user_id; `projects.organization_id` (FK SetNull, index), `projects.support_enabled boolean default false`; `ai_accounts.exclusive_organization_id` (FK SetNull, index); `integrations.organization_id` (FK SetNull, index); role `ORG_MEMBER` (`id 'role_org_member'`, is_system true, is_admin false, no permissions).

- [ ] Add to schema.prisma exactly the models of the spec's "Data model" section, plus the relation fields:
  `Project.organizationId String? @map("organization_id")`, `Project.organization Organization? @relation(fields: [organizationId], references: [id], onDelete: SetNull)`, `Project.supportEnabled Boolean @default(false) @map("support_enabled")`, `@@index([organizationId])`; the same pattern for `AiAccount.exclusiveOrganizationId` (`exclusive_organization_id`) and `Integration.organizationId`.
- [ ] Write the migration SQL (CREATE TYPE "OrganizationRole", CREATE TABLE ×2, ALTER TABLE ×3 with FKs and indexes, then the role insert, idempotent like `20260921233000_chat_beta_role`):

```sql
INSERT INTO "roles" ("id", "name", "label", "description", "is_system", "is_admin", "created_at", "updated_at")
SELECT 'role_org_member', 'ORG_MEMBER', 'Membro de organização',
       'Quem entrou só por convite de uma organização: sem acesso ao app principal, só ao que a organização libera.',
       true, false, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "roles" WHERE "name" = 'ORG_MEMBER');
```

- [ ] Check the migration matches the schema: run `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url $SHADOW` in the th-test-db container; expected: empty diff.
- [ ] `npm run prisma:generate -w @termhub/server`, typecheck.
- [ ] Commit `Orgs: add organizations schema and ORG_MEMBER role`.

### Task 2: Feature flag and resource

**Files:** `apps/server/src/features/flags.ts`, `apps/server/src/i18n/locales/{en,es}/misc.json`, `apps/server/src/auth/permissions.ts`, `apps/web/src/lib/types.ts` (`FeatureFlagKey`), `packages/mobile-api` (`meResponse.features.organizations` default false).

- [ ] Flag `organizations` with `default: false`, `title: tk('Organizações')`, description `tk('Mostra Configurações → Organizações: criar uma organização, convidar membros (colaboradores só dos domínios dela) com papéis de admin, aprovador e colaborador, colocar projetos nela e deixar contas de IA e integrações exclusivas dos projetos dela. Desligado, as rotas não existem e nada muda.')`, `card: 'TER-1247'`; copy in `FEATURE_FLAG_COPY`; en/es translations.
- [ ] Resource `{ key: 'organizations', label: 'Organizações' }` in `RESOURCES` (with translation if the labels are translated where the other labels are).
- [ ] Run `features/flags.test.ts` and `auth/permissions.test.ts`: PASS.
- [ ] Commit `Orgs: add the organizations flag and resource`.

### Task 3: Org rules (pure)

**Files:** Create `apps/server/src/orgs/permissions.ts`, `apps/server/src/orgs/domains.ts` and their `.test.ts`.

**Produces:**
```ts
export const ORG_ROLES = ['admin', 'approver', 'collaborator'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
export type OrgAction = 'manage_members' | 'manage_projects' | 'manage_accounts' | 'manage_rules' | 'approve_tickets' | 'open_tickets';
export function orgCan(role: OrgRole, action: OrgAction): boolean;
// domains.ts
export function normalizeDomain(raw: string): string | null; // 'Acme.COM ' -> 'acme.com'; '@acme.com' -> 'acme.com'; 'not a domain' -> null
export function emailDomain(email: string): string;          // lowercase part after the last '@'
export function emailInDomains(email: string, domains: readonly string[]): boolean; // exact match, no subdomains
export function memberDomainOk(role: OrgRole, email: string, domains: readonly string[]): boolean; // only collaborators are checked
```

- [ ] Tests: admin can every action; approver only `approve_tickets` and `open_tickets`; collaborator only `open_tickets`. `normalizeDomain` trims, lowercases, strips a leading `@`, refuses spaces, refuses a value without a dot, refuses > 253 chars. `emailInDomains('a@sub.acme.com', ['acme.com'])` is false; `emailInDomains('A@ACME.com', ['acme.com'])` is true. `memberDomainOk('admin', 'x@gmail.com', ['acme.com'])` true; `memberDomainOk('collaborator', 'x@gmail.com', ['acme.com'])` false; collaborator with `[]` domains false.
- [ ] Implement (a `Record<OrgAction, readonly OrgRole[]>` map; hostname regex `^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`).
- [ ] Tests PASS; commit `Orgs: role capabilities and e-mail domain rules`.

### Task 4: Organizations repository

**Files:** Create `apps/server/src/db/repositories/organizations.ts`, `organizations.db.test.ts`; modify `index.ts` (register `organizations`), `types.ts` (`Project.organization_id`, `Project.support_enabled`, `AiAccount.exclusive_organization: {id,name}|null`, `Integration.organization_id`), `projects.ts`/`ai-accounts.ts`/`integrations.ts` mappers and includes.

**Produces:**
```ts
export interface Organization { id: string; name: string; domains: string[]; created_by: string | null; created_at: Date }
export interface Membership { organization: Organization; role: OrgRole }
export interface OrgMember { user_id: string; name: string; email: string; role: OrgRole; invited_by: string | null; created_at: Date; last_login_at: Date | null; invited_at: Date | null }
export type OrgRuleCode = 'ORG_LAST_ADMIN' | 'ORG_MEMBER_EXISTS' | 'ORG_HAS_PROJECTS' | 'NOT_FOUND' | 'PROJECT_IN_OTHER_ORG';
export class OrgRuleError extends Error { code: OrgRuleCode; localized: LocalizedText }  // same shape as ProjectGroupRuleError
class OrganizationsRepository {
  create(input: { name: string; domains: string[]; createdBy: string }): Promise<Organization>;   // creator becomes admin, one transaction
  findById(id: string): Promise<Organization | undefined>;
  update(id: string, patch: { name?: string; domains?: string[] }): Promise<Organization>;
  delete(id: string): Promise<void>;                          // ORG_HAS_PROJECTS when a project points to it
  listForUser(userId: string): Promise<Membership[]>;         // by org name
  membership(orgId: string, userId: string): Promise<OrgRole | null>;
  members(orgId: string): Promise<OrgMember[]>;
  addMember(orgId: string, userId: string, role: OrgRole, invitedBy: string): Promise<void>; // ORG_MEMBER_EXISTS
  setRole(orgId: string, userId: string, role: OrgRole): Promise<void>;     // locks org row; ORG_LAST_ADMIN when demoting the last admin
  removeMember(orgId: string, userId: string): Promise<void>;             // locks org row; ORG_LAST_ADMIN
  projects(orgId: string): Promise<Array<{ id: string; key: string; name: string; owner_id: string | null; support_enabled: boolean }>>;
  attachProject(orgId: string, projectId: string): Promise<void>;         // PROJECT_IN_OTHER_ORG when organization_id is another org
  detachProject(orgId: string, projectId: string): Promise<void>;         // organization_id = null, support_enabled = false; NOT_FOUND if not in org
  setSupport(orgId: string, projectId: string, enabled: boolean): Promise<void>; // NOT_FOUND if not in org
}
```
The org-row lock: `SELECT 1 FROM organizations WHERE id = $1 FOR UPDATE` inside `$transaction`, then count admins.

- [ ] DB tests (skipIf `TERMHUB_DB_TESTS !== '1'`, fixture users with `newId()` like `feature-flags.db.test.ts`): create makes the creator admin and `listForUser` returns it; adding twice → `ORG_MEMBER_EXISTS`; demoting/removing the only admin → `ORG_LAST_ADMIN`, with two admins it works; delete with a project → `ORG_HAS_PROJECTS`, after detach it deletes and memberships cascade; attach a project already in org B → `PROJECT_IN_OTHER_ORG`; detach clears `support_enabled`; deleting the org nulls `ai_accounts.exclusive_organization_id` and `integrations.organization_id`; a member of A gets `membership(B) === null`.
- [ ] Implement; run DB tests against th-test-db: PASS. Run the full server unit tests (mappers changed): PASS.
- [ ] Commit `Orgs: organizations repository`.

### Task 5: Org scope and invite helper

**Files:** Create `apps/server/src/orgs/scope.ts` (+ test); create `apps/server/src/auth/invite.ts` by extracting `runInvite` from `apps/server/src/routes/users.ts` (users routes keep calling it; their tests stay green).

**Produces:**
```ts
// orgs/scope.ts
export async function orgFor(repos: Repositories, user: User, orgId: string, action?: OrgAction): Promise<{ org: Organization; role: OrgRole }>;
// not a member -> notFound('Organização não encontrada'); member without `action` -> forbidden(msg('Sem permissão na organização'))
// auth/invite.ts
export async function runInvite(repos: Repositories, user: User, role: Role, invitedBy: string, log: FastifyBaseLogger, mail?: (accessAllowlisted: boolean) => Mail): Promise<InviteSideEffects>;
```
- [ ] Tests for `orgFor` with a fake repo: non-member 404, collaborator asking `manage_members` 403, admin passes. View-as is ignored (uses `request.user`, never `scope.ownerId`).
- [ ] Extract `runInvite` unchanged; `routes/users.test.ts` PASS.
- [ ] Commit `Orgs: membership scope; share the invite side effects`.

### Task 6: `/api/orgs` routes

**Files:** Create `apps/server/src/routes/orgs.ts`, `orgs.test.ts`; modify `apps/server/src/app.ts` (register under `/orgs` like `/account`, with `preHandler: requireFeature('organizations', repos)` on the plugin), email template `orgJoinedMail` in `apps/server/src/email/templates.ts` (+ en/es).

Routes and codes exactly as the spec's table. zod bodies:
```ts
const orgBody = z.object({ name: z.string().trim().min(1).max(80), domains: z.array(z.string().max(253)).max(20).default([]) });
const memberBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.enum(ORG_ROLES) });
const roleBody = z.object({ role: z.enum(ORG_ROLES) });
const projectBody = z.object({ project_id: z.string().min(1).max(64) });
const supportBody = z.object({ support_enabled: z.boolean() });
```
Domains go through `normalizeDomain`; an invalid one → 400 `ORG_DOMAIN_INVALID`. `POST /orgs` sets `config: { resource: 'organizations', action: 'create' }`; project attach/detach set `config: { resource: 'projects', action: 'update' }` and load the project with `scoped(repos, request).project(id)` and require `project.owner_id === request.user.id` (view-as never attaches someone else's project) — else 404. Adding a member: domain check via `memberDomainOk` → 400 `ORG_DOMAIN`; user lookup by e-mail; create with role `ORG_MEMBER` + `runInvite` when missing, else `orgJoinedMail`. Role change to collaborator re-checks the domain. `DELETE /orgs/:id/members/:userId` allowed for `manage_members` or `userId === request.user.id`. `OrgRuleError` maps: NOT_FOUND 404, the rest 409. Security trail: `organization.create|update|delete|member.add|member.role|member.remove|project.attach|project.detach` via the existing security events repo.

- [ ] Route tests (Fastify inject with fake repos, pattern of `project-groups.test.ts`): flag off → 404 everywhere; GET lists memberships; POST create without grant → 403, with grant → 201 and admin membership; collaborator outside the domains → 400 `ORG_DOMAIN`; admin with gmail → 201; existing user gets membership and their `role_id` untouched; new user created with `ORG_MEMBER` and `runInvite` called; non-member GET `/orgs/x/members` → 404; approver POST members → 403; member leaving themselves → 204; last admin leaving → 409; attach a project of another owner → 404; attach own project → 204; detach clears support; PATCH support of a project outside the org → 404.
- [ ] Implement; tests PASS.
- [ ] Commit `Orgs: /api/orgs routes for organizations, members and projects`.

### Task 7: `/auth/me` and mobile `/me`

**Files:** `apps/server/src/auth/routes.ts` (where `features` is built), `apps/server/src/routes/m-account.ts` or wherever `/api/m/v1/me` answers, `packages/mobile-api` contract (`organizations: z.array(...).default([])`), web `lib/types.ts` (`User.organizations?`).

- [ ] Test: with the flag off `organizations` is `[]`; on, it lists `{ id, name, role }`.
- [ ] Implement; tests PASS; commit `Orgs: memberships on /auth/me and the mobile /me`.

### Task 8: PR 1

- [ ] `docker run … node:22` typecheck server + build web + landing; full server tests; DB tests on th-test-db.
- [ ] Push branch `TER-1247-organizations`, open PR "Orgs: organizations, members by domain and roles (TER-1247, part 1)" with spec link, Impact on other users, CLIs covered (not agent-related in this PR: "no agent behavior changes"); merge on green CI.

## PR 2 — Exclusivity of AI accounts and integrations

### Task 9: `usableIn` with the project's organization

**Files:** `apps/server/src/ai/exclusive.ts` (+ test), every caller listed by `grep -rn "usableIn(" apps/server/src` (runs/routing, routes/m-chat, control/agents, control/account-swap, setup/project-ai, routes/chat, ai/project-accounts, control/project-ai, automation/placement, chat/host, chat/account-fallback).

**Produces:**
```ts
export type ProjectRef = { id: string; organization_id: string | null } | null;
export function usableIn(account: Pick<AiAccount, 'exclusive_project' | 'exclusive_organization'>, project: ProjectRef): boolean {
  if (account.exclusive_project) return account.exclusive_project.id === project?.id;
  if (account.exclusive_organization) return !!project && project.organization_id === account.exclusive_organization.id;
  return true;
}
export function exclusiveError(account): ControlError; // org variant: 'Conta exclusiva da organização {{org}}: "{{account}}" só roda em projetos dela'
```
`auditBlocked`/`guardAccount` take `ProjectRef` and record the event on the attempted project's org owner only when the exclusive owner is a project (org events have no project feed; log line carries `exclusiveOrganizationId`). Callers that only have a project id load the row they already fetch (no extra query where the project is in hand; where not, `repos.projects.findById`). `accountsOn(projectId, …)` becomes `accountsOn(project: ProjectRef & {id: string}, …)`.

- [ ] Tests: account exclusive to org A usable in project of A, not in project of B, not in a personal project, not in `null` (account-wide chat); project exclusivity unchanged; plain account anywhere. Update the existing caller tests' fixtures (`organization_id: null`).
- [ ] Implement; full server tests PASS; commit `Orgs: AI accounts exclusive to an organization`.

### Task 10: Setting org exclusivity (web route + MCP)

**Files:** `apps/server/src/control/account-exclusive.ts`, `apps/server/src/routes/ai-accounts.ts`, `apps/server/src/mcp/tools.ts` (`set_ai_account_exclusive` schema + description), tests.

- [ ] `setAccountExclusive(ctx, { account_id, project_id?: string|null, organization_id?: string|null, confirm? }, via)`: both non-null → 400; organization requires the flag on and `orgFor(…, 'manage_accounts')`; setting one clears the other; audit `account_exclusive_changed` with `from_organization_id/to_organization_id`. The `organization_id` is only accepted when the `organizations` flag is on for the person (else 404 like an unknown org).
- [ ] Tests: org admin sets it; collaborator of the org → 403; non-member → 404; MCP without confirm → CONFIRM_REQUIRED naming the org; setting a project clears the org.
- [ ] Commit `Orgs: make an AI account exclusive to an organization`.

### Task 11: Integrations of the organization

**Files:** Create `apps/server/src/orgs/integrations.ts` (`integrationUsableIn(integration, project: ProjectRef): boolean`, `assertIntegrationUsable(...)`); modify `routes/integrations.ts` (PATCH `organization_id`, needs `manage_accounts` and ownership), `routes/setup.ts` (save refuses another org's integration → 400 `INTEGRATION_EXCLUSIVE`), runtime readers `setup/tickets-sync.ts`, `repos/discovery.ts`, `automation/merge.ts`, `ci/sync.ts`, `control/tickets.ts`, `control/integrations.ts` (skip/throw when not usable, log ids only).

- [ ] Tests: integration of org A refused on save for a personal project and for a project of B; accepted for A; tickets sync of a personal project whose setup points to an org-A integration does nothing and logs; merge refuses with the same error.
- [ ] Commit `Orgs: integrations exclusive to an organization`.

### Task 12: PR 2 — verify, push, PR (CLIs covered: all four ✅), merge on green; update `docs/agent-cli-parity.md` (exclusivity row mentions organizations).

## PR 3 — Memory held to the organization group

### Task 13: `otherProjectsReach` by organization

**Files:** `apps/server/src/control/memory.ts`, `apps/server/src/db/repositories/projects.ts` (`listIdsForOwnerInOrg(ownerId, orgId: string | null): Promise<string[]>`), `memory-items.ts` (`otherProjects.projectIds: string[]` filter on notes/lessons), `chat-decisions.ts` (`nearestAny`/`textSearch` accept `projectIds` when reaching other projects), `chat/auto-answer.ts` (precedent search uses the same reach), tests.

- [ ] Tests (db + unit): a thin personal project does not get notes/decisions/lessons of an org project; a thin project of org A gets those of another A project, not of B, not personal; user-scoped notes recorded in an org-A project do not reach B or personal; notes/decisions without project still reach everywhere; the auto-answer precedent search follows the same line.
- [ ] Implement; tests PASS; commit `Memory: hold the cross-project reach to the organization`.

### Task 14: PR 3 — verify, push, PR, merge on green.

## PR 4 — Web

### Task 15: Settings → Organizações

**Files:** Create `apps/web/src/components/orgs/` (`OrganizationsSettings.tsx`, `OrgSelector.tsx`, `OrgMembers.tsx`, `OrgProjects.tsx`, `OrgGeneral.tsx`, tests), `apps/web/src/lib/api.ts` (org endpoints), `SettingsPage.tsx` (section `organizations` behind `useFeatureFlag('organizations')`), locales `apps/web/src/locales/{en,es}/orgs.json`, `GUARDED` in `apps/web/scripts/i18n-check.mjs`.

- [ ] Tests (Testing Library, mocked api): flag off → no section; selector lists memberships and remembers the chosen org (localStorage, try/catch); admin sees Membros/Projetos/Geral; approver/collaborator see only "Você é aprovador/colaborador desta organização" and Sair; add member shows the domain error; projects tab lists only my personal projects to attach; support switch calls PATCH.
- [ ] Implement with existing Settings components and styles; full width (no `max-w-*` on the page).
- [ ] Commit `Web: Settings → Organizações`.

### Task 16: Exclusivity selectors and grouped project list

**Files:** the AI accounts settings component (where `exclusive_project_id` is set today), the integrations settings component, the project list on home/sidebar.

- [ ] Exclusivity: "Nenhuma / Projeto / Organização" (organization only with the flag and only orgs where I am admin). Integrations get an "Organização" select the same way.
- [ ] Project list grouped (personal, then one group per org by name) only when the person has a membership; unchanged otherwise. Tests for both cases.
- [ ] i18n check, web tests PASS; commit `Web: organization exclusivity and grouped projects`.

### Task 17: PR 4 — verify, push, PR, merge on green; move TER-1247 to "Esperando validação" with the steps for Pedro.
