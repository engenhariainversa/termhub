import { tk } from '../i18n';

export type MachineType = 'local' | 'ssh' | 'agent';
export type ProjectStatus = 'active' | 'paused' | 'archived';

export interface RoleInfo {
  id: string;
  name: string;
  label: string;
  is_admin: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  /** legacy flag; use role_info */
  role: 'owner' | 'member';
  role_info: RoleInfo | null;
  /** "resource:action" grants (admins get the whole catalog) */
  permissions: string[];
  has_password: boolean;
  has_google: boolean;
  /** set when the user was created by an invite */
  invited_at: string | null;
  /** last successful sign-in; null = never (invite pending) */
  last_login_at: string | null;
  /** the address of this user's public city (`/city/@<nickname>`); null until claimed */
  nickname: string | null;
  /** the language the person picked ('pt-BR' | 'en' | 'es'); null = automatic; absent on servers older than the i18n release */
  locale?: 'pt-BR' | 'en' | 'es' | null;
  /** store-review mode: while in the future, this account's mobile device requests auto-approve */
  review_enabled_until: string | null;
  /** the admin who last set review_enabled_until; only the user-admin routes (/api/users) send it */
  review_enabled_by?: string | null;
  /** when the person asked to delete their own account (TER-720); null = no request */
  deletion_requested_at: string | null;
  /** when the account is deleted for good; non-null = deletion pending, the account is deactivated */
  deletion_scheduled_at: string | null;
  /** feature flags resolved for this person (TER-1040); absent on older servers = everything off */
  features?: Partial<Record<FeatureFlagKey, boolean>>;
  /** TER-1247: the person's organizations and role in each (empty while `organizations` is off). */
  organizations?: OrgMembership[];
}

/** TER-1247: a role inside an organization (apps/server/src/orgs/permissions.ts). */
export type OrgRole = 'admin' | 'approver' | 'collaborator';
export interface OrgMembership {
  id: string;
  name: string;
  role: OrgRole;
}

/** TER-1248: a file uploaded to a support portal (apps/server/src/db/repositories/support-tickets.ts). */
export interface SupportAttachment {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | 'docx' | 'xlsx' | 'audio' | 'video' | 'text' | 'file';
  mime: string;
  bytes: number;
}

/** TER-1249: a ticket's severity and what the organization's rules do with each one (apps/server/src/support/rules.ts). */
export type TicketSeverity = 'low' | 'medium' | 'critical';
export type TicketTriageAction = 'auto' | 'pr' | 'manual';
export interface SupportRules {
  actions: Record<TicketSeverity, TicketTriageAction>;
  /** The admins' own criteria, added to the classifier's prompt. */
  guidance: string;
}

/** TER-1248: a ticket's status, read off its card, its PR and the approver's decision (apps/server/src/support/status.ts). */
export type SupportTicketStatus = 'open' | 'in_progress' | 'awaiting_approval' | 'refused' | 'resolved' | 'closed';

/** TER-1248: one of the person's own tickets, as the portal lists it. */
export interface SupportTicket {
  id: string;
  organization_id: string;
  project: { id: string; name: string } | null;
  title: string;
  description: string;
  /** TER-1249 fills it; null until then. */
  severity: string | null;
  status: SupportTicketStatus;
  card_ref: string | null;
  /** TER-1250: the approver's reason, once refused. */
  refusal_reason: string | null;
  created_at: string;
  attachments: SupportAttachment[];
}

/** TER-1250: a ticket as the organization's approvers see it on the dashboard (repositories/support-tickets.ts). */
export interface SupportDashboardTicket extends Omit<SupportTicket, 'organization_id'> {
  severity_reason: string | null;
  triage_source: 'ai' | 'rules' | null;
  triage_action: TicketTriageAction | null;
  triaged_at: string | null;
  created_by: { id: string; name: string; email: string } | null;
  pull: {
    repo: string;
    number: number;
    url: string;
    state: 'open' | 'closed' | 'merged';
    draft: boolean;
    ci_state: 'none' | 'running' | 'passed' | 'failed';
    ci_summary: { total: number; passed: number; failed: number; running: number; failing: string[] };
  } | null;
  decision: 'approved' | 'refused' | null;
  decided_by: { id: string; name: string } | null;
  decided_at: string | null;
}

/** TER-1247: an organization as `/api/orgs` returns it. */
export interface Organization {
  id: string;
  name: string;
  domains: string[];
  created_by: string | null;
  created_at: string;
}
export interface OrgMember {
  user_id: string;
  email: string;
  name: string;
  role: OrgRole;
  created_at: string;
  /** set while the person has not signed in yet */
  invited_at: string | null;
  last_login_at: string | null;
}
export interface OrgProject {
  id: string;
  name: string;
  key: string;
  owner_id: string | null;
  support_enabled: boolean;
}
/** TER-1265: an organization the person is the only admin of, and who takes over if their account goes. */
export interface SoleAdminOrg {
  id: string;
  name: string;
  /** the oldest approver, promoted on deletion; null = the organization is left without an admin */
  successor: { user_id: string; name: string; email: string } | null;
  other_members: number;
}

/** TER-1265: an organization left without any admin, as the instance admin sees it. */
export interface OrgWithoutAdmin extends Organization {
  members: { user_id: string; name: string; email: string; role: OrgRole }[];
  projects: number;
}

export interface OrgMemberAdded {
  member: { user_id: string; email: string; name: string; role: OrgRole };
  new_account: boolean;
  mail: { sent: boolean; error?: string };
}

/** TER-1269: the steps of an organization's guided onboarding, in order. */
export type OrgOnboardingStep = 'organization' | 'project' | 'accounts' | 'people' | 'governance';
export type OrgChecklistKey = 'domains' | 'project' | 'support' | 'ai_account' | 'github' | 'people' | 'governance' | 'portal' | 'triage' | 'dashboard';
/** available: a screen of the organization to open (portal, triage rules, ticket dashboard), not a setting; never blocks "ready" */
export type OrgChecklistStatus = 'done' | 'missing' | 'skipped' | 'available';
export interface OrgOnboarding {
  organization: Organization;
  state: { skipped: OrgOnboardingStep[]; governance_reviewed_at: string | null };
  checklist: { items: { key: OrgChecklistKey; step: OrgOnboardingStep; status: OrgChecklistStatus }[]; ready: boolean; next_step: OrgOnboardingStep | null };
  members: { total: number; admins: number; approvers: number; collaborators: number; pending: number };
  projects: (OrgProject & { repo: string | null; automation_enabled: boolean; autonomy: AutomationAutonomy })[];
  /** of every member, made exclusive to the organization */
  ai_accounts: number;
  github_integrations: number;
}
export interface OrgInviteResent {
  ok: true;
  access?: { configured: boolean; synced: boolean; error?: string };
  mail: { sent: boolean; error?: string };
}

/** Feature flags the server knows (apps/server/src/features/flags.ts, docs/feature-flags.md). */
export type FeatureFlagKey = 'subscriptions' | 'chat_open_permissions' | 'tab_gc' | 'tab_gc_live' | 'sequential_epics' | 'runs_api' | 'whatsapp' | 'worktree_gc' | 'worktree_gc_live' | 'organizations' | 'pipeline_monitor';

/** One person's own value for a flag (Configurações → Recursos em teste). */
export interface FeatureFlagOverride {
  flag: string;
  user_id: string;
  email: string;
  name: string;
  enabled: boolean;
  created_at: string;
}

/** GET /api/feature-flags: a flag, its instance value and who has their own. */
export interface FeatureFlagInfo {
  key: FeatureFlagKey;
  /** Readable name and what turning it on changes, already in the reader's language (TER-1187); absent on an older server. */
  title?: string;
  description?: string;
  /** The card the flag came from (`TER-1171`). */
  card?: string;
  default: boolean;
  enabled: boolean;
  updated_at: string | null;
  overrides: FeatureFlagOverride[];
}

/** A registered version of the Terms of Use or of the Privacy Policy (TER-742). */
export interface LegalVersion {
  id: string;
  document: 'terms' | 'privacy';
  /** as printed in the document ("1", "1.1") */
  version: string;
  effective_at: string;
  /** public page of that version */
  url: string;
  requires_acceptance: boolean;
  /** what changed (pt-BR), when the maintainer wrote it */
  summary: string | null;
}

/** GET /api/legal/status (also `legal` in /auth/me): versions in force not accepted yet, and the ones coming. */
export interface LegalStatus {
  pending: LegalVersion[];
  upcoming: LegalVersion[];
}

/** GET/POST/DELETE /api/account/deletion. */
export interface AccountDeletionStatus {
  pending: boolean;
  requested_at: string | null;
  scheduled_at: string | null;
  /** only on GET: the organizations only this person administers (TER-1265) */
  sole_admin_orgs?: SoleAdminOrg[];
}

/** "Exportar meus dados" (TER-741): an archive request and where it stands. */
export interface DataExport {
  id: string;
  status: 'pending' | 'running' | 'ready' | 'failed' | 'expired';
  bytes: number | null;
  created_at: string;
  completed_at: string | null;
  /** The download works until then (7 days after it is ready). */
  expires_at: string | null;
}

export interface DataExportStatus {
  export: DataExport | null;
  /** When another request may be made; null = now. */
  next_allowed_at: string | null;
}

/** Side effects of an invite (the user row is created regardless). */
export interface InviteResult {
  user: User;
  access: { configured: boolean; synced: boolean; error?: string };
  mail: { sent: boolean; error?: string };
}

/** Cloudflare Access allowlist as the server sees it. */
export interface AccessStatus {
  configured: boolean;
  domain?: string;
  policy?: string;
  emails: string[];
  error?: string;
}

export interface Role extends RoleInfo {
  description: string | null;
  is_system: boolean;
  created_at: string;
  users?: number;
}

export type PermissionAction = 'create' | 'read' | 'update' | 'delete';
export interface ResourcePermissions {
  resource: string;
  label: string;
  create: boolean;
  read: boolean;
  update: boolean;
  delete: boolean;
}

export interface Machine {
  id: string;
  name: string;
  /** optional line under the name ("MacBook do escritório"); private: the public city never carries it */
  subtitle: string | null;
  host: string | null;
  ssh_user: string | null;
  ssh_port: number;
  type: MachineType;
  os: string | null;
  capabilities: string[];
  checked_at: string | null;
  /** null when never reported (SSH/local machines, or an agent that never connected) */
  agent_version: string | null;
  /** last time the agent machine was seen online */
  agent_last_seen_at: string | null;
  /** newer agent versions are installed automatically while the machine has no open terminal */
  agent_auto_update: boolean;
  /** a tab whose Claude hits a usage limit resumes on another Claude account of this machine, on its own */
  claude_auto_swap: boolean;
  /** TER-735: the AI accounts' usage is queried on this machine (the credential never leaves it); off = no bars */
  ai_usage_query: boolean;
  automation_allowed: boolean;
  /** TER-1138: idle agent tabs are closed after this many hours on this machine; null = off. Absent from servers before it. */
  idle_tab_close_hours?: number | null;
  /** TER-614: Claude permission cards of this machine show an excerpt of the command or file (opt-in) */
  permission_hint: boolean;
  /**
   * TER-1017: how the agent proves itself. `key` = device key paired through a single-use token; `bearer` =
   * the permanent token of agents paired before (valid until the machine is paired again); null = not paired.
   * Absent from servers before it.
   */
  agent_credential?: 'key' | 'bearer' | null;
  /** TER-1018: "Usar ai-memory nesta máquina" (opt-in, off by default) */
  ai_memory_enabled?: boolean;
  /** its local server; null = the default `http://127.0.0.1:49374` */
  ai_memory_url?: string | null;
  /** server-computed: the connected agent is older than the latest on npm (absent for offline/non-agent) */
  update_available?: boolean;
  /** TER-1056, server-computed: the agent is older than the server's minimum (it updates itself once idle, switch or not) */
  below_min_version?: boolean;
  /** the user's own computer: shown only in the browser that added it (see lib/local-machines) */
  is_local: boolean;
  /** null = orphan (visible only to admins viewing "all") */
  owner_id: string | null;
  owner_name: string | null;
  created_at: string;
  /** monitor hooks installed on the machine; null = never installed (nothing reports state) */
  hooks_installed_at?: string | null;
  /** terminal tabs on the machine, and how many of them ever reported a state to the monitor */
  tabs?: number;
  tabs_reporting?: number;
}

/** Admin data-scope switch: null = own data, "all" = everything, or the impersonated user. */
export type ViewAs = null | 'all' | { id: string; name: string; email: string; avatar_url: string | null };

export interface FsRoot {
  kind: 'home' | 'disk';
  label: string;
  path: string;
  source?: string;
  size_kb?: number;
  avail_kb?: number;
}

export interface FsEntry {
  name: string;
  path: string;
}

/** Resposta de GET /machines/:id/fs */
export interface FsListing {
  path: string;
  parent: string | null;
  entries: FsEntry[];
  roots: FsRoot[];
}

/** One machine a project is linked to and its working directory there. */
export interface ProjectMachineLink {
  machine_id: string;
  cwd: string;
  position: number;
}

export interface Project {
  id: string;
  /** null = orphan (visible only to admins viewing "all") */
  owner_id: string | null;
  /** TER-1247: the organization the project belongs to; null = personal */
  organization_id?: string | null;
  /** short key: URLs and card numbers (TERMHUB-42); unique, never changes */
  key: string;
  next_task_number: number;
  name: string;
  status: ProjectStatus;
  description: string | null;
  last_terminal_at: string | null;
  created_at: string;
  /** machines the project runs on; empty = board and notes only */
  machines: ProjectMachineLink[];
  /** whether this project is a building on its owner's public city (with its agents on the owner's own machines) */
  is_public: boolean;
  /** this project's building id on its owner's public city (one-way, from the server): the share link is built from it */
  public_id: string;
  /** column a card moves to when an agent starts on it; null = automatic (first "Fazendo"). The board reads it from the tasks list. */
  agent_column_id?: string | null;
  /** TER-1021: deliberate ai-memory pages of its checkouts come in as unverified lessons (opt-in) */
  ai_memory_lessons?: boolean;
  /** tasks em "todo" + "doing" (vem na listagem) */
  open_tasks?: number;
}

export interface ProjectGroup {
  id: string;
  name: string;
  kind: 'favorites' | 'custom';
  position: number;
  project_ids: string[];
}

/** Corpo de criação/edição. `machine_id` + `cwd` juntos criam o primeiro vínculo; `create_dir` cria a pasta na máquina. */
export interface ProjectInput {
  name?: string;
  key?: string;
  description?: string | null;
  status?: ProjectStatus;
  machine_id?: string;
  cwd?: string;
  create_dir?: boolean;
  /** create only (TER-1169): one of the person's projects whose current rules the new one starts with */
  inherit_rules_from?: string;
  /** edit only (a project is born private): publishes it on the owner's public city */
  is_public?: boolean;
  /** edit only (TER-1021): import deliberate ai-memory pages as unverified lessons */
  ai_memory_lessons?: boolean;
}

export type TaskStatus = 'backlog' | 'todo' | 'doing' | 'done';

/** Kind of card: epics group the work; stories, tasks, bugs and spikes are the work; subtasks are a checklist inside a story or task. */
export type TaskType = 'epic' | 'story' | 'task' | 'subtask' | 'bug' | 'spike';

/** What a board column means to the system (the backlog is not a column). */
export type ColumnCategory = 'todo' | 'doing' | 'done';

export interface Task {
  id: string;
  project_id: string;
  type: TaskType;
  /** sequential per project */
  number: number;
  /** "TER-12"; the card opens at /project/<ref> */
  ref: string;
  title: string;
  description: string | null;
  /** backlog, or the category of its column */
  status: TaskStatus;
  position: number;
  external_ref: ExternalRef | null;
  external_key: string | null;
  tab_id: string | null;
  /** Parent story/task for a subtask; null for every other card. */
  parent_id: string | null;
  /** the epic of a story/task/bug/spike; null on epics and subtasks */
  epic_id: string | null;
  /** board column; null in the backlog and on subtasks */
  column_id: string | null;
  /** tagged for automatic work ("Trabalho automático"); absent from an older server */
  auto?: boolean;
  /** epics only (TER-1170): "Executar em ordem"; absent from an older server */
  sequential?: boolean;
  /** TER-1069 (multi-repo R8): keys of the repositories the card touches; [] or absent = the project's single repository */
  repo_keys?: string[];
  /** Only on top-level cards from the list endpoint. */
  subtasks?: Task[];
  subtask_counts?: { done: number; total: number };
  created_at: string;
  updated_at: string;
}

/** A board column of a project: the user's name, the system's category. */
export interface TaskColumn {
  id: string;
  project_id: string;
  name: string;
  category: ColumnCategory;
  position: number;
  /** "aguardando" (TER-1134): its cards wait on a person or a third party; the health watcher and automatic work skip them. Absent from an older server. */
  waiting?: boolean;
  created_at: string;
}

/** GET /projects/:id/tasks */
export interface BoardData {
  tasks: Task[];
  columns: TaskColumn[];
  agent_column_id: string | null;
}

export interface TaskCreateInput {
  title: string;
  description?: string | null;
  status?: TaskStatus;
  type?: TaskType;
  epic_id?: string | null;
  column_id?: string | null;
  parent_id?: string | null;
}

export interface TaskPatchInput {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  type?: TaskType;
  epic_id?: string | null;
  /** tag for automatic work; on an epic it is the whole epic (new cards included) */
  auto?: boolean;
  /** epics only (TER-1170): the automatic work takes the cards one at a time, in board order */
  sequential?: boolean;
  /** TER-1069: keys of the project's repositories the card touches (multi-repo projects only) */
  repo_keys?: string[];
}

/** Where a move sends a card: a column, or a status (backlog, or the first column of a category). */
export type MoveTarget = { column_id: string } | { status: TaskStatus };

/** Progress panel (spec 2026-09-26 progress-panel §4.4); same shape as `@termhub/mobile-api` progress.ts. */
export type ProgressScope = 'active' | 'all';
export type ProgressEstimate =
  | { kind: 'done' }
  | { kind: 'none'; reason: 'not_started' | 'few_samples' }
  | { kind: 'range'; low_s: number; high_s: number; basis: 'agent_time' | 'wall_clock'; samples: number };
export interface AgentOnCard {
  tab_id: string;
  tab_name: string;
  machine_name: string;
  subtask_ref: string | null;
  /**
   * the server sends `waiting_background` as `working` with `background: true` (the contract predates it, TER-644),
   * and `finished` as `idle` with `finished: true` (TER-972)
   */
  state: TabState | null;
  state_at: string | null;
  background: boolean;
  /** the agent ended its turn with a report and asks nothing (TER-972); only with `state: 'idle'` */
  finished: boolean;
  /** TER-1046, absent from an older server: a blocked run (`idle`), an expired login (`error`), the trust dialog (`waiting_input`) */
  blocked?: boolean;
  auth_required?: boolean;
  trust_prompt?: boolean;
  needs_you: boolean;
  activity: string | null;
  activity_verb: string | null;
  rate_limited: boolean;
  /** the tab was started by an automatic run (agentic board) */
  automatic: boolean;
}
/** A GitHub PR linked to a card, with its CI and deploy status (spec 2026-09-26 progress-panel §5.2). */
export interface PullRequestBadge {
  number: number;
  url: string;
  title: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  ci_state: 'none' | 'running' | 'passed' | 'failed';
  ci_summary: { total: number; passed: number; failed: number; running: number; failing: string[] };
  deploy_state: 'none' | 'running' | 'passed' | 'failed';
  deploy_url: string | null;
  release_runs?: Array<{ workflow: string; state: 'none' | 'running' | 'passed' | 'failed'; url: string | null; version: string | null }>;
}
export interface CardProgress {
  id: string;
  ref: string;
  title: string;
  type: string;
  status: 'backlog' | 'todo' | 'doing' | 'done';
  column_name: string | null;
  units: { done: number; total: number };
  percent: number;
  started_at: string | null;
  done_at: string | null;
  active_seconds: number;
  estimate: ProgressEstimate;
  agents: AgentOnCard[] | null;
  pull_requests: PullRequestBadge[];
  /** what the card's automatic tabs cost (spec D23); null/absent = nothing metered */
  usage?: ProgressUsage | null;
  /** multi-repo R8 (TER-1069): the repositories the card touches; [] = the project's single repository */
  repo_keys?: string[];
}
/** Tokens and the API-equivalent cost estimate (US$; null = nothing priced, shown as "—"). */
export interface ProgressUsage {
  tokens: number;
  cost_usd: number | null;
}
export interface EpicProgress {
  id: string;
  ref: string;
  title: string;
  project: { id: string; key: string; name: string };
  units: { done: number; total: number; backlog_total: number };
  percent: number;
  estimate: ProgressEstimate;
  cards_without_estimate: number;
  agents: { working: number; needs_you: number; idle: number } | null;
  cards: CardProgress[];
  /** distinct PR numbers across the epic's cards; null when none has a PR */
  ci: { open: number; failed: number; running: number; deployed: number } | null;
  ci_error: string | null;
  /** the epic's own automatic tabs plus its cards'; null/absent = nothing metered */
  usage?: ProgressUsage | null;
  /** TER-1150: the automatic epic's lifecycle; null/absent for a manual epic or a server that predates it */
  lifecycle?: EpicLifecycle | null;
}

/** TER-1150: where an automatic epic is in its life, from its first card to its delivery (same shape as `@termhub/mobile-api`). */
export type EpicPhase = 'not_started' | 'in_progress' | 'integrating' | 'delivering' | 'failed' | 'done';
export interface EpicLifecycle {
  phase: EpicPhase;
  branch: string | null;
  started_at: string | null;
  done_at: string | null;
  /** the epic's own PR (epic branch → base) */
  pull_request: PullRequestBadge | null;
  failure: 'ci' | 'conflict' | 'deploy' | 'release' | null;
}
/** One line of the automatic work's feed (same shape as `@termhub/mobile-api`): the sentence is written from `kind` and these facts. */
export interface AutomationFeedEvent {
  id: string;
  kind: string;
  created_at: string;
  project_id: string;
  task_id: string | null;
  run_id: string | null;
  tab_id: string | null;
  ref: string | null;
  epic: string | null;
  machine: string | null;
  account: string | null;
  branch: string | null;
  workflow: string | null;
  version: string | null;
  pr: number | null;
  url: string | null;
  until: string | null;
  reason_text: string | null;
  paused: boolean | null;
  /** the tool a permission_auto_approved / guard_blocked line names (TER-993) */
  tool: string | null;
  /** TER-1011: why an automatic answer or an escalation happened (reader's language); absent from an older server */
  why_text?: string | null;
  /** TER-1011: the precedent (`decision:<id>`, `note:<id>`) or allow rule it rests on */
  rule_ref?: string | null;
  /** TER-1011: the precedent's similarity, 0..1 */
  score?: number | null;
  /** TER-1043: the decision a decided_by_recommendation line names; absent from an older server */
  summary?: string | null;
}
export interface ProgressResponse {
  epics: EpicProgress[];
  /** the last 50 automatic events, newest first; absent from a server that predates it */
  feed?: AutomationFeedEvent[];
  generated_at: string;
}

export interface Ticket {
  id: string;
  project_id: string;
  integration_id: string;
  provider: IntegrationProvider;
  sync_key: string;
  key: string;
  scope: string | null;
  title: string;
  description: string | null;
  url: string;
  state: string;
  status: TaskStatus;
  meta: Record<string, unknown> & { labels?: string[]; assignee?: string | null; priority?: unknown; updated_at?: string };
  task_id: string | null;
  synced_at: string;
  created_at: string;
}

/** One ticket source of a project's setup: identity is (integration_id, scope). Open tickets only. */
export interface TicketSource {
  provider: IntegrationProvider;
  integration_id: string;
  scope: string;
  filter: string | null;
  sync_minutes: number;
}

/** One source's outcome of POST /projects/:id/tickets/sync; absent counters/flags mean "not applicable". */
export interface SourceSync {
  provider: IntegrationProvider;
  integration_id: string;
  scope: string;
  fetched?: number;
  created?: number;
  updated?: number;
  removed?: number;
  truncated?: boolean;
  error?: string;
}

export interface ExternalRef {
  provider: IntegrationProvider;
  id: string;
  identifier: string;
  url: string;
  state: string;
  status: TaskStatus;
  scope?: string;
  pushed_at?: string;
  updated_at?: string;
  priority?: unknown;
  assignee?: string | null;
  labels?: string[];
  /** New links carry the ticket key directly; legacy GitHub links rebuild it from `identifier` + `scope`. */
  key?: string;
  provider_id?: string;
  integration_id?: string;
}

export type IntegrationProvider = 'github' | 'linear' | 'jira';

export interface Integration {
  id: string;
  provider: IntegrationProvider;
  name: string;
  config: Record<string, unknown>;
  owner_id: string | null;
  /** TER-1247: serves only this organization's projects; null = any of the owner's projects */
  organization_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConnectionInfo {
  ok: boolean;
  account?: string;
  options?: Record<string, { id: string; name: string }[]>;
  error?: string;
}

export type DecisionMode = 'ask' | 'auto';

/** The project's AI accounts (priority order) and default model per CLI (TER-589); mirrors `@termhub/mobile-api` project-ai.ts. */
export interface ProjectAi {
  accounts: string[];
  models: { claude: string | null; chatgpt: string | null };
  /** TER-1144: the machine the project chat runs on; null = automatic (first account with room, any machine). */
  chat_machine_id?: string | null;
  /** TER-1231: the project's Codex tabs start with no approval prompt, writes limited to the workspace. Absent from an older server. */
  codex_auto_approve?: boolean;
}
export interface ProjectAiOption {
  id: string;
  label: string;
  provider: 'claude' | 'chatgpt';
  machine_id: string;
  machine_name: string;
  /** the machine's own login (no config dir override) */
  default: boolean;
  /** TER-990: the only project this account may run in; another project's Setup shows it disabled */
  exclusive_project?: { id: string; name: string } | null;
}
export interface ProjectAiView {
  ai: ProjectAi;
  available: ProjectAiOption[];
}

/** A usage-limit card in a project's chat (TER-589): a tab stuck on its account's limit. */
export interface TabLimit {
  id: string;
  tab_id: string;
  tab_name: string | null;
  payload: {
    account: { id: string; label: string } | null;
    machine: { id: string; name: string };
    resets_at: string | null;
    candidates: { id: string; label: string }[];
  };
  status: 'open' | 'swapped' | 'dismissed' | 'expired' | 'failed';
  result: string | null;
  created_at: string;
  closed_at: string | null;
}

/** GET /projects/:id/automation/queue: a tagged card and whether the agents can take it. */
export interface AutomationQueueItem {
  task_id: string;
  ref: string;
  title: string;
  eligible: boolean;
  reason: string | null;
  reason_text: string | null;
  /** TER-1068: the repositories the card touches; [] = the project's single repository; absent from an older server */
  repo_keys?: string[];
}

/** Tokens and the API-equivalent cost estimate (US$) of automatic tabs; `cost_usd` null = no priced model. */
export interface AutomationUsageLine {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number | null;
}

/** GET /projects/:id/automation/usage (spec D23). */
export interface AutomationUsage {
  from: string | null;
  to: string | null;
  total: AutomationUsageLine;
  cards: Array<AutomationUsageLine & { task_id: string; ref: string }>;
  epics: Array<AutomationUsageLine & { epic_id: string; ref: string }>;
  accounts: Array<AutomationUsageLine & { account_id: string; label: string | null }>;
}

export type AutomationAutonomy = 'pr' | 'merge' | 'deploy' | 'release';

/** Mirrors the server's `ProjectAutomation` (setup/schema.ts). Off by default. */
export interface ProjectAutomation {
  enabled: boolean;
  types: ('story' | 'task' | 'bug' | 'spike')[];
  autonomy: AutomationAutonomy;
  release_paths: string[];
  store_paths: string[];
  release_workflows: string[];
  /** workflows that must pass on the PR head before termhub merges it; [] = every run (spike R1) */
  required_checks: string[];
  /** TER-1188: a PR with no CI: wait = the person approves a merge card; merge = merged when the base has no protection rule. Absent from an older server */
  no_ci_merge?: 'wait' | 'merge';
  epic_branch_pattern: string;
  worktrees_dir: string;
  allowed_tools: string[] | null;
  max_parallel: number | null;
  resume_max: number;
  /** TER-1043: "Parar em decisões de produto"; off (the default) = the agent decides and records it. Absent from an older server */
  stop_on_decisions?: boolean;
  fix_attempts: number;
  /** TER-1025: re-runs of a deploy that failed on GitHub's side before the project is paused (0 = pause at once) */
  deploy_retries: number;
  /** TER-1025: automatic resumes of a run stuck on a GitHub error before the person is told */
  github_retries: number;
  daily_budget_usd: number | null;
  /** a card whose estimate passes this is escalated and not resumed; null = off (spike R8) */
  card_budget_usd: number | null;
  summary_hour: number | null;
  prompts: { implementer: string | null; integrator: string | null; fixer: string | null };
}

export interface ProjectSetupData {
  repo: {
    integration_id: string | null;
    full_name: string | null;
    base_branch: string;
    /** {ticket} (the external ticket's key, else the card's ref), {ticket_lower}, {ref}, {slug} */
    branch_pattern: string;
    /** TER-1110: automatic work only on cards with an external ticket, never the termhub ref on GitHub */
    require_ticket: boolean;
    draft_pr: boolean;
    deploy_workflow: string | null;
  } | null;
  /** server-owned mirror of ticket_sources[0] (with include_done: false), or null; send it back as received */
  tickets: {
    provider: IntegrationProvider;
    integration_id: string;
    scope: string;
    filter: string | null;
    include_done: boolean;
    sync_minutes: number;
  } | null;
  ticket_sources: TicketSource[];
  runner: { machine_id: string | null; cwd: string | null; setup_command: string | null; worktree: boolean };
  /** trust_project_folder: absent from an older server (TER-1117); on unless false */
  agent: { command: string; plugins: string[]; model: string | null; extra_args: string | null; trust_project_folder?: boolean };
  verify: { type: 'none' | 'ios-simulator' | 'web-screenshot' | 'command'; target: string | null; build_command: string | null };
  approvals: Record<'spec' | 'plan' | 'pr' | 'merge' | 'tool_permissions' | 'questions', DecisionMode>;
  /** absent from an older server; the form sends back what it received */
  automation?: ProjectAutomation;
  /** TER-1019 (use_in_runs: TER-1020); absent from an older server */
  ai_memory?: { publish_rules: boolean; use_in_runs?: boolean };
  /** TER-1121: the project health watcher; absent from an older server */
  health?: ProjectHealthSetup;
  /** TER-1072 (spec 2026-10-07 multi-repo §4): what a discovered repository starts with; absent from an older server */
  repo_defaults?: RepoDefaults;
  /** TER-1072: the person's per-repository overrides, keyed by owner/repo; absent from an older server */
  repos?: RepoOverride[];
}

export interface RepoDefaults {
  /** the GitHub integration discovered repos use */
  integration_id: string | null;
  /** how deep discovery looks under the project folder, 1..3 */
  scan_depth: number;
}

/** One repository's override (server `repoOverrideSchema`). null = the fallback. */
export interface RepoOverride {
  full_name: string;
  enabled: boolean;
  /** null = repo_defaults.integration_id */
  integration_id: string | null;
  /** null = what discovery read */
  description: string | null;
  /** null = the checkout's default branch */
  base_branch: string | null;
  /** null = the project's */
  branch_pattern: string | null;
  deploy_workflow: string | null;
  /** never above automation.autonomy */
  autonomy: AutomationAutonomy;
  required_checks: string[];
  release_workflows: string[];
  release_paths: string[];
  store_paths: string[];
  /** a card's PRs merge lowest first */
  merge_order: number;
}

/** Where one repository sits on one machine (server `ProjectRepositoryCheckout`). */
export interface EffectiveRepoCheckout {
  machine_id: string;
  dir: string;
  default_branch: string | null;
  has_commits: boolean;
  seen_at: string;
  missing_at: string | null;
}

/** One repository of the project as the server reads it: discovery, override and defaults merged (server `EffectiveRepo`). */
export interface EffectiveRepo {
  full_name: string;
  /** null: named by hand, not discovered yet */
  key: string | null;
  discovered: boolean;
  has_override: boolean;
  status: 'ok' | 'unsupported' | 'no_access';
  enabled: boolean;
  integration_id: string | null;
  description: string | null;
  base_branch: string;
  branch_pattern: string;
  draft_pr: boolean;
  deploy_workflow: string | null;
  autonomy: AutomationAutonomy;
  required_checks: string[];
  release_workflows: string[];
  release_paths: string[];
  store_paths: string[];
  merge_order: number;
  checkouts: EffectiveRepoCheckout[];
}

/** TER-1121: the signs of stalled work the project's health watcher looks for. */
export type HealthSignal = 'pr_ready' | 'base_red' | 'queue_stalled' | 'tab_stuck' | 'tab_waiting' | 'card_orphan' | 'run_blocked' | 'machine_offline' | 'delivery_failed' | 'agent_outdated' | 'epic_zombie' | 'done_unmerged' | 'agent_exited' | 'approval_stalled' | 'tab_stale_card';

export interface ProjectHealthSetup {
  enabled: boolean;
  signals: Record<HealthSignal, { enabled: boolean; minutes: number }>;
}

/** One open alert of the panel "Saúde do projeto" (GET /projects/:id/health), its text in the reader's language. */
export interface HealthItem {
  id: string;
  signal: HealthSignal;
  /** needs_you: only the person can act; concierge: the project's chat may resolve it */
  level: 'needs_you' | 'concierge';
  name: string;
  text: string;
  url: string | null;
  subject: string;
  since_at: string;
  opened_at: string;
  woken: boolean;
}

/** A card of a waiting column ("esperando você", TER-1134), with what is missing when its description says. */
export interface HealthWaitingCard {
  task_id: string;
  ref: string;
  title: string;
  column: string;
  note: string | null;
  since: string;
}

/** TER-1071: where one repository of the project sits on one linked machine. */
export interface ProjectRepoMachine {
  machine_id: string;
  machine: string;
  /** relative to the project's folder on that machine */
  dir: string;
  missing: boolean;
  seen_at: string;
}

/** TER-1071: one repository of the project, as discovery found it (or as named by hand in the Setup). */
export interface ProjectRepo {
  key: string | null;
  full_name: string;
  description: string | null;
  status: 'ok' | 'unsupported' | 'no_access';
  enabled: boolean;
  discovered: boolean;
  autonomy: AutomationAutonomy;
  machines: ProjectRepoMachine[];
}

/** TER-1071: one machine linked to the project, as discovery sees it. */
export interface ProjectRepoScanMachine {
  machine_id: string;
  machine: string;
  cwd: string;
  scanned_at: string | null;
  can_scan: 'ok' | 'not_agent' | 'offline' | 'no_repo_scan';
}

export interface ProjectReposView {
  project_id: string;
  repos: ProjectRepo[];
  machines: ProjectRepoScanMachine[];
}

/** TER-1071: what one on-demand scan did on one machine. */
export interface ProjectRepoScan {
  machine_id: string;
  scanned: boolean;
  skipped?: 'not_agent' | 'offline' | 'no_repo_scan' | 'throttled' | 'refused' | 'not_found' | 'failed';
  error?: string;
  found: number;
  created: string[];
  missing: string[];
  duplicates: string[];
  truncated: boolean;
  scanned_at: string | null;
}

export interface ProjectSetup {
  project_id: string;
  version: number;
  data: ProjectSetupData;
  updated_at: string | null;
}

/** Brand names: shown as is in every language. */
export const PROVIDER_LABEL: Record<IntegrationProvider, string> = { github: 'GitHub', linear: 'Linear', jira: 'Jira' };

/** pt-BR keys; shown with `t(APPROVAL_LABEL[k].label)` / `t(APPROVAL_LABEL[k].hint)`. */
export const APPROVAL_LABEL: Record<keyof ProjectSetupData['approvals'], { label: string; hint: string }> = {
  spec: { label: tk('Aprovar a spec'), hint: tk('antes de o agente planejar') },
  plan: { label: tk('Aprovar o plano'), hint: tk('antes de implementar') },
  pr: { label: tk('Aprovar o PR'), hint: tk('com o screenshot/evidência') },
  merge: { label: tk('Fazer o merge'), hint: tk('após o PR aprovado') },
  tool_permissions: { label: tk('Permissões de ferramentas'), hint: tk('pedidos do Claude para rodar comandos/editar') },
  questions: { label: tk('Perguntas do agente'), hint: tk('dúvidas em aberto durante a run') },
};

export interface Note {
  id: string;
  project_id: string;
  content: string;
  updated_at: string;
}

export interface DashboardItem {
  project: Project;
  machines: Machine[];
  doing: Task[];
  open_tasks: number;
}

export type TabKind = 'terminal' | 'simulator';

export interface Tab {
  id: string;
  project_id: string;
  machine_id: string;
  name: string;
  kind: TabKind;
  tmux_session: string | null;
  simulator_udid: string | null;
  position: number;
  /** monitor: what the tool in the tab is doing (from its hooks); null = never reported */
  state: TabState | null;
  /** the tool's pending question / notification */
  state_text: string | null;
  state_tool: string | null;
  state_at: string | null;
  /** when the tab was last looked at while needing you; null or before state_at = still needs you */
  state_seen_at: string | null;
  /** which tool the working tab is about to call, mapped to a category; null off `working`, or an agent too old to report it */
  activity: TabActivity | null;
  /** Claude Code's spinner verb that came with `activity` ("Moonwalking"); null without one */
  activity_verb: string | null;
  created_at: string;
  alive: boolean;
  /** the Claude account this tab's session last ran under; null = unknown (the agent was started by hand, not by termhub) */
  ai_account_id: string | null;
  /** set while its Claude is stuck on a usage limit; null once it resumes */
  rate_limited_at: string | null;
}

/**
 * `waiting_background`: the agent ended its turn while its own subagents, shells or monitors still run (TER-644).
 * `finished`: the agent ended its turn with a plain report and asks nothing (TER-972).
 * `blocked`: the tab's automatic run reported itself blocked; automation or the chat acts (TER-1046).
 * `auth_required`: Claude Code's login expired, the person has to run /login (TER-1046).
 * `trust_prompt`: Claude Code asks whether the folder is trusted, before it starts (TER-1046).
 * `cli_dialog`: a dialog of the CLI holds its input ("Teach auto mode", "Hooks need review"); the state text names it (TER-1166).
 */
export type TabState =
  | 'working'
  | 'waiting_input'
  | 'waiting_permission'
  | 'idle'
  | 'error'
  | 'waiting_background'
  | 'finished'
  | 'blocked'
  | 'auth_required'
  | 'trust_prompt'
  | 'cli_dialog';

export type TabActivity = 'coding' | 'reading' | 'researching' | 'planning' | 'terminal' | 'working';

/** pt-BR keys; shown with `t(TAB_STATE_LABEL[state])`. */
export const TAB_STATE_LABEL: Record<TabState, string> = {
  working: tk('trabalhando'),
  waiting_input: tk('esperando resposta'),
  waiting_permission: tk('pedindo permissão'),
  idle: tk('terminou'),
  error: tk('erro'),
  waiting_background: tk('aguardando segundo plano'),
  finished: tk('concluído'),
  blocked: tk('bloqueado'),
  auth_required: tk('login expirado'),
  trust_prompt: tk('confiar na pasta?'),
  cli_dialog: tk('preso num diálogo'),
};

/** States in which the tool is waiting for the person: the yellow ones, the expired login (TER-1046), a CLI dialog (TER-1166). */
export const NEEDS_YOU: readonly TabState[] = ['waiting_input', 'waiting_permission', 'auth_required', 'trust_prompt', 'cli_dialog'];

/** States a quick reply answers: typing text into a login or trust dialog would do nothing good. */
export const ANSWERABLE: readonly TabState[] = ['waiting_input', 'waiting_permission'];

export interface TabEvent {
  id: string;
  tab_id: string;
  kind: TabState;
  tool: string;
  text: string | null;
  meta: Record<string, unknown>;
  created_at: string;
}

/** Monitor hooks on a machine (GET /machines/:id/hooks). */
/** GET /machines/:id/ai-memory: off → not probed; on → what the machine reported. */
export type AiMemoryState =
  | { enabled: false; url: string }
  | { enabled: true; url: string; checked_at: string; installed: boolean; version: string | null; server_up: boolean };

export interface MachineHooks {
  installed_at: string | null;
  hooks_url: string;
}

/** One address the machine must reach besides /agent/ws (TER-586): `ok` only on the 401 termhub answers without a token. */
export interface NetworkCheck {
  name: 'hooks' | 'mcp';
  url: string;
  host: string;
  ok: boolean;
  status: number | null;
  error: string | null;
}

/** One interface of a machine's network (TER-1080). */
export interface MachineNetInterface {
  name: string;
  mac: string | null;
  kind: 'ethernet' | 'wifi' | 'other' | null;
  addresses: { family: 'ipv4' | 'ipv6'; address: string; cidr: string | null }[];
}

/** Another machine of the owner and whether it could wake this one now (Wake-on-LAN). */
export interface WakeRelay {
  id: string;
  name: string;
  online: boolean;
  capable: boolean;
  same_network: boolean;
}

/** GET /machines/:id/network: the network as the agent last reported it (null until an agent 0.30.0+ did). */
export interface MachineNetworkInfo {
  network: { hostname: string; default_interface: string | null; gateway: string | null; interfaces: MachineNetInterface[] } | null;
  updated_at: string | null;
  online: boolean;
  relays: WakeRelay[];
}

/** POST /machines/:id/wake */
export interface WakeResult {
  machine_id: string;
  via: { id: string; name: string };
  macs: string[];
  broadcasts: string[];
  sent: number;
  warnings: ('wifi' | 'macos')[];
}

export interface MonitorItem {
  tab: Tab;
  project: Project;
  machine: Machine;
}

/** Board columns that count as a project's work in the office: todo, doing, done (not the backlog). */
export interface OfficeTaskCounts {
  todo: number;
  doing: number;
  done: number;
}

/** The board task bound to a tab, if any (a tab's own `doing` task with subtasks). */
export interface OfficeTabProgress {
  task_id: string;
  title: string;
  done: number;
  total: number;
}

export interface OfficeTab extends Tab {
  progress: OfficeTabProgress | null;
}

/** One building of the office (GET /office): a project and every desk (tab) it has, whatever machine each runs on. */
export interface OfficeBuilding {
  project: Project;
  /** the building's id on the owner's public city (the same as `project.public_id`) */
  public_id: string;
  tabs: OfficeTab[];
  /** null when the board could not be read (no `tasks:read`); a project with no tasks sends zeros */
  tasks: OfficeTaskCounts | null;
}

/** A machine one of the city's desks runs on: a detail of the desk, never a building. */
export interface OfficeMachine {
  id: string;
  name: string;
  subtitle: string | null;
  type: MachineType;
  online: boolean;
  /** the tmux probe: false = it could not ask the machine; null = not probed (no terminal desk on it) */
  reachable: boolean | null;
}

/** GET /office: the whole city — one building per non-archived project of the scope, and the machines its desks run on. */
export interface OfficeCity {
  projects: OfficeBuilding[];
  machines: OfficeMachine[];
}

/**
 * The public city, mirrored field for field from apps/server/src/public/city.ts — the only shape a
 * visitor with no account ever sees. A building is a published project; nothing about a machine is
 * in it. The ids are derived from the real ones by the server and are what the public surfaces join on.
 */
export interface PublicRobot {
  id: string;
  name: string;
  kind: TabKind;
  state: TabState | null;
  state_at: string | null;
  activity: TabActivity | null;
  /** Claude Code's spinner verb, only when it is one of its defaults (the server drops custom verbs) */
  activity_verb: string | null;
  alive: boolean;
  /** the board task bound to the tab, without its title: a bar, never what it says */
  progress: { done: number; total: number } | null;
}

export interface PublicBuilding {
  id: string;
  name: string;
  robots: PublicRobot[];
}

export interface PublicCity {
  nickname: string;
  owner_name: string;
  /** the owner's short link (77a.it/…), or null: use the long /city/@nickname address */
  short_url: string | null;
  buildings: PublicBuilding[];
}

/** GET/PUT /api/auth/me/city-link: the signed-in person's city address and its short link. */
export interface CityLink {
  /** the instance has a TypeToAccess key: partner links are created and a custom one can be set */
  enabled: boolean;
  /** the long address, null until the person has a nickname */
  city_url: string | null;
  /** the link to hand out: the custom one, else the partner one; null = use city_url */
  short_url: string | null;
  source: 'custom' | 'partner' | null;
  partner_url: string | null;
}

/** Settings → Arquivos: one file in ~/.cache/termhub/paste/ on a machine, with who pasted it when known. */
export interface UploadEntry {
  machine_id: string;
  name: string;
  bytes: number;
  modified_at: string;
  /** false = the machine could not be listed; the entry comes from the DB and the file may be gone */
  on_disk: boolean;
  upload: {
    id: string;
    user_id: string | null;
    user_name: string | null;
    user_email: string | null;
    mime: string;
    project_id: string | null;
    created_at: string;
  } | null;
}

export interface UploadMachineStatus {
  id: string;
  name: string;
  /** files with no upload record are attributed to the owner (only they can paste into the machine) */
  owner_id: string | null;
  owner_name: string | null;
  ok: boolean;
  error?: string;
}

export interface Transcription {
  id: string;
  status: 'pending' | 'done' | 'error';
  text?: string;
  /** audio length in seconds */
  duration?: number;
  error?: string;
  /** pending only: estimated seconds until the text is ready */
  eta_seconds?: number;
  /** pending only: 0..1 share of the estimated time already elapsed */
  progress?: number;
}

export interface Simulator {
  udid: string;
  name: string;
  runtime: string;
  state: string;
}

export interface WdaSetupState {
  state: 'idle' | 'running' | 'ok' | 'failed';
  tail: string[];
  version: string | null;
}

export interface Screen {
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
}

export interface AuthConfig {
  modes: ('app' | 'cloudflare' | 'disabled')[];
  google: boolean;
  password: boolean;
  email_code: boolean;
  /** where this instance's public cities live, e.g. https://termhub.dev/city — share links are built from it */
  public_city_url: string;
  /** this instance's terms of use and privacy policy (TERMS_URL / PRIVACY_URL); null = no link */
  terms_url?: string | null;
  privacy_url?: string | null;
  /** who runs this instance, e.g. "8020 Digital Ltda · CNPJ …" (LEGAL_ENTITY); null = no line */
  legal_entity?: string | null;
}

export type AiProvider = 'claude' | 'chatgpt' | 'gemini' | 'antigravity';

export interface AiAccount {
  id: string;
  provider: AiProvider;
  label: string;
  machine_id: string;
  config_dir: string | null;
  /** TER-990: the only project this account may run in; null = any project */
  exclusive_project?: { id: string; name: string } | null;
  /** TER-1247: runs only in this organization's projects (never together with exclusive_project) */
  exclusive_organization?: { id: string; name: string } | null;
  created_at: string;
}

export interface AiUsageWindow {
  key: string;
  label: string;
  /** 0..100 */
  utilization: number;
  resets_at: string | null;
}

export interface AiAccountUsage {
  account_id: string;
  fetched_at: string;
  ok: boolean;
  plan: string | null;
  windows: AiUsageWindow[];
  error: string | null;
  hint: string | null;
  /** last good reading, shown because the provider is rate-limiting the usage query */
  stale?: boolean;
  /**
   * TER-735: why there is no reading when it is not an error — 'disabled' = the machine's usage query is
   * turned off (Máquinas › the machine); 'agent_outdated' = the machine's agent predates the `ai.usage` RPC.
   */
  reason?: 'disabled' | 'agent_outdated';
}

/** TER-1047: whether an account's CLI is logged in on its machine (GET /ai-accounts/login-status). */
export type AiLoginState = 'ok' | 'login_required' | 'unknown';

export interface AiLoginStatusRow {
  account_id: string;
  label: string;
  provider: AiProvider;
  machine_id: string;
  machine_name: string | null;
  state: AiLoginState;
  checked_at: string | null;
  /** the login can be redone from the modal (Claude/Codex on an agent machine with the `ai_login` capability) */
  supported: boolean;
  /** TER-1079: when the CLI's login expires, as its own notice told; null = unknown. Absent from an older server. */
  login_expires_at?: string | null;
  /** still logged in, and expiring within the person's warning window */
  expires_soon?: boolean;
  /** whole days left, rounded up */
  expires_in_days?: number | null;
  /** TER-1212: a project's Setup lists the account, or the chat runs on it. Absent from an older server: in use. */
  in_use?: boolean;
  /** TER-1212: the person dismissed its "login expired" warning, and the login was not seen working since. */
  dismissed?: boolean;
}

/** POST /ai-accounts/:id/login */
export interface AiLoginStart {
  login_id: string;
  /** the page to open in a browser; null when `logged_in` */
  url: string | null;
  /** Codex's one-time device code to type on that page; null for Claude */
  user_code: string | null;
  /** true (Claude): paste the code the page shows back; false (Codex): just confirm once authorized */
  needs_code: boolean;
  expires_at: string;
  /** the CLI already finished the login on the machine (its own browser took it, TER-1054): nothing to open */
  logged_in: boolean;
  /** with `logged_in`: the account's tabs still showing the login error */
  stuck_tabs: AiLoginStuckTab[];
}

export interface AiLoginStuckTab {
  id: string;
  name: string;
  project_id: string;
}

/** POST /ai-accounts/:id/login/:loginId/submit */
export interface AiLoginSubmitResult {
  ok: boolean;
  /** why it did not finish; never the code */
  message: string | null;
  /** after a successful login: the account's tabs still showing the login error */
  stuck_tabs: AiLoginStuckTab[];
}

/** Brand names: shown as is in every language. */
export const AI_PROVIDER_LABEL: Record<AiProvider, string> = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', antigravity: 'Antigravity' };

/** GET /machines/:id/hardware */
export interface HardwareSnapshot {
  os: string | null;
  hostname: string | null;
  cpu_model: string | null;
  ncpu: number | null;
  uptime_s: number | null;
  load: [number, number, number] | null;
  cpu_pct: number | null;
  mem_total_kb: number | null;
  mem_used_kb: number | null;
  swap_total_kb: number | null;
  swap_used_kb: number | null;
  disks: { mount: string; source: string; size_kb: number; used_kb: number; avail_kb: number }[];
  temps: { label: string; c: number }[];
  gpus: { name: string; utilization: number | null; mem_used_mb: number | null; mem_total_mb: number | null; temp_c: number | null }[];
  processes: { cpu: number; mem: number; command: string }[];
  collected_at: string;
}

/** GET /chat: the account-wide conversation (no project) or one project's own. */
export interface ChatConversation {
  id: string;
  title: string | null;
  model: string | null;
  review_mode: boolean;
  /** The host machine this conversation runs on; null = not chosen yet (see `ChatHostState`). */
  machine_id?: string | null;
  /** The Claude account on that host; null = the machine's own default login. */
  ai_account_id?: string | null;
  /** null = the account-wide chat; a project id = that project's own chat. */
  project_id: string | null;
  /** When this conversation was archived by a "Nova conversa" reset; null while it is the active one. */
  archived_at: string | null;
  /** How many tokens the session's context holds, after the last answer or compaction (TER-315); null
   *  until an answer reports it. Absent from an older server. */
  context_tokens?: number | null;
  /** The model's context window; null when the CLI did not report it. */
  context_window?: number | null;
  /** When the session was last compacted ("Compactar" or the CLI's auto-compact, TER-1038); null = never. */
  context_compacted_at?: string | null;
  last_message_at: string | null;
}

/**
 * Why an answer stopped. Every label a runner can end a run with becomes one of these server-side
 * (`ChatErrorCode` in `apps/server/src/chat/service.ts`), and each one means something different to
 * the person reading it: a machine with no `claude` installed is not "the answer did not finish", it
 * is one install away from working. `ChatTurn` has the sentence for each.
 */
export type ChatErrorCode =
  /** the stream ended with nothing said about why */
  | 'RUNNER_FAILED'
  /** the server could not even mint the concierge's credential */
  | 'TOKEN_FAILED'
  /** no `claude` on the host machine */
  | 'CLI_MISSING'
  /** the CLI refused our own flags */
  | 'CLI_REJECTED'
  /** the CLI session this conversation was resuming is gone from that machine */
  | 'MISSING_SESSION'
  /** the run started and died */
  | 'RUN_FAILED'
  /** the process was killed (a deadline, an abandoned request, an agent shutting down) */
  | 'KILLED'
  /** the host machine went away mid-run — a laptop that closed, most often */
  | 'HOST_GONE'
  /** the host's agent does not know how to run a chat */
  | 'AGENT_TOO_OLD'
  /** the host machine is up and healthy, with every channel taken: the run could not start */
  | 'HOST_BUSY'
  /** the Claude account hit its usage limit (the message's `notice` says when it resets) */
  | 'USAGE_LIMIT'
  /** the CLI does not know the model the chat asked for */
  | 'MODEL_UNAVAILABLE'
  /** the Claude account is not logged in on the host machine */
  | 'AUTH_FAILED'
  /** Anthropic refused the Claude account's subscription (usually a payment past due) */
  | 'SUBSCRIPTION_BLOCKED';

/**
 * Mirrors `ChatNotice` in `apps/server/src/db/repositories/chat.ts` (TER-588): what an answer says besides
 * its text. Account labels are null for the machine's default login.
 */
export type ChatNotice =
  | { kind: 'usage_limit'; account: string | null; resets_at: string | null; fallback: 'none_free' | 'no_other_account' | 'auto_swap_off' }
  | { kind: 'account_swap'; from: string | null; to: string; resets_at: string | null }
  | { kind: 'account_unusable'; from: string | null; to: string; reason: 'auth_failed' | 'subscription_blocked' };

/** Mirrors `chatAttachment` in `packages/mobile-api/src/attachments.ts` (the web has no workspace deps). */
export type AttachmentKind = 'image' | 'pdf' | 'docx' | 'xlsx' | 'audio' | 'video' | 'text';
export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  kind: AttachmentKind;
  bytes: number;
  status: 'pending' | 'ready' | 'failed';
  error_code: string | null;
  /** pages, duration_s, sheets, width, height, truncated */
  meta: Record<string, unknown> | null;
  /** What the server heard in an audio file, once `ready` (TER-1036); absent for other kinds and older servers. */
  transcript?: string | null;
  created_at: string;
}

/** `error_code` set means the answer did not finish, and which of the ten ways it did not. */
export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  text: string;
  error_code: ChatErrorCode | null;
  /** A usage limit or an account that took over (TER-588); absent when there is none. */
  notice?: ChatNotice;
  created_at: string;
  /** The files sent with a user message; absent when none. */
  attachments?: ChatAttachment[];
  /** What this message answers (TER-447); absent when it is not a reply. */
  reply_to?: ChatReplyRef;
}

/** The thread's cards a message can answer instead of a message (TER-849). */
export type ReplyCardKind = 'action' | 'tab_question';

/** What a message answers (TER-447): a snapshot taken when it was sent; `id` is null once the original
 *  was deleted, and on a reply to a card (TER-849), which `card` names. */
export interface ChatReplyRef {
  id: string | null;
  role: 'user' | 'assistant';
  excerpt: string;
  card?: { kind: ReplyCardKind; id: string };
}

/** All the chat's host line ever needs of a machine; the payload carries whole `Machine` rows. */
export type ChatHostMachine = Pick<Machine, 'id' | 'name'>;

/** All the host picker needs of a Claude account of the host machine: which one, and what to call it. */
export type ChatHostAiAccount = Pick<AiAccount, 'id' | 'label'>;

/**
 * Which Claude login on the host runs the conversation. `lost` is an account the user chose that this
 * host cannot use (deleted, left on another machine by a host change, or not a Claude login): the run
 * degrades to the machine's default login, which is the right thing to run and the wrong thing to do
 * without saying so.
 */
/** `via: 'project'` (TER-589): the project's setup chose this account for the project chat, not the person. */
export type ChatHostAccount =
  | {
      kind: 'chosen';
      id: string;
      label: string;
      via?: 'project';
      /** TER-1144, project chats: picked for this conversation, on the project's concierge machine, or the project's order. */
      source?: 'conversation' | 'machine' | 'auto';
      /** TER-1144: the project's concierge machine when one is set. */
      chat_machine?: { id: string; name: string } | null;
    }
  | { kind: 'default' }
  | { kind: 'lost' };

/**
 * `GET /api/chat`'s `host`: which machine and account run this conversation — the "terminal geral" of
 * the spec — or why none can. The server resolves it (`resolveHost`); `ChatHost` renders it and
 * nothing re-derives any part of it in the browser.
 */
export type ChatHostState =
  /**
   * `sessionAtStake` on a host that *can* run: this conversation already ran, and the machine holding
   * that CLI session is not the one about to answer — the only candidate left was picked for the person
   * (their other machine was unenrolled), so the transcript stays and the model's memory starts over.
   * The screen says that once, because nothing else will: the failed resume and the fresh session are
   * both invisible from the browser.
   */
  /**
   * `model` is what the run passes as `--model` (null = the CLI's default), `modelSteered` that
   * "Modelos do concierge" chose it instead of the project's or the CLI's (TER-1145), and `lastModel`
   * the model the CLI last said this conversation ran on. All three absent from an older server.
   */
  | { kind: 'ready'; machine: ChatHostMachine; configDir: string | null; account: ChatHostAccount; sessionAtStake: boolean; model?: string | null; modelSteered?: boolean; lastModel?: string | null }
  | { kind: 'no_machine' }
  /**
   * `sessionAtStake` is the server's answer to "is there a model memory to lose here": true when the
   * conversation already ran and the machine holding that CLI session is no longer the chosen one
   * (unenrolled, or never stored while there was only one machine). Picking any other machine starts
   * the session over, so that — and only that — is warned about before the pick.
   */
  | { kind: 'not_chosen'; machines: ChatHostMachine[]; sessionAtStake: boolean }
  | { kind: 'offline'; machine: ChatHostMachine }
  /** `version` is empty when the agent never said which one it is: the sentence then drops it. */
  | { kind: 'agent_too_old'; machine: ChatHostMachine; version: string };

export type ChatActionClass = 'read' | 'write' | 'irreversible';
export type ChatActionStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'executed' | 'failed';

/** "Permitir sempre nesta pasta" (TER-1086): share_file from `folder` of that machine, until revoked. */
export interface ChatFileGrant {
  id: string;
  machine_id: string;
  machine_name: string;
  folder: string;
  created_at: string;
}

/**
 * A pending card's decision word, sent to `POST /api/chat/actions/:id/decision`: `approve`/`deny` decide
 * this one call; `approve_tab`/`approve_project` are the narrow standing grants (agent text on one tab /
 * board tools on one project); `approve_tab_terminal`/`approve_project_all` are the wider ones (keys and
 * shell typing on one tab / everything above plus that on every tab of the project) — spec 2026-09-27 §6.
 * `approve_project_always` is "Liberar sem prazo": this card's kind of action on its project, with no
 * expiry, until revoked (spec 2026-09-28 TER-386). `approve_folder_always` is "Permitir sempre nesta pasta":
 * share_file from the card's folder of that machine, until revoked (TER-1086).
 */
export type ChatDecisionWord = 'approve' | 'deny' | 'approve_tab' | 'approve_project' | 'approve_tab_terminal' | 'approve_project_all' | 'approve_project_always' | 'approve_command' | 'approve_command_prefix' | 'approve_folder_always';

/**
 * A write the concierge proposed on a gated token, as the server enriches it: `summary` is the
 * server-composed pt-BR sentence ("digitar `npm test` na aba Terminal 2 do projeto reactivando, no
 * macbook m3") — never a tool name and three ids. Never render it as HTML: it can carry a command a
 * model read off a real terminal screen.
 */
export interface ChatAction {
  id: string;
  tool: string;
  args: unknown;
  class: ChatActionClass;
  status: ChatActionStatus;
  machine_id: string | null;
  project_id: string | null;
  tab_id: string | null;
  summary: string;
  created_at: string;
  /** The grant this run happened under ("aba confiada"), if the server ran it without asking. */
  grant_id?: string | null;
  /** The subagent (spec 2026-09-26 §4) whose turn proposed this action; null for the top-level run. */
  subagent?: { id: string; description: string } | null;
  /** Why a `failed` row failed (`TAB_GONE`, `WAITING_PERMISSION`, `PROMPT_CHANGED`…); absent from an older server. */
  error_code?: string | null;
  /** When the card was last brought back to the end of the chat (TER-477): the thread orders it by
   * `surfaced_at ?? created_at`. Absent from an older server. */
  surfaced_at?: string | null;
  /** A send the concierge made on a precedent from memory (TER-641); null when it cited none, absent
   * from an older server. Shown as "Decisão automática" only when the call ran without a click. */
  auto_decision?: AutoDecision | null;
  /** TER-1081: what a pending run_command card offers to allow for good — the command and its prefix as
   * text; absent when no rule could cover it (or from an older server). */
  command_rule?: { exact: string; prefix: string | null };
  /** TER-1153: a pending card whose project, tab or card no longer exists for this user: only
   * Autorizar/Recusar, no "sempre"/"liberar" buttons. Absent otherwise (and from an older server). */
  target_gone?: true;
}

/**
 * A command run_command may type without a card (TER-1081): `GET /api/chat/command-rules`, the
 * `command_rules` of `GET /api/chat` and the `command_rule` of a decision. `pattern` is the command (or
 * its first words, for a prefix) as it reads in a shell; `project_id` null = every project, empty
 * `machine_ids` = every machine.
 */
export interface ChatCommandRule {
  id: string;
  pattern: string;
  match: 'exact' | 'prefix';
  project_id: string | null;
  project_name: string | null;
  machine_ids: string[];
  machine_names: string[];
  source_action_id: string | null;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  state: 'active' | 'revoked' | 'expired';
}

/** Mirrors the server's `AutoDecisionView` (auto-decision-view.ts, TER-641): what the concierge sent a
 * tab on its own from memory. A `decision:` ref of the person's own carries its recorded question and
 * answer; any other ref (a card, a note, a decision forgotten since) only `ref`. */
export interface AutoDecision {
  reason: string | null;
  sources: { ref: string; question: string | null; answer: string | null }[];
  /** `'automation'` on a question card answered by automatic board work, `'automation_permission'` on a
   *  permission it allowed by the project's rules (TER-974), `'auto_mode_permission'` on a manual tab's auto
   *  mode dialog the server allowed under the hard lock (TER-1210): the reason is shown translated. */
  by?: TabQuestionAutoAnswer['by'] | 'automation_permission' | 'auto_mode_permission';
  /** TER-642, on a question card answered from memory: the similarity that decided it and the person's
   *  thresholds at that moment. Absent from an older server and on an action card. */
  score?: number;
  thresholds?: AutoThresholdPair;
}

/** Mirrors the server's `SubagentStatus` (apps/server/src/chat/stream.ts). */
export type SubagentStatus = 'running' | 'stopping' | 'completed' | 'failed' | 'stopped' | 'interrupted';

/** What the panel and the card need about one subagent — never its prompt or its turns' text
 * (spec 2026-09-26 §7). Mirrors the server's `SubagentView` (apps/server/src/chat/subagent-view.ts). */
export interface SubagentView {
  id: string;
  description: string;
  subagent_type: string | null;
  status: SubagentStatus;
  started_at: string;
  ended_at: string | null;
}

/**
 * One watch the concierge keeps for the chat (TER-1099, "me avise quando…"), as `GET /api/chat` and the
 * `watches` event send it. `kind` and `events` are plain strings: a value a newer server adds must still
 * render. `label` is the target's own name and `note` the concierge's: data, never translated.
 */
export interface ChatWatch {
  id: string;
  kind: string;
  target_id: string | null;
  label: string;
  events: string[];
  recurring: boolean;
  note: string;
  created_at: string;
  expires_at: string;
  fire_count: number;
  /** TER-1100, reminders (`kind` "reminder") only: when it is due next, and every how many minutes it
   *  repeats. Null or absent otherwise (an older server leaves them out). */
  next_at?: string | null;
  every_minutes?: number | null;
  /** TER-1115: the concierge's line for the person (`note` comes blank: it is the concierge's own); what
   *  already happened (the last event and when); a watched tab's state now. Absent from an older server. */
  summary?: string | null;
  last_event?: string | null;
  last_fired_at?: string | null;
  target_state?: string | null;
  /** TER-1141: when the person last asked the concierge for its status. Absent from an older server. */
  last_pinged_at?: string | null;
}

/**
 * A "Permitir sempre nesta aba" grant, as the server enriches it: `tab_name` is the tab's name at
 * read time, or null once the tab is gone — the card and the strip still name it plainly either way.
 */
export interface ChatGrant {
  id: string;
  tab_id: string;
  tool: string;
  source_action_id: string | null;
  created_at: string;
  expires_at: string;
  tab_name: string | null;
}

/**
 * A "Permitir sempre neste projeto" grant, as the server enriches it: it trusts the whole board of one
 * project rather than a single tab. `project_name` is null once the project is gone. `scope` is `'all'`
 * for "Liberar tudo neste projeto" (the board tools plus the terminal level on every tab of the
 * project); `'board'` (or absent, from an older server) is the narrower board-only grant.
 */
export interface ChatProjectGrant {
  id: string;
  project_id: string;
  project_name: string | null;
  source_action_id: string | null;
  created_at: string;
  expires_at: string;
  scope?: 'board' | 'all';
}

/** What a standing grant ("Liberar sem prazo") trusts on its project; mirrors the server's `StandingKind`. */
export type ChatStandingKind = 'open_tab' | 'close_tab' | 'start_agent' | 'board' | 'terminal';

/**
 * A "Liberar sem prazo" grant (spec 2026-09-28 TER-386): one user, one project, one kind of action,
 * no expiry — it lasts until revoked and is not bound to the conversation that created it.
 * `project_name` is null once the project is gone.
 */
export interface ChatStandingGrant {
  id: string;
  project_id: string;
  project_name: string | null;
  kind: ChatStandingKind;
  source_action_id: string | null;
  created_at: string;
}

/** How a listed grant stands: in force, run out, revoked by someone, or ended by "Nova conversa". */
export type ChatGrantState = 'active' | 'expired' | 'revoked' | 'ended';

/**
 * A row of "Permissões do chat" (`GET /api/chat/grants?kinds=all_standing`): a trusted tab, a trusted
 * project or a standing grant, told apart by `kind`. `tab_id`/`tool`/`tab_name` are set only for
 * `kind === 'tab'`; `project_id`/`project_name` are set for all three (a tab grant always belongs to a
 * project too). A standing row has no expiry and no conversation, and is only `active` or `revoked`.
 */
/** A default allowance of the chat (TER-627): something it does without asking unless restricted. The
 *  label is server-worded. */
export interface ChatDefault {
  kind: 'open_tab' | 'start_agent' | 'link_tab_task' | 'board' | 'terminal' | 'close_tab' | 'read_commands';
  label: string;
  allowed: boolean;
}

/** TER-1164 (flag chat_open_permissions): something the chat must not do on its own. */
export type ChatBlockKind = 'open_tab' | 'close_tab' | 'start_agent' | 'board' | 'link_tab_task' | 'terminal' | 'run_command' | 'share_file' | 'machines' | 'tickets' | 'automation';
/** One hourly quota of the open model (TER-1215): what is in force, the default and the server's ceiling. */
export interface ChatOpenQuota {
  kind: ChatBlockKind;
  /** pt-BR, from the server; the screen shows its own translated label. */
  label: string;
  per_hour: number;
  default_per_hour: number;
  max_per_hour: number;
  /** The person set it (even to the default's value). */
  custom: boolean;
}
export interface ChatBlock {
  /** `restriction:<default kind>` for a default the person unchecked before the open model. */
  id: string;
  kind: ChatBlockKind;
  project_id: string | null;
  project_name: string | null;
  /** run_command only: the commands that start with these words; empty = every command. */
  words: string[];
  effect: 'ask' | 'never';
  source: 'block' | 'restriction';
  created_at: string | null;
}

export interface ChatGrantListItem {
  kind: 'tab' | 'project' | 'standing';
  /** The standing grant's kind; null for a tab or project row. */
  standing_kind: ChatStandingKind | null;
  id: string;
  tab_id: string | null;
  tool: string | null;
  /** The tab's name at read time; null once the tab is gone, or for a `project` row. */
  tab_name: string | null;
  source_action_id: string | null;
  created_at: string;
  /** Null only on a standing row. */
  expires_at: string | null;
  project_id: string | null;
  project_name: string | null;
  /** `'board'`/`'all'` for a project row (`null`/absent from an older server means `'board'`); always
   * `null` for a tab row. */
  scope?: 'board' | 'all' | null;
  /** Null on a standing row (not bound to a conversation). */
  conversation_id: string | null;
  /** Null = the account-wide chat. */
  conversation_project_name: string | null;
  conversation_archived: boolean;
  state: ChatGrantState;
  ended_at: string | null;
}

/** One option of a tab's question; `recommended` came out of Claude Code's own "(Recommended)". */
export interface TabQuestionOption {
  label: string;
  description: string;
  recommended: boolean;
}
export interface TabQuestionItem {
  question: string;
  header: string;
  multi_select: boolean;
  options: TabQuestionOption[];
}
export type TabQuestionStatus = 'open' | 'answered' | 'answered_in_tab' | 'expired' | 'failed';
/** One entry per question: option indexes (0-based), or the typed text. */
export interface ChoiceAnswer {
  answers: { selected: number[]; text?: string }[];
}
export interface PermissionAnswer {
  allow: boolean;
  text?: string;
  /** An option of the dialog on screen (TER-995), by number and text; the server adds `summary` once answered. */
  option?: { number: number; label: string; summary?: string };
}
/** An option of the permission dialog a tab shows, read off its screen with the excerpt (TER-995). */
export interface PermissionOption {
  number: number;
  label: string;
  /** `label` shortened for a button. */
  summary: string;
  /** False for the option that rejects ("No…"). */
  allow: boolean;
  /** "Don't ask again", "always allow", "auto mode": the option that keeps the question from coming back. */
  highlight: boolean;
}
export interface TabQuestionScreen {
  text: string;
  /** Absent from an older server; empty when the dialog on screen is not this card's. */
  options?: PermissionOption[];
}
export type TabQuestionAnswer = ChoiceAnswer | PermissionAnswer;

/** One past decision offered as a pre-selected answer to a similar new question (spec 2026-09-26 chat
 * decision memory §4.2/§5.1). `selected` is already expressed in the *new* question's own option
 * indexes (the mapping is done server-side); `text` is set instead for a free-text past answer. */
export interface TabQuestionSuggestionItem {
  question_index: number;
  /** `""` on a concierge suggestion that cited no decision (spec 2026-09-26 concierge memory §3.2), and
   *  on one backed by a concierge note instead of a past decision (TER-642: `sources` is `['note:<id>']`). */
  decision_id: string;
  similarity: number;
  selected: number[];
  text?: string;
  source: { question: string; project_name: string | null; answered_at: string };
  /** Set on a concierge call to `answer_tab_question` (mode "suggest"): its own line and reason replace
   *  the TER-57 "Sugestão da memória" one. Absent = the ordinary past-decision suggestion. */
  by?: 'concierge';
  reason?: string;
  /** The concierge's cited refs, `"kind:id"` each (spec 2026-09-26 concierge memory §5.4); never rendered. */
  sources?: string[];
  /** TER-1318: the precedent is another project's — it pre-selects but does not hold on this card.
   *  "Vale para todos os projetos" (TER-1319) promotes it to the owner profile. */
  other_project?: boolean;
}
export interface TabQuestionSuggestion {
  items: TabQuestionSuggestionItem[];
}

/** The similarity thresholds of an automatic answer (TER-642), cosine 0.5–1: from `high` it is sent at
 * once, from `low` suggested and sent when its countdown runs out, below `low` nothing. */
export interface AutoThresholdPair {
  high: number;
  low: number;
}
/** Mirrors the server's `AutoThresholdsView`: the thresholds in force for this person, where they come
 * from (`manual`: pinned by hand; `calibrated`: from their own answers; `default`: too little history),
 * the defaults, how many of their answers calibration has seen and how many it needs. */
export interface AutoThresholds extends AutoThresholdPair {
  source: 'manual' | 'calibrated' | 'default';
  defaults: AutoThresholdPair;
  samples: number;
  min_samples: number;
  calibrated_at: string | null;
}

/** A countdown that sends `answer` by itself at `due_at` unless the person cancels it (spec 2026-09-26
 * concierge memory §6). `by: 'memory'` is a near-verbatim repeat, `'concierge'` the concierge's call,
 * `'automation'` the option the agent recommended in a tab with an automatic run (agentic board D18). */
export interface TabQuestionAutoAnswer {
  answer: ChoiceAnswer;
  by: 'memory' | 'concierge' | 'automation';
  reason: string;
  sources: { kind: string; id: string }[];
  due_at: string;
  status: 'scheduled' | 'cancelled' | 'sent' | 'failed';
  error_code?: string;
  decided_by?: string;
  claimed_at?: string;
  // TER-642, all absent from an older server. `score`/`thresholds`/`band` say what led to an answer
  // backed by memory (`band` 'high': sent at once, no real countdown; 'mid': after the countdown).
  // `focus`: the countdown only runs while termhub is in focus; `paused` with `remaining_ms` left while
  // it is not — `due_at` then means nothing until the server republishes the card with a fresh one.
  score?: number;
  thresholds?: AutoThresholdPair;
  band?: 'high' | 'mid';
  focus?: boolean;
  paused?: boolean;
  remaining_ms?: number;
}

interface TabQuestionBase {
  id: string;
  tab_id: string;
  /** The tab's name at read time; null once the tab is gone. */
  tab_name: string | null;
  status: TabQuestionStatus;
  error_code: string | null;
  created_at: string;
  /** When the card was last brought back to the end of the chat (TER-477); absent from an older server. */
  surfaced_at?: string | null;
  answered_at: string | null;
  closed_at: string | null;
  /** Only while the card is `open`; absent from a server that predates it, so treat undefined as null. */
  suggestion?: TabQuestionSuggestion | null;
  /** The countdown while the card is open (or once sent/failed); absent from an older server. */
  auto_answer?: TabQuestionAutoAnswer | null;
  /** `'auto'` when the countdown sent the answer; absent from an older server. */
  answered_via?: 'card' | 'auto' | null;
  /** "Decisão automática" (TER-641): set while the countdown runs, or on a card it answered. */
  auto_decision?: AutoDecision | null;
}
export type TabQuestionChoice = TabQuestionBase & { kind: 'choice'; payload: { questions: TabQuestionItem[]; agent?: 'codex' }; answer: ChoiceAnswer | null };
export type TabQuestionPermission = TabQuestionBase & { kind: 'permission'; payload: { tool_name: string; agent?: 'codex'; question?: string; hint?: string }; answer: PermissionAnswer | null };
/**
 * A question an agent in a tab asked (spec 2026-09-25): shown as a card in the project's chat and
 * answered from there. Plain text only — never render any of it as HTML: it is what an agent wrote.
 */
export type TabQuestion = TabQuestionChoice | TabQuestionPermission;

/** "Memória do chat" (spec 2026-09-26 §4.6/§5.2): one remembered decision, as the list shows it — never
 * the embedding, the owning user, the conversation or the tab question it came from. */
export interface ChatDecisionOption {
  label: string;
  description: string;
}
export interface ChatDecisionAnswer {
  labels: string[];
  text?: string;
}
export interface ChatDecision {
  id: string;
  project_id: string | null;
  project_name: string | null;
  header: string;
  question: string;
  options: ChatDecisionOption[];
  multi_select: boolean;
  answer: ChatDecisionAnswer;
  suggested_count: number;
  accepted_count: number;
  created_at: string;
  status: MemoryStatus;
  expires_at: string | null;
  superseded_by: MemorySuperseder | null;
}
/** Where a decision or a concierge note stands on the Memória screen (TER-1013): vigente, desatualizada,
 * errada or substituída por outro item. Anything but `current` is out of the default memory search and
 * never a precedent. */
export type MemoryStatus = 'current' | 'outdated' | 'wrong' | 'superseded';
/** The item that replaces a `superseded` one (`null` when it was forgotten since). */
export interface MemorySuperseder {
  ref: string;
  title: string;
}
/** One candidate of the "Substituída por…" picker (`GET /chat/memory/replacements`). */
export interface MemoryReplacement {
  ref: string;
  kind: 'decision' | 'note';
  title: string;
  detail: string;
  project_name: string | null;
  created_at: string;
}
/** `GET /chat/memory`: the suggestion switch, "Responder sozinho quando houver precedente" (spec D8),
 * whether embeddings are configured on this server at all (`available: false` hides both switches
 * rather than offering ones that can never do anything), how many decisions are remembered, and how
 * many concierge notes (spec D12) there are. */
export interface ChatMemory {
  enabled: boolean;
  autodecide: boolean;
  /** "Responder perguntas do Codex pelo chat": off by default; independent of embeddings. */
  codex_replies: boolean;
  /** "Contar ao chat de onde estou falando" (TER-1088): on by default. Absent from an older server. */
  client_context?: boolean;
  /** "Usar o que já decidi em outros projetos" (TER-1169): on by default. Absent from an older server. */
  cross_project?: boolean;
  /** The context meter's limit in tokens (TER-1038); null = the model's window. Absent from an older server. */
  context_limit?: number | null;
  /** "Modelos do concierge" (TER-1145): the Claude families the concierge never runs on; empty = none.
   *  Absent from an older server. */
  blocked_models?: string[];
  available: boolean;
  count: number;
  notes: number;
  /** TER-642; all three absent from an older server. `auto_delay_seconds` is the countdown of a
   *  suggested answer, `focus_beat_seconds` how often a screen in focus says so (`POST /chat/focus`). */
  auto_thresholds?: AutoThresholds;
  auto_delay_seconds?: number;
  focus_beat_seconds?: number;
}

/** "Anotações do concierge" (spec D12/§8): one `record_decision` note, as the list shows it —
 * `question` is the note's title; `decision`/`reason` are parsed server-side out of the stored text's
 * `Decisão:`/`Motivo:` lines. */
export interface ConciergeNote {
  id: string;
  project_id: string | null;
  project_name: string | null;
  question: string;
  decision: string;
  reason: string;
  /** TER-1319: `user` = holds in every project (the owner profile), else `project` or `conversation`.
   *  A plain string so a value a newer server adds never breaks; absent from an older server. */
  scope?: string;
  created_at: string;
  status: MemoryStatus;
  expires_at: string | null;
  superseded_by: MemorySuperseder | null;
}

/** "Lições" (spec 2026-09-27 failure lessons §6/§8): one `lesson` item (chunk 0), as the "Lições"
 * list (and the verify/unverify routes, which answer the same shape) show it — never the embedding,
 * the owning user, `source_id` or the raw `meta`. `project` is `null` for an orphaned project; `path`,
 * `tab_id`, `card` and `pr` are `null` when the lesson (or its origin) has none. */
export interface LessonItem {
  id: string;
  project: { id: string; name: string } | null;
  title: string;
  excerpt: string;
  /** An ai-memory lesson answers `file` here (for older app builds); `ai_memory` tells it apart. */
  origin: 'file' | 'note';
  path: string | null;
  /** TER-1021: a deliberate ai-memory page read from a machine (`path` is then relative to its wiki). */
  ai_memory?: { machine_name: string | null; kind: string | null } | null;
  tab_id: string | null;
  card: string | null;
  pr: string | null;
  evidence: 'observed' | 'fixed' | 'confirmed';
  verified: boolean;
  verified_at: string | null;
  created_at: string;
}

/** "Regras vigentes" (TER-1010): an approved rule, or a proposal waiting for the person. `project` null =
 * a rule at the user level. A `policy` row widens the automatic-work Setup of `policy.projects`, only
 * through the `set_automation_policy` cards it asks once approved (`awaiting_confirmation` meanwhile). */
export interface MemoryRule {
  id: string;
  kind: 'rule' | 'policy';
  status: 'proposed' | 'awaiting_confirmation' | 'approved' | 'rejected';
  project: { id: string; name: string } | null;
  text: string;
  policy: {
    autonomy: 'pr' | 'merge' | 'deploy' | 'release' | null;
    max_parallel: number | null;
    projects: { id: string; name: string; applied: boolean }[];
  } | null;
  sources: { ref: string; title: string; statement: string; project_name: string | null }[];
  created_at: string;
  decided_at: string | null;
}

export type TabSuggestionStatus = TabQuestionStatus | 'dismissed';
/**
 * Claude Code's dimmed next prompt in a tab (spec 2026-09-25 tab suggestions §6.4): a card with the text
 * editable, Enviar / Dispensar. `answer.text` is what was sent. Plain text only — never render it as HTML.
 */
export interface TabSuggestion {
  id: string;
  tab_id: string;
  /** The tab's name at read time; null once the tab is gone. */
  tab_name: string | null;
  kind: 'suggestion';
  /** `context`: the agent's message the suggestion answers (TER-96); null or absent when there is none. */
  /** `exited` (TER-643): the tab's agent exited without finishing its turn, `text` is the line that resumes it and
   *  `last_at` the tab's last state change before that. */
  payload: { text: string; context?: string | null; agent?: 'codex'; exited?: boolean; last_at?: string | null };
  status: TabSuggestionStatus;
  answer: { text: string } | null;
  error_code: string | null;
  created_at: string;
  /** When the card was last brought back to the end of the chat (TER-477); absent from an older server. */
  surfaced_at?: string | null;
  answered_at: string | null;
  closed_at: string | null;
}

/**
 * Pushed over /ws/chat for the signed-in user only; carries no history. The socket is per user, not
 * per conversation — it carries the account-wide chat and every project chat together — so every
 * member gains `conversation_id`, which is what a reader (`ChatPanel`) filters live events by.
 * Optional, not required: an older server that predates project chats never sends it, and every event
 * without one is treated as belonging to whichever conversation is open.
 */
export type ChatEvent =
  | { type: 'message'; message: ChatMessage; conversation_id?: string }
  | { type: 'delta'; message_id: string; delta: string; conversation_id?: string }
  | { type: 'action'; message_id: string; tool: string; tool_use_id: string; args: unknown; conversation_id?: string }
  | { type: 'action_result'; message_id: string; tool_use_id: string; ok: boolean; conversation_id?: string }
  /** the server retried the run on a fresh CLI session: drop whatever streamed for this message so far */
  | { type: 'reset'; message_id: string; conversation_id?: string }
  /** An answer row is open: a process has its turn, or the queue holds it. Sent again when a queued row is taken. */
  | { type: 'run_started'; message_id: string; conversation_id?: string }
  /** A run ended. With no `message_id` it could not even be attempted, and its answer row is gone. */
  | { type: 'run_finished'; message_id: string | null; ok: boolean; error_code: string | null; conversation_id?: string }
  /** An answer row was deleted on the server: drop it. */
  | { type: 'message_removed'; message_id: string; conversation_id?: string }
  /** A new pending action to show a card for, enriched exactly like `GET /api/chat`'s `actions` —
   * never resolve a name from this event, the server already did it. For an id already on screen,
   * `resurfaced: true` with a new `surfaced_at` is that card brought back to the end of the chat. */
  | ({ type: 'confirmation'; action_id: string; conversation_id?: string; resurfaced?: true } & Omit<ChatAction, 'id' | 'status'>)
  /** Someone answered a pending action (possibly in another tab): update the card by its id. */
  | { type: 'decision'; action_id: string; status: 'approved' | 'denied'; conversation_id?: string }
  /** The gate ran an action, or it failed or expired (TER-477): update the card's status by its id. */
  | { type: 'action_status'; user_id?: string; action_id: string; status: 'executed' | 'failed' | 'expired'; error_code: string | null; conversation_id?: string }
  /** A new (or renewed) trusted-tab grant, e.g. from "Permitir sempre nesta aba" in another tab. */
  | { type: 'grant'; grant: ChatGrant; conversation_id?: string }
  /** A grant was revoked (by this or another tab, or because it expired and a reset ended it). */
  | { type: 'grant_revoked'; grant_id: string; conversation_id?: string }
  /** A new (or renewed) "Permitir sempre neste projeto" grant, e.g. from "Permitir sempre neste projeto" in another tab. */
  | { type: 'project_grant'; grant: ChatProjectGrant; conversation_id?: string }
  /** A project grant was revoked (by this or another tab, or because it expired and a reset ended it). */
  | { type: 'project_grant_revoked'; grant_id: string; conversation_id?: string }
  /** A new (or renewed) "Liberar sem prazo" grant; `conversation_id` is where it was granted. */
  | { type: 'standing_grant'; grant: ChatStandingGrant; conversation_id?: string }
  /** A standing grant was revoked. Tagged with the conversation that created it, but it applies to
   * every panel that shows it: a standing grant is not bound to a conversation. */
  | { type: 'standing_grant_revoked'; grant_id: string; conversation_id?: string }
  /** An action the server ran straight away under a trusted tab or a trusted project, with no confirmation card first. */
  | { type: 'granted_action'; action: ChatAction; conversation_id?: string }
  /** A tab asked something, the chat answered it (or failed to), or it left the tab's screen: the whole card each time. */
  | { type: 'tab_question' | 'tab_question_answered' | 'tab_question_closed'; question: TabQuestion; conversation_id?: string; resurfaced?: true }
  /** A tab shows a suggestion, or it was sent, dismissed or left the screen: the whole card each time. */
  | { type: 'tab_suggestion' | 'tab_suggestion_closed'; suggestion: TabSuggestion; conversation_id?: string }
  /** A project tab stuck on a usage limit (TER-589): the card, or its closing. */
  | { type: 'tab_limit' | 'tab_limit_closed'; notice: TabLimit; conversation_id?: string }
  /** An attachment finished extracting or failed: update the chip by its id. */
  | { type: 'attachment_status'; attachment: ChatAttachment; conversation_id?: string }
  /** A subagent of the conversation started, changed status or was interrupted (spec 2026-09-26
   * panel §5): update the panel row by its id, or prepend a new one. */
  | { type: 'subagent'; subagent: SubagentView; conversation_id?: string }
  /** "Cancelar" timed out with no confirmation that the CLI actually stopped it (spec 2026-09-26
   * panel §5.4): the row keeps whatever status it already had, this just says the click failed. */
  | { type: 'subagent_cancel_failed'; subagent_id: string; conversation_id?: string }
  /** How full the session is now, after an answer or a compaction (TER-315). */
  | { type: 'context'; tokens: number; window: number | null; compacted_at?: string | null; conversation_id?: string }
  /** The conversation's open watches changed (TER-1099): the whole list, which replaces the screen's. */
  | { type: 'watches'; watches: ChatWatch[]; conversation_id?: string }
  /** A notice of the concierge left as a push (TER-1101): shown as a browser notification while the page is in
   *  the background. `headline` is the concierge's one line; a click opens the conversation at `message_id`. */
  | { type: 'concierge_notice'; conversation_id: string; project_id: string | null; message_id: string | null; level: 'needs_you' | 'done'; headline: string; count: number }
  /** "Compactar": started, done (sizes before and after, when known) or failed (with its code). */
  | { type: 'compact'; state: 'started' | 'done' | 'failed'; tokens_before: number | null; tokens: number | null; error_code: string | null; conversation_id?: string };

/** `GET /chat/projects`: which project chats have anything going on, for a sidebar badge. */
export interface ProjectChatStatus {
  project_id: string;
  busy: boolean;
  pending_confirmations: number;
}

/** Cloud waitlist sign-up (GET /waitlist) */
/** A message from the contact form of the landing's /enterprise page (TER-1268). */
export interface ContactRequest {
  id: string;
  name: string;
  email: string;
  company: string;
  team_size: string;
  message: string;
  locale: string;
  source: string;
  /** when the notice e-mail went out; null = it was not sent */
  notified_at: string | null;
  created_at: string;
}

export interface WaitlistEntry {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone_country: string;
  phone_area: string;
  phone_number: string;
  phone: string;
  linkedin: string | null;
  github: string | null;
  locale: string;
  source: string;
  created_at: string;
  /** when the alpha invite was (last) sent from the Waitlist tab; null = not invited yet */
  invited_at: string | null;
}

/** One entry's outcome of POST /users/invite-from-waitlist. */
export type WaitlistInviteResult =
  | { id: string; error: string }
  | { id: string; user_id: string; existing: boolean; access: InviteResult['access']; mail: InviteResult['mail'] };

/** Settings → Aparelhos: a phone's pending enrolment request, awaiting approve/deny. */
export interface DeviceRequestView {
  id: string;
  device_name: string;
  model: string;
  platform: string;
  os_version: string;
  country: string | null;
  city: string | null;
  ip: string;
  /** already formatted as 'XXX-XXX' */
  verification_code: string;
  created_at: string;
  expires_at: string;
}

export type DeviceStatus = 'active' | 'revoked';

/** An enrolled phone as Settings → Aparelhos shows it. */
export interface Device {
  id: string;
  user_id: string;
  name: string;
  platform: string;
  model: string;
  os_version: string;
  app_version: string;
  status: DeviceStatus;
  revoked_at: string | null;
  /** 'user' | 'admin' | 'pin_bruteforce' | 'review' | null */
  revoked_reason: string | null;
  pin_locked_until: string | null;
  last_seen_at: string | null;
  created_at: string;
  /** Set once the phone turned notifications on; only its presence matters here. */
  push_token?: string | null;
}

/** Which real push a test push imitates (TER-913). */
export type PushTestKind = 'confirmation' | 'tab_question' | 'reply' | 'device_request';

/** POST /devices/:id/test-push: `ticket` is null for a delayed send (its outcome lands in the trail). */
export interface PushTestResult {
  scheduled_for: string;
  ticket: { status: 'ok' } | { status: 'error'; error: string } | null;
}

/** One row of the device trail (GET /devices/events), already carrying its pt-BR sentence. */
export interface DeviceEventView {
  id: string;
  kind: string;
  text: string;
  created_at: string;
}

/** GET /devices/summary: feeds the global banner without listing every request/device. */
export interface DevicesSummary {
  pending_requests: number;
  active_devices: number;
}

export type ApiTokenScope = 'read' | 'tasks' | 'terminals' | 'memory' | 'runs';

/** Personal API token as the server lists it (never the secret). */
/** One web session of the signed-in person (GET /auth/sessions). */
export interface WebSession {
  id: string;
  created_at: string;
  last_used_at: string;
  expires_at: string;
  ip: string | null;
  user_agent: string | null;
  /** the session of this very browser */
  current: boolean;
}

/** Where a token came from (TER-1191): made by the person, or minted by termhub itself (the chat, an agent tab, an automatic run). */
export type ApiTokenOrigin = 'person' | 'concierge' | 'tab' | 'automation';

export interface ApiToken {
  id: string;
  user_id: string;
  name: string;
  scopes: ApiTokenScope[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
  origin: ApiTokenOrigin;
  /** The project and machine it acts for; the name is null once the row is gone (or is not the person's). */
  project_id: string | null;
  project_name: string | null;
  machine_id: string | null;
  machine_name: string | null;
}

/** Settings → Tokens de API's filters (TER-1191). `origin` is one origin, `system` or absent (all). Dates are ISO. */
export interface ApiTokenFilter {
  origin?: ApiTokenOrigin | 'system';
  status?: 'active' | 'expired' | 'revoked';
  project_id?: string;
  machine_id?: string;
  scope?: ApiTokenScope;
  created_from?: string;
  created_to?: string;
  used_from?: string;
  used_to?: string;
  q?: string;
}

export interface ApiTokensPage {
  tokens: ApiToken[];
  next: string | null;
  /** The person's live system tokens, and how many of them "Revogar inativos" would take. */
  system: { active: number; idle: number };
  retention: { system_days: number; person_revoked_days: number; idle_days: number };
}

export interface ApiTokenFacets {
  projects: { id: string; name: string | null }[];
  machines: { id: string; name: string | null }[];
}

/** One MCP call made with a token (TER-577): metadata only. Names are null once the row is gone. */
export interface ApiTokenEvent {
  id: string;
  tool: string;
  ok: boolean;
  error_code: string | null;
  duration_ms: number;
  machine_id: string | null;
  machine_name: string | null;
  project_id: string | null;
  project_name: string | null;
  tab_id: string | null;
  tab_name: string | null;
  attachment_id: string | null;
  created_at: string;
}

export type ApiRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/** A run of the personal runs API (TER-1176) as `GET /api/runs` answers it (server `runs/view.ts`). Never the prompt. */
export interface ApiRun {
  id: string;
  project_id: string;
  status: ApiRunStatus;
  provider: string | null;
  model: string | null;
  capabilities: string[];
  machine: { id: string; name: string | null } | null;
  account: string | null;
  workspace: { kind: 'project' | 'worktree'; path: string; branch: string | null } | null;
  result: string | null;
  usage: { input_tokens: number; output_tokens: number; cost_usd?: number } | null;
  error: { code: string; message: string | null } | null;
  timeout_s: number;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  events_url: string;
}

/** One row of the security trail (TER-577). `action` stays a plain string: one a newer server adds shows as is. */
export interface SecurityEvent {
  id: string;
  actor_id: string | null;
  actor_email: string | null;
  view_as_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_label: string | null;
  ip: string | null;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface SecurityEventFilter {
  /** an action (`auth.login`) or a group (`auth`) */
  action?: string;
  q?: string;
  /** ISO dates */
  from?: string;
  to?: string;
}

export interface SecurityEventsPage {
  events: SecurityEvent[];
  next: string | null;
  actions: string[];
  retention_days: number;
}

/** Create response: the only time the plain token is ever returned. */
export interface CreatedApiToken {
  api_token: ApiToken;
  token: string;
  mcp_url: string | null;
}

/** A previewed file (spec 2026-10-04 file preview): the body, or why there is none. `status` is a plain
 *  string on the way in: a reason a newer server adds shows as the generic line, not an error. */
export interface FilePreviewOk {
  status: 'ok';
  machine: { id: string; name: string };
  project_id: string | null;
  path: string;
  rel_path: string | null;
  name: string;
  size: number;
  mtime: string;
  content: string;
  github_url: string | null;
}
export interface FilePreviewRefused {
  status: Exclude<string, 'ok'>;
  machine: { id: string; name: string } | null;
  size?: number;
}
export type FilePreview = FilePreviewOk | FilePreviewRefused;

/** The automatic work's pause switch (`GET /api/automation/state`): the person's "Pausar tudo" and the projects paused on their own. */
export interface AutomationPauseState {
  paused_at: string | null;
  projects: Array<{ id: string; paused_at: string }>;
  /** the person has a project with automatic work on: otherwise the switch is hidden */
  has_automation: boolean;
  can_update: boolean;
}
/** A project's recent Markdown files (spec 2026-10-04 recent Markdown files, GET /api/file-recent). */
export type FileRecentGroup = 'specs' | 'plans' | 'lessons' | 'legal' | 'other';
export interface FileRecentItem {
  machine: { id: string; name: string };
  /** the file as the machine resolved it */
  path: string;
  /** relative to the project folder when the file is inside it, else null */
  rel_path: string | null;
  name: string;
  size: number;
  mtime: string;
  /** over the preview's size limit: listed, but it will not open */
  too_large: boolean;
  group: FileRecentGroup;
  /** named in an answer or an event of the project's tabs */
  cited: boolean;
}
/** `offline`, `outdated` or `unsupported`; read as a plain string, a newer server may add reasons. */
export interface FileRecentSkipped {
  machine: { id: string; name: string };
  reason: string;
}
export interface FileRecentResponse {
  items: FileRecentItem[];
  skipped: FileRecentSkipped[];
}

// --- A Claude Code tab read as a conversation (TER-1003; spec 2026-10-01 tab chat) --------------------
// The phone's contract (`packages/mobile-api/src/tab-chat.ts`), as the web reads it from `/api/tab-chat`
// and `/ws/tabs/:id/chat`. Nothing of it is stored: the server reads the session's transcript on the
// machine and relays it.

export type TabChatItem =
  | { kind: 'user'; id: string; at: string; text: string; images: number }
  | { kind: 'assistant'; id: string; at: string; text: string }
  | { kind: 'tool'; id: string; at: string; name: string; summary: string | null }
  | { kind: 'tool_result'; id: string; at: string; tool_id: string; error: boolean; preview: string | null }
  | { kind: 'command'; id: string; at: string; name: string; args: string | null }
  | { kind: 'command_output'; id: string; at: string; text: string }
  | { kind: 'notice'; id: string; at: string; notice: 'compacted' | 'interrupted' | 'truncated' };

/** `ready`, `no_session`, `unsupported_tool`, `unsupported_machine`, `agent_outdated`, `offline`, or one a newer server adds. */
export type TabChatAvailability = string;

export interface TabChatSummary {
  id: string;
  name: string;
  project: { id: string; key: string; name: string };
  machine: { id: string; name: string };
  /** `waiting_background` travels as `working` + `background`, `finished` as `idle` + `finished`. */
  state: 'working' | 'waiting_input' | 'waiting_permission' | 'idle' | 'error' | null;
  background: boolean;
  finished: boolean;
  /** TER-1046, absent from an older server: a blocked run (`idle`), an expired login (`error`), the trust dialog (`waiting_input`) */
  blocked?: boolean;
  auth_required?: boolean;
  trust_prompt?: boolean;
  state_at: string | null;
  needs_you: boolean;
  activity: string | null;
  activity_verb: string | null;
  availability: TabChatAvailability;
}

export interface TabChatPage {
  tab: TabChatSummary;
  session_id: string | null;
  items: TabChatItem[];
  /** opaque cursor of the previous page; null at the start of the session */
  before: string | null;
  /** opaque cursor the live socket follows from; null when there is no transcript to follow */
  live: string | null;
  mode: string | null;
  degraded: boolean;
  questions: TabQuestion[];
  suggestions: TabSuggestion[];
  /** Why there is no history (TER-1091): `no_hooks`, `not_reported`, `transcript_missing`, `new_session` or
   *  `no_agent` (TER-1094: a plain terminal, no AI CLI in front); null otherwise. The web shows `no_agent`. */
  empty_reason?: string | null;
}

/** One account "Iniciar sessão" can start a tab's agent with (TER-1094). `provider`: `claude` or `chatgpt` (Codex). */
export interface TabAgentChoice {
  account_id: string;
  label: string;
  provider: string;
  model: string | null;
}

/** `GET tab-chat/:id/agent`: the choices, and the account picked without asking (null = the person chooses). */
export interface TabAgentOptions {
  choices: TabAgentChoice[];
  suggested: string | null;
  /** the project's CLI (TER-1104), preselected when the person chooses; null or absent = the project names none */
  provider?: string | null;
}

/** `POST tab-chat/:id/agent`: where the agent started (this tab, or a new one of the same project and machine). */
export interface StartTabAgentResult {
  tab_id: string;
  new_tab: boolean;
  account: { id: string; label: string };
  provider: string;
  /** the model the CLI started with (TER-1104); null = the CLI's own default; absent from an older server */
  model?: string | null;
}

export type TabChatAction = 'interrupt' | 'cycle_mode' | 'clear' | 'compact';

/** Server to browser on `/ws/tabs/:id/chat`. `reset`: drop the items and fetch the first page again. */
export type TabChatFrame =
  | { type: 'hello'; protocol: number; server_time: string; availability: TabChatAvailability }
  | { type: 'items'; items: TabChatItem[]; live: string; mode: string | null }
  | { type: 'state'; tab: TabChatSummary }
  | { type: 'reset'; session_id: string | null }
  | { type: 'unavailable'; availability: TabChatAvailability };

/** TER-1101: the person's rules for the concierge's notices outside the chat (push and browser notifications). */
export interface ConciergePushSettings {
  needs_you: boolean;
  done: boolean;
  /** "HH:MM" on the person's clock; both set or both null. */
  quiet_start: string | null;
  quiet_end: string | null;
  /** Notices within this many minutes of a push leave as one; 0 = off. */
  group_minutes: number;
}

/** TER-1201: Configurações → WhatsApp, as `GET /api/whatsapp` answers it. The API key never comes back. */
export interface WhatsAppSettings {
  configured: boolean;
  server_url: string | null;
  instance: string | null;
  number: string | null;
  enabled: boolean;
  notify_needs_you: boolean;
  notify_done: boolean;
  /** TER-1228: the chat's send_whatsapp runs without a card to the own number / to groups and contacts. */
  send_own_without_card: boolean;
  send_others_without_card: boolean;
  has_api_key: boolean;
  last_sent_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
}

export interface WhatsAppSettingsInput {
  server_url: string;
  instance: string;
  number: string;
  /** Left out keeps the saved key. */
  api_key?: string;
  enabled: boolean;
  notify_needs_you: boolean;
  notify_done: boolean;
  send_own_without_card: boolean;
  send_others_without_card: boolean;
}

/** "Testar conexão" and "Enviar mensagem de teste". */
export type WhatsAppProbe = { ok: true; state?: string } | { ok: false; code: string; reason?: string };

/* ── Pipeline tab (TER-1344, flag `pipeline_monitor`) ───────────────────────────────────────── */

export type PipelineState = 'queued' | 'running' | 'success' | 'failure' | 'cancelled' | 'skipped' | 'neutral';
export type PipelineRunKind = 'ci' | 'deploy' | 'release';
export type PipelineRepoError = 'no_access' | 'auth' | 'not_found' | 'rate_limited' | 'http' | 'forbidden' | 'not_mergeable';

export interface PipelineRun {
  id: number;
  name: string;
  path: string;
  run_number: number;
  attempt: number;
  event: string;
  kind: PipelineRunKind;
  /** pr: a run of the PR's head; main: a run of its merge commit on the base branch */
  phase: 'pr' | 'main';
  state: PipelineState;
  head_sha: string;
  head_branch: string | null;
  created_at: string;
  started_at: string | null;
  duration_ms: number | null;
  url: string;
}

export interface PipelinePr {
  number: number;
  title: string;
  url: string;
  author: string | null;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  head_ref: string;
  head_sha: string;
  base_ref: string;
  merge_commit_sha: string | null;
  merged_at: string | null;
  updated_at: string;
  refs: string[];
  state_ci: PipelineState | null;
  running: boolean;
  runs: PipelineRun[];
}

export interface PipelineRepoInfo {
  repo: string;
  error: PipelineRepoError | null;
  reset_at: string | null;
}

export interface PipelineListResponse {
  repos: PipelineRepoInfo[];
  repo: string | null;
  prs: PipelinePr[];
  others: PipelineRun[];
  fetched_at: string | null;
  rate_limit_remaining: number | null;
}

export interface PipelineStep {
  number: number;
  name: string;
  state: PipelineState;
  duration_ms: number | null;
}

export interface PipelineJob {
  id: number;
  name: string;
  state: PipelineState;
  started_at: string | null;
  duration_ms: number | null;
  runner_name: string | null;
  url: string | null;
  steps: PipelineStep[];
}

export interface PipelineDetailRun extends PipelineRun {
  jobs: PipelineJob[];
  jobs_error: PipelineRepoError | null;
}

export interface PipelineDetailResponse {
  repo: string;
  pr: PipelinePr;
  runs: PipelineDetailRun[];
  fetched_at: string;
  rate_limit_remaining: number | null;
}
