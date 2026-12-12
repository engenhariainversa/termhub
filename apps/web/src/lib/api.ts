import { decisionBatches } from '@termhub/mobile-api/decision-batch';
import { currentLocale, i18n, type Locale } from '../i18n';
import type { AccessStatus, AutoThresholdPair, ApiToken, PushTestKind, PushTestResult, ApiTokenScope, ChatAction, ChatActionStatus, ChatAttachment, ChatCommandRule, ChatConversation, ChatDecision, ChatDecisionWord, ChatDefault, ChatFileGrant, ChatGrant, ChatGrantListItem, ChatWatch, ChatHostState, ChatMemory, ChatMessage, ChatProjectGrant, ChatStandingGrant, CityLink, ConciergeNote, CreatedApiToken, InviteResult, ViewAs, LessonItem, OfficeCity, PermissionAction, ProgressResponse, ProgressScope, PullRequestBadge, ResourcePermissions, Role, WaitlistEntry, ContactRequest, HardwareSnapshot, AiAccount, AiAccountUsage, AiLoginStart, AiLoginStatusRow, AiLoginSubmitResult, AiProvider, AuthConfig, ConnectionInfo, DashboardItem, FsListing, Integration, IntegrationProvider, Machine, MachineHooks, MachineType, MonitorItem, Note, Project, ProjectGroup, ProjectInput, ProjectMachineLink, ProjectChatStatus, ReplyCardKind, ProjectSetup, ProjectSetupData, ProjectAi, ProjectAiView, TabLimit, Simulator, SourceSync, Tab, TabEvent, TabKind, Task, TabQuestion, TabQuestionAnswer, TabSuggestion, Transcription, BoardData, ColumnCategory, MoveTarget, TaskColumn, TaskCreateInput, TaskPatchInput, UploadEntry, UploadMachineStatus, Ticket, User, WdaSetupState, WaitlistInviteResult, Device, DeviceEventView, DeviceRequestView, DevicesSummary, SubagentView, AccountDeletionStatus, FilePreview, AutomationQueueItem, AutomationUsage, AutomationPauseState, HealthItem, HealthWaitingCard } from './types';
import type { AutomationFeedEvent, ChatBlock, ChatBlockKind, ChatOpenQuota, FileRecentResponse, MachineNetworkInfo, NetworkCheck, WakeResult, StartTabAgentResult, TabAgentOptions, TabChatAction, TabChatPage, TabQuestionScreen } from './types';
import type { DataExportStatus, EffectiveRepo, ProjectRepoScan, ProjectReposView, WhatsAppProbe, WhatsAppSettings, WhatsAppSettingsInput } from './types';
import type { ApiRun, ApiTokenEvent, ApiTokenFacets, ApiTokenFilter, ApiTokensPage, SecurityEventFilter, SecurityEventsPage } from './types';
import type { FeatureFlagInfo, FeatureFlagKey, FeatureFlagOverride } from './types';
import type { SupportRules } from './types';
import type { PipelineDetailResponse, PipelineListResponse } from './types';
import type { MemoryReplacement, MemoryRule, MemoryStatus, AiMemoryState } from './types';
import type { LegalStatus } from './types';
import type { WebSession } from './types';
import type { ConciergePushSettings } from './types';
import type { Organization, OrgInviteResent, OrgMember, OrgMemberAdded, OrgOnboarding, OrgOnboardingStep, OrgProject, OrgRole, OrgWithoutAdmin, SupportAttachment, SupportDashboardTicket, SupportTicket } from './types';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public issues?: unknown,
  ) {
    super(message);
  }
}

export function readCookie(name: string): string | undefined {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : undefined;
}

function securityEventQuery(params: Record<string, string | undefined>): string {
  return new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
}

/** What the chat tells the concierge about this client (TER-1088): the web's version and the browser's
 *  time zone. The server reads the rest (device, network) from the request itself. */
function clientHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'x-termhub-client': `web/${__APP_VERSION__}` };
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) headers['x-termhub-time-zone'] = tz;
  } catch {
    // no Intl time zone: the server falls back to the one saved on the account
  }
  return headers;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  // the server answers errors (and anything it words) in the language on screen
  const headers: Record<string, string> = { accept: 'application/json', 'accept-language': currentLocale(), ...clientHeaders() };
  const raw = body instanceof Blob;
  if (raw) headers['content-type'] = body.type || 'application/octet-stream';
  else if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCookie('termhub_csrf');
    if (csrf) headers['x-csrf-token'] = csrf;
  }
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw errorFrom(res.status, data);
  return data as T;
}

function errorFrom(status: number, data: unknown): ApiError {
  const d = (data ?? {}) as { error?: string; code?: string; issues?: unknown };
  // A wrong password/code while re-authenticating is a 401 too, but the session is still fine.
  if (status === 401 && d.code !== 'REAUTH_FAILED') window.dispatchEvent(new CustomEvent('termhub:unauthorized'));
  // The account asked to be deleted (maybe from another device): the auth layer refetches /auth/me and shows the gate.
  if (status === 403 && d.code === 'ACCOUNT_PENDING_DELETION') window.dispatchEvent(new CustomEvent('termhub:pending-deletion'));
  return new ApiError(status, d.error ?? i18n.t('Erro {{status}}', { status }), d.code, d.issues);
}

/**
 * POST of a binary body with upload progress (fetch has none): used for dictation clips and chat
 * attachments, whose upload on a slow uplink is long enough to deserve a percentage. Same
 * cookies/CSRF/error shape as request(). `signal` aborts the request (the chip's ✕): the promise then
 * rejects with `ABORTED`, and an already-aborted signal never opens a request at all.
 */
function upload<T>(path: string, body: Blob, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError(0, i18n.t('Envio cancelado'), 'ABORTED'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.withCredentials = true;
    xhr.responseType = 'text';
    xhr.setRequestHeader('accept', 'application/json');
    xhr.setRequestHeader('accept-language', currentLocale());
    xhr.setRequestHeader('content-type', body.type || 'application/octet-stream');
    const csrf = readCookie('termhub_csrf');
    if (csrf) xhr.setRequestHeader('x-csrf-token', csrf);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) onProgress(ev.loaded / ev.total);
    };
    xhr.onerror = () => reject(new ApiError(0, i18n.t('Sem conexão com o servidor'), 'NETWORK'));
    xhr.onabort = () => reject(new ApiError(0, i18n.t('Envio cancelado'), 'ABORTED'));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(errorFrom(xhr.status, data));
    };
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });
}

export const api = {
  /** A file an agent wrote, read on its machine (spec 2026-10-04 file preview): by the project's machines, or by the person's. */
  filePreview: (q: { path: string; project_id?: string | null; machine_id?: string | null; tab_id?: string | null }) => {
    const p = new URLSearchParams({ path: q.path });
    if (q.project_id) p.set('project_id', q.project_id);
    if (q.machine_id) p.set('machine_id', q.machine_id);
    if (q.tab_id) p.set('tab_id', q.tab_id);
    return request<FilePreview>('GET', `/file-preview?${p}`);
  },
  /** A project's recent Markdown files on its machines (spec 2026-10-04 recent Markdown files). */
  fileRecent: (projectId: string) => request<FileRecentResponse>('GET', `/file-recent?${new URLSearchParams({ project_id: projectId })}`),
  auth: {
    config: () => request<AuthConfig>('GET', '/auth/config'),
    /** `legal` is absent on servers older than TER-742 */
    me: () => request<{ user: User; view_as: ViewAs; legal?: LegalStatus }>('GET', '/auth/me'),
    /** admin only: null = self, '*' = everything, or a user id */
    viewAs: (user_id: string | null) => request<{ view_as: ViewAs }>('POST', '/auth/view-as', { user_id }),
    login: (email: string, password: string) => request<{ user: User }>('POST', '/auth/login', { email, password }),
    sendCode: (email: string) => request<{ ok: true; ttl_minutes: number }>('POST', '/auth/code/send', { email }),
    verifyCode: (email: string, code: string) => request<{ user: User }>('POST', '/auth/code/verify', { email, code }),
    logout: () => request<{ ok: true }>('POST', '/auth/logout'),
    /** The signed-in person's live web sessions, most recently used first (Settings → Segurança). */
    sessions: () => request<{ sessions: WebSession[] }>('GET', '/auth/sessions'),
    /** `current: true` = it was this browser's session, now signed out. */
    revokeSession: (id: string) => request<{ ok: true; current: boolean }>('DELETE', `/auth/sessions/${encodeURIComponent(id)}`),
    revokeOtherSessions: () => request<{ revoked: number }>('POST', '/auth/sessions/revoke-others'),
    /** 403 WRONG_PASSWORD, 403 REAUTH_REQUIRED (first password, sign-in too old), 400 WEAK_PASSWORD, 429 LOCKED. */
    changePassword: (current_password: string | null, new_password: string) => request<{ ok: true; revoked: number }>('POST', '/auth/me/password', { current_password, new_password }),
    /** Claims the address of the user's public city. 400 NICKNAME_INVALID for a bad shape or a
     *  reserved word, 409 NICKNAME_TAKEN when somebody else already holds it, 409 NICKNAME_LOCKED
     *  when the account already has one (a claimed address is never changed). */
    setNickname: (nickname: string) => request<{ user: User }>('PATCH', '/auth/me/nickname', { nickname }),
    /** The language for this account (e-mails, push and the web on every browser); null = automatic. 204. */
    setLocale: (locale: Locale | null) => request<null>('PATCH', '/auth/me/locale', { locale }),
    /** The browser's IANA zone, for the automation's daily summary hour. 204. */
    setTimeZone: (time_zone: string) => request<null>('PATCH', '/auth/me/time-zone', { time_zone }),
    /** TER-1101: the concierge's notices — which levels push, quiet hours (on the browser's zone, sent along), grouping. */
    conciergePush: () => request<{ concierge: ConciergePushSettings }>('GET', '/auth/me/concierge-push'),
    setConciergePush: (concierge: ConciergePushSettings, time_zone?: string) => request<{ concierge: ConciergePushSettings }>('PUT', '/auth/me/concierge-push', { concierge, ...(time_zone ? { time_zone } : {}) }),
    /** The city address and its short link. May create the partner link on the way (the server rate-limits that). */
    cityLink: () => request<CityLink>('GET', '/auth/me/city-link'),
    /** 400 SHORT_LINK_INVALID, 400 SHORT_LINK_MISMATCH (the message says where the link really goes), 502 SHORT_LINK_UNREACHABLE */
    setCustomCityLink: (short_url: string) => request<CityLink>('PUT', '/auth/me/city-link', { short_url }),
    /** back to the partner link */
    clearCustomCityLink: () => request<CityLink>('DELETE', '/auth/me/city-link/custom'),
  },
  /** Acceptance of the Terms of Use and of the Privacy Policy (TER-742). */
  legal: {
    status: () => request<LegalStatus>('GET', '/legal/status'),
    /** every id must be a pending or upcoming version of this user (400 otherwise); answers the new status */
    accept: (version_ids: string[], channel?: 'web' | 'checkout') =>
      request<LegalStatus>('POST', '/legal/accept', channel ? { version_ids, channel } : { version_ids }),
  },
  /** The person's own account (TER-720). Only `deletion` and its DELETE answer while a deletion is pending. */
  account: {
    deletion: () => request<AccountDeletionStatus>('GET', '/account/deletion'),
    /** e-mails a 6-digit code that confirms the request; 429 RATE_LIMITED, 502 SEND_FAILED */
    sendDeletionCode: () => request<{ ok: true; ttl_minutes: number }>('POST', '/account/deletion/code'),
    /** deactivates the account and schedules its deletion. Ends every session, this one included.
     *  401 REAUTH_FAILED (wrong password/code), 429 LOCKED, 409 LAST_ADMIN. */
    requestDeletion: (reauth: { password: string } | { code: string }) => request<AccountDeletionStatus>('POST', '/account/deletion', reauth),
    cancelDeletion: () => request<AccountDeletionStatus>('DELETE', '/account/deletion'),
    /** "Exportar meus dados" (TER-741): the latest request and when another may be asked. */
    dataExport: () => request<DataExportStatus>('GET', '/account/export'),
    /** builds the archive in the background and e-mails when it is ready; 409 EXPORT_IN_PROGRESS, 429 RATE_LIMITED (one a day) */
    requestDataExport: () => request<DataExportStatus>('POST', '/account/export'),
    /** The zip, for the signed-in account only (404 EXPORT_NOT_FOUND once its 7 days are over). */
    dataExportUrl: (id: string) => `/api/account/export/${encodeURIComponent(id)}/download`,
  },
  machines: {
    list: () => request<{ machines: Machine[]; latest_agent_version: string | null }>('GET', '/machines'),
    /** for `type: 'agent'`, the response also carries `agent_token` (the plaintext token, shown only once) */
    create: (input: Partial<Machine>) => request<{ machine: Machine; agent_token?: string }>('POST', '/machines', input),
    update: (id: string, input: Partial<Machine>) => request<{ machine: Machine }>('PATCH', `/machines/${id}`, input),
    /** `uninstall`: also remove the hooks, the tabs' tmux sessions and the agent's service + token from the machine (agent 0.20.0+, online). */
    remove: (id: string, opts?: { uninstall?: boolean }) => request<{ ok: true }>('DELETE', `/machines/${id}${opts?.uninstall ? '?uninstall=1' : ''}`),
    status: (id: string) =>
      request<{
        id: string;
        online: boolean;
        tmux: boolean;
        os: string | null;
        capabilities: string[];
        agent_version?: string | null;
        last_seen_at?: string | null;
        latest_agent_version?: string | null;
        update_available?: boolean;
        min_agent_version?: string;
        below_min_version?: boolean;
      }>('GET', `/machines/${id}/status`),
    /** installs the latest @termhub/agent through the agent; `restarting` = poll the status until the version changes */
    updateAgent: (id: string) => request<{ installed_version: string | null; restart: 'service' | 'manual'; restarting: boolean }>('POST', `/machines/${id}/agent/update`, {}),
    /** issues a new agent token, invalidating the previous one */
    rotateAgentToken: (id: string) => request<{ agent_token: string }>('POST', `/machines/${id}/agent-token`, {}),
    simulators: (id: string) => request<{ simulators: Simulator[] }>('GET', `/machines/${id}/simulators`),
    wdaSetup: (id: string) => request<WdaSetupState>('GET', `/machines/${id}/simulator/setup`),
    hooks: (id: string) => request<MachineHooks>('GET', `/machines/${id}/hooks`),
    installHooks: (id: string) => request<MachineHooks & { claude: 'installed' | 'skipped'; codex: 'installed' | 'skipped'; cursor?: 'installed' | 'skipped' | 'agent_outdated'; claude_dirs?: string[] }>('POST', `/machines/${id}/hooks`),
    removeHooks: (id: string) => request<{ ok: true }>('DELETE', `/machines/${id}/hooks`),
    /** TER-614: the machine's opt-in to permission hints; the server changes the machine first, then the row. */
    setPermissionHint: (id: string, enabled: boolean) => request<{ machine: Machine }>('PUT', `/machines/${id}/permission-hint`, { enabled }),
    networkCheck: (id: string) => request<{ checks: NetworkCheck[] }>('GET', `/machines/${id}/network-check`),
    aiMemory: (id: string) => request<AiMemoryState>('GET', `/machines/${id}/ai-memory`),
    /** TER-1080: IPs and MACs as the agent last reported them, kept while the machine sleeps */
    network: (id: string) => request<MachineNetworkInfo>('GET', `/machines/${id}/network`),
    /** Wake-on-LAN through another online machine of the same network (`via` picks it; default: the first that fits) */
    wake: (id: string, via?: string) => request<WakeResult>('POST', `/machines/${id}/wake`, via ? { via_machine_id: via } : {}),
    startWdaSetup: (id: string) => request<{ ok: true }>('POST', `/machines/${id}/simulator/setup`, {}),
    /** subpastas de `path` (padrão $HOME) + discos/mounts da máquina */
    hardware: (id: string) => request<{ hardware: HardwareSnapshot }>('GET', `/machines/${id}/hardware`),
    mkdir: (id: string, parent: string, name: string) => request<{ path: string }>('POST', `/machines/${id}/fs/mkdir`, { parent, name }),
    browse: (id: string, path?: string) => request<FsListing>('GET', `/machines/${id}/fs${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  },
  projects: {
    list: () => request<{ projects: Project[] }>('GET', '/projects'),
    get: (id: string) => request<{ project: Project }>('GET', `/projects/${id}`),
    keyAvailable: (key: string) => request<{ available: boolean; reason?: 'invalid' | 'taken' }>('GET', `/projects/key-available?key=${encodeURIComponent(key)}`),
    create: (input: ProjectInput) => request<{ project: Project }>('POST', '/projects', input),
    /** `input.is_public: true` publishes the project's rooms to the owner's public city; refused with
     *  403 NOT_OWNER (not the project's owner), 409 PROJECT_UNOWNED (no owner at all) or 409
     *  NICKNAME_REQUIRED (the owner has not claimed a nickname yet). */
    update: (id: string, input: ProjectInput) => request<{ project: Project }>('PATCH', `/projects/${id}`, input),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/projects/${id}`),
    machines: (id: string) => request<{ machines: Array<ProjectMachineLink & { machine: { id: string; name: string; type: MachineType } }> }>('GET', `/projects/${id}/machines`),
    linkMachine: (id: string, input: { machine_id: string; cwd: string; create_dir?: boolean }) => request<{ link: ProjectMachineLink }>('POST', `/projects/${id}/machines`, input),
    updateMachine: (id: string, machineId: string, input: { cwd: string; create_dir?: boolean }) => request<{ link: ProjectMachineLink }>('PATCH', `/projects/${id}/machines/${machineId}`, input),
    unlinkMachine: (id: string, machineId: string) => request<{ ok: true; closed_tabs: number }>('DELETE', `/projects/${id}/machines/${machineId}`),
    tabs: (id: string) => request<{ reachable: boolean; tabs: Tab[] }>('GET', `/projects/${id}/tabs`),
    createTab: (id: string, input: { name?: string; kind?: TabKind; simulator_udid?: string; machine_id?: string } = {}) =>
      request<{ tab: Tab }>('POST', `/projects/${id}/tabs`, input),
  },
  projectGroups: {
    list: () => request<{ groups: ProjectGroup[] }>('GET', '/project-groups'),
    create: (name: string) => request<{ group: ProjectGroup }>('POST', '/project-groups', { name }),
    rename: (id: string, name: string) => request<{ group: ProjectGroup }>('PATCH', `/project-groups/${id}`, { name }),
    remove: (id: string) => request<void>('DELETE', `/project-groups/${id}`),
    reorder: (ids: string[]) => request<{ groups: ProjectGroup[] }>('PUT', '/project-groups/order', { ids }),
    setMemberships: (groups: { id: string; project_ids: string[] }[]) => request<{ groups: ProjectGroup[] }>('PUT', '/project-groups/memberships', { groups }),
  },
  dashboard: () => request<{ items: DashboardItem[] }>('GET', '/dashboard'),
  progress: (params: { project_id?: string; scope?: ProgressScope } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString();
    return request<ProgressResponse>('GET', `/progress${qs ? `?${qs}` : ''}`);
  },
  /** TER-1344: the project's Pipeline tab (flag `pipeline_monitor`); `refresh` skips the server's short cache. */
  pipeline: (projectId: string, params: { repo?: string; refresh?: boolean } = {}) => {
    const qs = new URLSearchParams({ ...(params.repo ? { repo: params.repo } : {}), ...(params.refresh ? { refresh: '1' } : {}) }).toString();
    return request<PipelineListResponse>('GET', `/projects/${encodeURIComponent(projectId)}/pipeline${qs ? `?${qs}` : ''}`);
  },
  pipelinePr: (projectId: string, repo: string, number: number, refresh = false) => {
    const qs = new URLSearchParams({ repo, number: String(number), ...(refresh ? { refresh: '1' } : {}) }).toString();
    return request<PipelineDetailResponse>('GET', `/projects/${encodeURIComponent(projectId)}/pipeline/pr?${qs}`);
  },
  office: (fresh = false) => request<OfficeCity>('GET', `/office${fresh ? '?fresh=1' : ''}`),
  /** The active conversation of a scope: no project = the account-wide chat (`/chat`); a project id =
   * that project's own chat (404 when it is not the signed-in user's). `actions` is the trail as it
   * truly is server-side (survives a reload); live socket events only update it, they are never its
   * source of truth. `grants`, `project_grants` and `standing_grants` are optional: an older server that
   * predates trusted tabs, trusted projects or standing grants has none. */
  chat: Object.assign(
    (projectId?: string | null) =>
      request<{ conversation: ChatConversation; messages: ChatMessage[]; actions: ChatAction[]; host: ChatHostState; grants?: ChatGrant[]; project_grants?: ChatProjectGrant[]; standing_grants?: ChatStandingGrant[]; command_rules?: ChatCommandRule[]; tab_questions?: TabQuestion[]; tab_suggestions?: TabSuggestion[]; tab_limits?: TabLimit[]; subagents?: SubagentView[]; watches?: ChatWatch[]; compacting?: boolean; open_answer_ids?: string[]; context_limit?: number | null }>('GET', projectId ? `/chat?project=${encodeURIComponent(projectId)}` : '/chat'),
    {
      /** Files attached to a message before it is sent (spec §5.3). */
      attachments: {
        /**
         * The raw file as the body (the server sniffs its type; the name only travels in the query).
         * 415 ATTACHMENT_TYPE, 413 ATTACHMENT_TOO_LARGE / ATTACHMENT_QUOTA, each with its own pt-BR
         * message, shown on the chip as-is. `signal` aborts (the chip's ✕ mid-upload).
         */
        upload: (file: Blob, name: string, projectId: string | null, onProgress?: (fraction: number) => void, signal?: AbortSignal) =>
          upload<{ attachment: ChatAttachment }>(
            `/chat/attachments?name=${encodeURIComponent(name)}${projectId ? `&project_id=${encodeURIComponent(projectId)}` : ''}`,
            new Blob([file], { type: 'application/octet-stream' }),
            onProgress,
            signal,
          ),
        /** Only while the attachment is not yet sent (409 once it belongs to a message, 404 for another user's). */
        remove: (id: string) => request<{ ok: true }>('DELETE', `/chat/attachments/${encodeURIComponent(id)}`),
        status: (id: string) => request<{ attachment: ChatAttachment }>('GET', `/chat/attachments/${encodeURIComponent(id)}/status`),
        /** A transcription whisper could not do goes back to the queue; the row answers pending (409 when a retry cannot help). */
        retry: (id: string) => request<{ attachment: ChatAttachment }>('POST', `/chat/attachments/${encodeURIComponent(id)}/retry`),
        /** The download (images are served inline, everything else as an attachment). */
        url: (id: string) => `/api/chat/attachments/${encodeURIComponent(id)}`,
      },
      /** "Lições" (spec 2026-09-27 failure lessons §6/§8): newest first, 50 per page, keyset `cursor`
       *  like `chatDecisions`/`chatNotes`. `projectId` (when given) 404s outside the requester's scope. */
      lessons: {
        list: (params: { q?: string; projectId?: string; cursor?: string | null } = {}) => {
          const p = new URLSearchParams();
          if (params.q) p.set('q', params.q);
          if (params.projectId) p.set('project_id', params.projectId);
          if (params.cursor) p.set('cursor', params.cursor);
          const qs = p.toString();
          return request<{ lessons: LessonItem[]; next_cursor: string | null }>('GET', `/chat/lessons${qs ? `?${qs}` : ''}`);
        },
        /** "Verificar": marks the lesson confirmed by the signed-in user; answers the updated item. */
        verify: (id: string) => request<LessonItem>('POST', `/chat/lessons/${encodeURIComponent(id)}/verify`, {}),
        /** "Desfazer verificação": the inverse of `verify`. */
        unverify: (id: string) => request<LessonItem>('DELETE', `/chat/lessons/${encodeURIComponent(id)}/verify`),
        /** "Esquecer": a note-origin lesson is removed outright; a file-origin one is only hidden here
         *  (the file stays in the repository until a PR removes it) — `note` carries that sentence. */
        forget: (id: string) => request<{ ok: true; note?: string }>('DELETE', `/chat/lessons/${encodeURIComponent(id)}`),
      },
      /** "Regras vigentes" (TER-1010): `list` consolidates first. Approving a policy only asks its
       *  `set_automation_policy` cards; rejecting keeps the proposal away for 180 days. */
      rules: {
        list: () => request<{ rules: MemoryRule[]; proposals: MemoryRule[] }>('GET', '/chat/rules'),
        approve: (id: string, text?: string) => request<{ rule: MemoryRule }>('POST', `/chat/rules/${encodeURIComponent(id)}/approve`, text ? { text } : {}),
        reject: (id: string) => request<{ rule: MemoryRule }>('POST', `/chat/rules/${encodeURIComponent(id)}/reject`, {}),
        remove: (id: string) => request<void>('DELETE', `/chat/rules/${encodeURIComponent(id)}`),
      },
    },
  ),
  /**
   * Chooses the machine that runs the conversation, and which of its Claude accounts (no account =
   * that machine's own default login). Both halves of the pair travel here, in one call: the chat's
   * host picker (`ChatHost`) is the only place either can be set — "Contas de IA" registers a
   * machine's logins and cannot choose the chat's.
   *
   * Answers with the freshly resolved host, so the screen needs no second read. 404 for a machine that
   * is not this user's (or an account that is not on it — the chat is always the signed-in user's own,
   * never the one an admin is "viewing as"), 400 for a machine with no termhub agent, and 400 for an
   * account of another provider. The CLI session starts over only when the pair really moved — the
   * server decides that; the warning before the move is the screen's.
   */
  setChatHost: (machineId: string, aiAccountId?: string | null) =>
    request<{ conversation: ChatConversation; host: ChatHostState }>('POST', '/chat/host', { machine_id: machineId, ai_account_id: aiAccountId ?? null }),
  /** TER-1144: the account of a project chat, one of the project's Claude accounts; null = the project decides. */
  setChatProjectAccount: (projectId: string, aiAccountId: string | null) =>
    request<{ host: ChatHostState }>('POST', '/chat/project-account', { project_id: projectId, ai_account_id: aiAccountId }),
  /** 202 with the ids of the stored question and its empty answer, as soon as both are stored
   *  (`wait: false`): the answer arrives over `/ws/chat`, so an edge that cuts a long request can never
   *  make the page think the message was not sent. 400 for over-8000-char text or a message with
   *  neither text nor attachments; 409 CHAT_NO_MACHINE / CHAT_HOST_NOT_CHOSEN / CHAT_HOST_OFFLINE /
   *  CHAT_AGENT_TOO_OLD when the host cannot run it, 409 CHAT_ARCHIVED or CHAT_BUSY while a reset is
   *  under way (each with its pt-BR sentence); 409 ATTACHMENT_UNAVAILABLE when an id is not this
   *  conversation's, already sent or invalid (the text and chips stay in the box); 409 REPLY_UNAVAILABLE
   *  when the quoted message (`reply`, TER-447: a message id) or card (TER-849) is gone or empty. `text`
   *  may be empty when there is at least one attachment. */
  sendChatMessage: (text: string, projectId?: string | null, attachmentIds?: string[], reply?: string | { kind: ReplyCardKind; id: string }) =>
    request<{ conversation_id: string; user_message_id: string; assistant_message_id: string }>('POST', '/chat/messages', {
      text,
      ...(projectId ? { project_id: projectId } : {}),
      ...(attachmentIds && attachmentIds.length > 0 ? { attachment_ids: attachmentIds } : {}),
      ...(typeof reply === 'string' ? { reply_to_id: reply } : reply ? { reply_to_card: reply } : {}),
      wait: false,
    }),
  /** "Nova conversa": archives the scope's active conversation (the transcript is kept) and answers the
   *  fresh one. 409 CHAT_BUSY while an answer is being written, 409 CHAT_ARCHIVED if the send that lost
   *  the race already ran against the conversation this call just archived. */
  resetChat: (projectId?: string | null) => request<{ conversation: ChatConversation }>('POST', '/chat/reset', projectId ? { project_id: projectId } : {}),
  /** "Apagar conversa" (TER-743): like `resetChat`, but the old conversation is deleted for good. Same 409s. */
  deleteChat: (projectId?: string | null) => request<{ conversation: ChatConversation }>('POST', '/chat/delete', projectId ? { project_id: projectId } : {}),
  /** "Compactar" (TER-315): runs `/compact` on the scope's session. 202 once it started; the end comes
   *  over /ws/chat (`compact`, `context`). 409 CHAT_BUSY while an answer is being written,
   *  CHAT_NOTHING_TO_COMPACT before the first answer, and the host 409s (each with its pt-BR sentence). */
  compactChat: (projectId?: string | null) => request<{ conversation_id: string }>('POST', '/chat/compact', projectId ? { project_id: projectId } : {}),
  /** Which project chats have anything going on right now, for a sidebar badge. */
  chatProjects: () => request<{ projects: ProjectChatStatus[] }>('GET', '/chat/projects'),
  /** "Cancelar" on a subagent's row in the panel (spec 2026-09-26 §4): 404 unknown/not yours, 409
   *  `SUBAGENT_NOT_RUNNING` (already at rest) or `SUBAGENT_GONE` (its process is no longer around). */
  cancelSubagent: (id: string) => request<{ subagent: SubagentView }>('POST', `/chat/subagents/${encodeURIComponent(id)}/cancel`, {}),
  /**
   * 200 once the injected run has started (never after its end: the answer arrives over `/ws/chat`);
   * 200 with `queued: true` and a pt-BR `note` when a run is in flight (the decision is recorded and
   * will be applied once it finishes); 404 unknown/not yours; 409 already decided (400
   * `GRANT_NOT_ALLOWED` for `approve_tab`/`approve_project`/`approve_tab_terminal`/`approve_project_all`/
   * `approve_project_always` on an action the server does not consider grantable that way). `action` is the raw decided row (not
   * the enriched card `GET /api/chat` returns — no `summary` here): only its `id`/`status` are honoured,
   * and the card's summary is kept as already known. `grant` is the new (or renewed) trusted-tab grant,
   * present only for `approve_tab`/`approve_tab_terminal`; `project_grant` is the trusted-project one,
   * present only for `approve_project`/`approve_project_all`; `standing_grant` is the "Liberar sem
   * prazo" one, present only for `approve_project_always`.
   */
  decideChatAction: (id: string, decision: ChatDecisionWord) =>
    request<{ action: { id: string; status: ChatActionStatus }; queued?: true; note?: string; grant?: ChatGrant; project_grant?: ChatProjectGrant; standing_grant?: ChatStandingGrant; command_rule?: ChatCommandRule }>('POST', `/chat/actions/${id}/decision`, { decision }),
  /** A grouped confirmation: every decision of the batch in one request, injected as one sentence.
   *  Answers once that run has started, like `decideChatAction`; the answer arrives over `/ws/chat`. */
  decideChatActions: async (decisions: { id: string; decision: 'approve' | 'deny' }[]) => {
    // TER-1192: a list longer than the server's cap goes in runs, one after the other, answered as one.
    type Res = { actions: { id: string; status: ChatActionStatus }[]; skipped: { id: string; reason: string }[]; queued?: true; note?: string };
    const merged: Res = { actions: [], skipped: [] };
    for (const run of decisionBatches(decisions)) {
      const res = await request<Res>('POST', '/chat/actions/decisions', { decisions: run });
      merged.actions.push(...res.actions);
      merged.skipped.push(...res.skipped);
      if (res.queued) merged.queued = true;
      if (res.note) merged.note ??= res.note;
    }
    return merged;
  },
  /** "Revogar": 404 unknown/not yours, 409 already revoked. */
  revokeChatGrant: (id: string) => request<{ grant: ChatGrant }>('DELETE', `/chat/grants/${encodeURIComponent(id)}`),
  /** "Cancelar" on a watch (TER-1099): 404 unknown, not yours or already closed. */
  cancelChatWatch: (id: string) => request<{ watch: ChatWatch }>('DELETE', `/chat/watches/${encodeURIComponent(id)}`),
  /** "Perguntar o status agora" (TER-1141): wakes the concierge, the watch stays. 404 unknown or closed, 429 `PING_TOO_SOON`. */
  pingChatWatch: (id: string) => request<{ watches: ChatWatch[] }>('POST', `/chat/watches/${encodeURIComponent(id)}/ping`),
  /** "Status de tudo" (TER-1141): one wake for every open watch of the scope. */
  pingChatWatches: (projectId: string | null) => request<{ watches: ChatWatch[] }>('POST', projectId ? `/chat/watches/ping?project=${encodeURIComponent(projectId)}` : '/chat/watches/ping'),
  /** "Permissões do chat": the grants in force, or the paged history (`state: 'ended'` also covers
   *  expired/revoked). `kinds=all_standing` always: tab, project and standing grants together. */
  listChatGrants: (q: { state: 'active' | 'ended'; cursor?: string | null }) =>
    request<{ grants: ChatGrantListItem[]; next_cursor: string | null }>('GET', `/chat/grants?state=${q.state}${q.cursor ? `&cursor=${encodeURIComponent(q.cursor)}` : ''}&kinds=all_standing`),
  /** "Liberadas por padrão" (TER-627): the chat's default allowances and whether each is on for me. */
  /** "Pastas liberadas" (TER-1086): the folders of a machine the chat may share files from without asking. */
  listChatBlocks: () => request<{ blocks: ChatBlock[] }>('GET', '/chat/blocks'),
  createChatBlock: (input: { kind: ChatBlockKind; project_id?: string | null; command?: string; effect?: ChatBlock['effect'] }) => request<{ block: ChatBlock }>('POST', '/chat/blocks', input),
  deleteChatBlock: (id: string) => request<{ block: { id: string; revoked_at: string | null } }>('DELETE', `/chat/blocks/${encodeURIComponent(id)}`),
  /** "Cotas por hora" (TER-1215): the open model's hourly quota of each kind; null resets one to the default. */
  listChatOpenQuotas: () => request<{ quotas: ChatOpenQuota[] }>('GET', '/chat/open-quotas'),
  setChatOpenQuota: (kind: ChatBlockKind, perHour: number | null) => request<{ quotas: ChatOpenQuota[] }>('PUT', `/chat/open-quotas/${encodeURIComponent(kind)}`, { per_hour: perHour }),
  listChatFileGrants: () => request<{ grants: ChatFileGrant[] }>('GET', '/chat/file-grants'),
  revokeChatFileGrant: (id: string) => request<{ grant: { id: string; revoked_at: string | null } }>('DELETE', `/chat/file-grants/${encodeURIComponent(id)}`),
  listChatDefaults: () => request<{ defaults: ChatDefault[] }>('GET', '/chat/defaults'),
  setChatDefault: (kind: ChatDefault['kind'], allowed: boolean) => request<{ defaults: ChatDefault[] }>('PUT', `/chat/defaults/${encodeURIComponent(kind)}`, { allowed }),
  /** "Comandos liberados" (TER-1081): the run_command rules in force and the ones revoked or expired. */
  listChatCommandRules: () => request<{ active: ChatCommandRule[]; ended: ChatCommandRule[] }>('GET', '/chat/command-rules'),
  /** Revokes a command rule: 404 unknown/not yours, 409 already revoked. */
  revokeChatCommandRule: (id: string) => request<{ rule: ChatCommandRule }>('DELETE', `/chat/command-rules/${encodeURIComponent(id)}`),
  /** Answers a tab's question from its card (409 `TAB_PROMPT_CHANGED` when the tab moved on). */
  answerTabQuestion: (id: string, body: TabQuestionAnswer) => request<{ tab_question: TabQuestion }>('POST', `/chat/tab-questions/${encodeURIComponent(id)}/answer`, body),
  /** "Cancelar" on a countdown (spec 2026-09-26 concierge memory §6): nothing is sent, the proposed
   *  answer stays as the pre-selection. 409 `NOT_SCHEDULED` when no countdown is running. */
  cancelAutoAnswer: (id: string) => request<{ tab_question: TabQuestion }>('POST', `/chat/tab-questions/${encodeURIComponent(id)}/auto-answer/cancel`, {}),
  /** The last lines of the tab, live, for a permission card; 409 once the question is closed. */
  /** "Dispensar" (TER-1140): the card leaves the pending list, the tab is not touched. */
  /** "Vale para todos os projetos" (TER-1319): the other project's precedents that pre-selected this card
   *  now hold in every project. Sent right after "Responder"; answers how many were promoted. */
  tabQuestionEverywhere: (id: string) => request<{ promoted: number }>('POST', `/chat/tab-questions/${encodeURIComponent(id)}/everywhere`, {}),
  dismissTabQuestion: (id: string) => request<{ tab_question: TabQuestion }>('POST', `/chat/tab-questions/${encodeURIComponent(id)}/dismiss`, {}),
  tabQuestionScreen: (id: string) => request<TabQuestionScreen>('GET', `/chat/tab-questions/${encodeURIComponent(id)}/screen`),
  /** Sends a tab's suggestion, as edited (409 `TAB_PROMPT_CHANGED` when the tab's prompt changed). */
  sendTabSuggestion: (id: string, text: string) => request<{ tab_suggestion: TabSuggestion }>('POST', `/chat/tab-suggestions/${encodeURIComponent(id)}/send`, { text }),
  /** "Dispensar": closes the card; the tab is not touched. */
  dismissTabSuggestion: (id: string) => request<{ tab_suggestion: TabSuggestion }>('POST', `/chat/tab-suggestions/${encodeURIComponent(id)}/dismiss`, {}),
  /** A usage-limit card (TER-589): the account to swap the tab to, or null ("Esperar"). */
  answerTabLimit: (id: string, accountId: string | null) => request<{ tab_limit: TabLimit }>('POST', `/chat/tab-limits/${encodeURIComponent(id)}/answer`, { account_id: accountId }),
  /** "Memória do chat" (spec 2026-09-26 §4.6/§5.2): newest first, 50 per page; `q` is a
   *  case-insensitive substring search over header/question/answer text; `cursor` is opaque. */
  chatDecisions: (q?: string, cursor?: string | null) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', cursor);
    const qs = params.toString();
    return request<{ decisions: ChatDecision[]; next_cursor: string | null }>('GET', `/chat/decisions${qs ? `?${qs}` : ''}`);
  },
  /** "Esquecer esta decisão": hard delete, 204 even if it was already gone. */
  forgetChatDecision: (id: string) => request<void>('DELETE', `/chat/decisions/${encodeURIComponent(id)}`),
  chatMemory: () => request<ChatMemory>('GET', '/chat/memory'),
  /** A plain boolean is the same as `{ enabled: boolean }` (the pre-D8 shape every caller still
   *  uses); `{ enabled?, autodecide? }` is the D8 shape for "Responder sozinho quando houver
   *  precedente" — the server refuses a body with no key. `codex_replies` is the opt-in for the Codex reply card. */
  setChatMemory: (body: boolean | { enabled?: boolean; autodecide?: boolean; codex_replies?: boolean; client_context?: boolean; cross_project?: boolean; context_limit?: number | null; blocked_models?: string[]; auto_thresholds?: AutoThresholdPair | null }) =>
    request<ChatMemory>('PATCH', '/chat/memory', typeof body === 'boolean' ? { enabled: body } : body),
  /** Says whether termhub is in focus on this screen (TER-642: a suggested answer's countdown only runs
   *  while it is). Best effort: `keepalive` lets the last one out while the page goes away, and a
   *  failure is swallowed — it never raises the 401 event, the next beat simply tries again. */
  reportChatFocus: (clientId: string, focused: boolean): Promise<void> => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const csrf = readCookie('termhub_csrf');
    if (csrf) headers['x-csrf-token'] = csrf;
    return fetch('/api/chat/focus', { method: 'POST', headers, body: JSON.stringify({ client_id: clientId, focused }), credentials: 'same-origin', keepalive: true }).then(
      () => undefined,
      () => undefined,
    );
  },
  /** "Anotações do concierge" (spec D12/§8): newest first, 50 per page, keyset `cursor` like `chatDecisions`. */
  chatNotes: (cursor?: string | null, scope?: 'user') => {
    const params = new URLSearchParams();
    if (cursor) params.set('cursor', cursor);
    // TER-1319 "Perfil": only the notes that hold in every project.
    if (scope) params.set('scope', scope);
    const qs = params.toString();
    return request<{ notes: ConciergeNote[]; next_cursor: string | null }>('GET', `/chat/notes${qs ? `?${qs}` : ''}`);
  },
  /** "Esquecer" a concierge note: hard delete, 204 even if it was already gone or someone else's. */
  forgetChatNote: (id: string) => request<void>('DELETE', `/chat/notes/${encodeURIComponent(id)}`),
  /** The owner profile's edit (TER-1319): where the note holds and/or its decision's words; at least one.
   *  409 `NOTE_SCOPE_REFUSED` for a note with no project asked to be `project`, or a conversation note. */
  editChatNote: (id: string, body: { scope?: 'user' | 'project'; decision?: string }) =>
    request<{ note: ConciergeNote }>('PATCH', `/chat/notes/${encodeURIComponent(id)}`, body),
  /** "Desatualizada" / "Errada" / "Substituída por…" on a decision or a note (TER-1013); `current` is
   *  "Desfazer". Answers the item as its list shows it. */
  setDecisionStatus: (id: string, status: MemoryStatus, supersededBy?: string) =>
    request<{ decision: ChatDecision }>('PUT', `/chat/decisions/${encodeURIComponent(id)}/status`, { status, superseded_by: supersededBy }),
  setNoteStatus: (id: string, status: MemoryStatus, supersededBy?: string) =>
    request<{ note: ConciergeNote }>('PUT', `/chat/notes/${encodeURIComponent(id)}/status`, { status, superseded_by: supersededBy }),
  /** "Substituída por…"'s picker: current decisions and notes matching `q`, never `exclude` (the item being marked). */
  memoryReplacements: (q: string, exclude: string) => {
    const params = new URLSearchParams({ exclude });
    if (q) params.set('q', q);
    return request<{ items: MemoryReplacement[] }>('GET', `/chat/memory/replacements?${params.toString()}`);
  },
  monitor: {
    tabs: () => request<{ items: MonitorItem[] }>('GET', '/monitor/tabs'),
    /** every open terminal tab of the scope, reported a state or not (the sidebar's agents) */
    openTabs: () => request<{ items: MonitorItem[] }>('GET', '/monitor/open-tabs'),
    /** the tabs an automatic run works in, with the card's ref (TER-1044) */
    autoRuns: () => request<{ items: Array<{ tab_id: string; ref: string }> }>('GET', '/monitor/auto-runs'),
  },
  tasks: {
    list: (projectId: string) => request<BoardData>('GET', `/projects/${projectId}/tasks`),
    create: (projectId: string, input: TaskCreateInput) => request<{ task: Task }>('POST', `/projects/${projectId}/tasks`, input),
    update: (id: string, input: TaskPatchInput) => request<{ task: Task }>('PATCH', `/tasks/${id}`, input),
    move: (id: string, target: MoveTarget, position: number) => request<{ task: Task }>('POST', `/tasks/${id}/move`, { ...target, position }),
    /** `KEY-N`, key case-insensitive; 404 outside the scope */
    byRef: (ref: string) => request<{ task: Task; project_id: string }>('GET', `/tasks/by-ref/${encodeURIComponent(ref)}`),
    remove: (id: string) => request<{ ok: true; deleted_subtasks: number }>('DELETE', `/tasks/${id}`),
    addSubtasks: (id: string, items: { title: string; description?: string | null }[]) =>
      request<{ subtasks: Task[] }>('POST', `/tasks/${id}/subtasks`, { items }),
    reorder: (id: string, position: number) => request<{ task: Task }>('POST', `/tasks/${id}/reorder`, { position }),
    /** The card's pull requests (a subtask answers its parent's). */
    pullRequests: (id: string) => request<{ pull_requests: PullRequestBadge[] }>('GET', `/tasks/${id}/pull-requests`),
    /** What the automatic work did on the card and its subtasks, newest first (the card's page). */
    activity: (id: string) => request<{ events: AutomationFeedEvent[] }>('GET', `/tasks/${id}/activity`),
    pushStatus: (id: string) => request<{ task: Task; state: string }>('POST', `/tasks/${id}/push-status`, {}),
    openTerminal: (id: string, machineId?: string) =>
      request<{ task: Task; tab: Tab; created: boolean }>('POST', `/tasks/${id}/terminal`, machineId ? { machine_id: machineId } : {}),
    /** links the card to a terminal tab that is already open in its project (and starts work on it) */
    linkTab: (id: string, tabId: string) => request<{ task: Task }>('POST', `/tasks/${id}/link-tab`, { tab_id: tabId }),
    detachTerminal: (id: string) => request<{ task: Task }>('DELETE', `/tasks/${id}/terminal`),
  },
  columns: {
    create: (projectId: string, input: { name: string; category: ColumnCategory; waiting?: boolean }) => request<{ column: TaskColumn }>('POST', `/projects/${projectId}/columns`, input),
    update: (id: string, input: { name?: string; category?: ColumnCategory; waiting?: boolean }) => request<{ column: TaskColumn }>('PATCH', `/columns/${id}`, input),
    move: (id: string, position: number) => request<{ columns: TaskColumn[] }>('POST', `/columns/${id}/move`, { position }),
    remove: (id: string) => request<{ ok: true; moved_tasks: number }>('DELETE', `/columns/${id}`),
    setAgent: (projectId: string, columnId: string | null) => request<{ agent_column_id: string | null }>('PUT', `/projects/${projectId}/agent-column`, { column_id: columnId }),
  },
  tickets: {
    list: (projectId: string) => request<{ tickets: Ticket[] }>('GET', `/projects/${projectId}/tickets`),
    import: (projectId: string, ticketIds: string[]) => request<{ tasks: Task[] }>('POST', `/projects/${projectId}/tickets/import`, { ticket_ids: ticketIds }),
  },
  notes: {
    get: (projectId: string) => request<{ note: Note }>('GET', `/projects/${projectId}/note`),
    /** `baseUpdatedAt` (D9): the note's `updated_at` last loaded or saved, so the server can keep a
     *  lesson block an agent appended concurrently instead of the submission silently erasing it. */
    save: (projectId: string, content: string, baseUpdatedAt?: string | null) =>
      request<{ note: Note }>('PUT', `/projects/${projectId}/note`, baseUpdatedAt ? { content, base_updated_at: baseUpdatedAt } : { content }),
  },
  /** TER-1247: organizations, behind the `organizations` flag. */
  orgs: {
    list: () => request<{ organizations: (Organization & { role: OrgRole })[] }>('GET', '/orgs'),
    create: (input: { name: string; domains: string[] }) => request<{ organization: Organization & { role: OrgRole } }>('POST', '/orgs', input),
    update: (id: string, input: { name?: string; domains?: string[] }) => request<{ organization: Organization }>('PATCH', `/orgs/${encodeURIComponent(id)}`, input),
    remove: (id: string) => request<void>('DELETE', `/orgs/${encodeURIComponent(id)}`),
    members: (id: string) => request<{ members: OrgMember[] }>('GET', `/orgs/${encodeURIComponent(id)}/members`),
    addMember: (id: string, input: { email: string; role: OrgRole }) => request<OrgMemberAdded>('POST', `/orgs/${encodeURIComponent(id)}/members`, input),
    setRole: (id: string, userId: string, role: OrgRole) => request<{ ok: true }>('PATCH', `/orgs/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, { role }),
    removeMember: (id: string, userId: string) => request<void>('DELETE', `/orgs/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`),
    projects: (id: string) => request<{ projects: OrgProject[] }>('GET', `/orgs/${encodeURIComponent(id)}/projects`),
    attachProject: (id: string, projectId: string) => request<void>('POST', `/orgs/${encodeURIComponent(id)}/projects`, { project_id: projectId }),
    detachProject: (id: string, projectId: string) => request<void>('DELETE', `/orgs/${encodeURIComponent(id)}/projects/${encodeURIComponent(projectId)}`),
    setSupport: (id: string, projectId: string, enabled: boolean) => request<{ ok: true }>('PATCH', `/orgs/${encodeURIComponent(id)}/projects/${encodeURIComponent(projectId)}`, { support_enabled: enabled }),
    /** TER-1269: the guided onboarding (admins) and the invite resend. */
    onboarding: (id: string) => request<OrgOnboarding>('GET', `/orgs/${encodeURIComponent(id)}/onboarding`),
    saveOnboarding: (id: string, input: { skipped?: OrgOnboardingStep[]; governance_reviewed?: boolean }) => request<OrgOnboarding>('PUT', `/orgs/${encodeURIComponent(id)}/onboarding`, input),
    /** TER-1249: how the organization's tickets are triaged (every member reads; admins change). */
    supportRules: (id: string) => request<{ rules: SupportRules }>('GET', `/orgs/${encodeURIComponent(id)}/support-rules`),
    saveSupportRules: (id: string, rules: SupportRules) => request<{ rules: SupportRules }>('PUT', `/orgs/${encodeURIComponent(id)}/support-rules`, rules),
    resendInvite: (id: string, userId: string) => request<OrgInviteResent>('POST', `/orgs/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}/invite`),
    /** TER-1265, instance grant organizations:update: organizations left without an admin */
    withoutAdmin: () => request<{ organizations: OrgWithoutAdmin[] }>('GET', '/orgs/without-admin'),
    appointAdmin: (id: string, userId: string) => request<{ ok: true }>('POST', `/orgs/without-admin/${encodeURIComponent(id)}/admin`, { user_id: userId }),
    removeWithoutAdmin: (id: string) => request<void>('DELETE', `/orgs/without-admin/${encodeURIComponent(id)}`),
  },
  /** TER-1248: an organization's support portal (gated by membership, behind `organizations`). */
  support: {
    projects: (orgId: string) => request<{ projects: { id: string; name: string }[] }>('GET', `/support/orgs/${encodeURIComponent(orgId)}/projects`),
    tickets: (orgId: string) => request<{ tickets: SupportTicket[] }>('GET', `/support/orgs/${encodeURIComponent(orgId)}/tickets`),
    createTicket: (orgId: string, input: { project_id: string; title: string; description: string; attachment_ids: string[] }) =>
      request<{ ticket: SupportTicket }>('POST', `/support/orgs/${encodeURIComponent(orgId)}/tickets`, input),
    upload: (orgId: string, file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal) =>
      upload<{ attachment: SupportAttachment }>(`/support/orgs/${encodeURIComponent(orgId)}/attachments?name=${encodeURIComponent(file.name)}`, new Blob([file], { type: 'application/octet-stream' }), onProgress, signal),
    removeUpload: (orgId: string, id: string) => request<void>('DELETE', `/support/orgs/${encodeURIComponent(orgId)}/attachments/${encodeURIComponent(id)}`),
    attachmentUrl: (id: string) => `/api/support/attachments/${encodeURIComponent(id)}`,
    /** TER-1250: the approvers' dashboard (admins and approvers of the organization). */
    dashboard: (orgId: string) => request<{ tickets: SupportDashboardTicket[] }>('GET', `/support/orgs/${encodeURIComponent(orgId)}/dashboard`),
    approve: (orgId: string, id: string) => request<{ ticket: SupportDashboardTicket }>('POST', `/support/orgs/${encodeURIComponent(orgId)}/tickets/${encodeURIComponent(id)}/approve`),
    refuse: (orgId: string, id: string, reason: string) =>
      request<{ ticket: SupportDashboardTicket; pulls_not_closed: { repo: string; number: number; url: string }[] }>('POST', `/support/orgs/${encodeURIComponent(orgId)}/tickets/${encodeURIComponent(id)}/refuse`, { reason }),
  },
  integrations: {
    list: () => request<{ integrations: Integration[] }>('GET', '/integrations'),
    create: (input: { provider: IntegrationProvider; name: string; config: Record<string, unknown>; secret: string }) =>
      request<{ integration: Integration }>('POST', '/integrations', input),
    update: (id: string, input: { name?: string; config?: Record<string, unknown>; secret?: string; organization_id?: string | null }) =>
      request<{ integration: Integration }>('PATCH', `/integrations/${id}`, input),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/integrations/${id}`),
    test: (input: { provider: IntegrationProvider; config: Record<string, unknown>; secret?: string; integration_id?: string }) =>
      request<ConnectionInfo>('POST', '/integrations/test', input),
  },
  /** TER-1201: Configurações → WhatsApp (the person's own Evolution API server). The key is write-only. */
  whatsapp: {
    get: () => request<{ whatsapp: WhatsAppSettings }>('GET', '/whatsapp'),
    save: (input: WhatsAppSettingsInput) => request<{ whatsapp: WhatsAppSettings }>('PUT', '/whatsapp', input),
    remove: () => request<{ ok: true }>('DELETE', '/whatsapp'),
    test: (input: { server_url?: string; instance?: string; api_key?: string }) => request<WhatsAppProbe>('POST', '/whatsapp/test', input),
    testMessage: () => request<WhatsAppProbe>('POST', '/whatsapp/test-message', {}),
  },
  automation: {
    queue: (projectId: string) => request<{ items: AutomationQueueItem[] }>('GET', `/projects/${projectId}/automation/queue`),
    /** TER-1121: the project's open health alerts ("Saúde do projeto"). */
    health: (projectId: string) => request<{ enabled: boolean; items: HealthItem[]; waiting?: HealthWaitingCard[] }>('GET', `/projects/${projectId}/health`),
    /** TER-1120: workflows a push to the base runs that the Setup names nowhere. */
    workflows: (projectId: string) => request<{ unlisted: Array<{ name: string; path: string }> }>('GET', `/projects/${projectId}/automation/workflows`),
    /** Tokens and cost per card, epic and account; `from`/`to` are `YYYY-MM-DD` (open when absent). */
    usage: (projectId: string, range: { from?: string; to?: string } = {}) => {
      const q = new URLSearchParams(Object.entries(range).filter((e): e is [string, string] => typeof e[1] === 'string')).toString();
      return request<AutomationUsage>('GET', `/projects/${projectId}/automation/usage${q ? `?${q}` : ''}`);
    },
    /** TER-1114: whether the project's repository runs any workflow on pull requests. */
    prCi: (projectId: string) => request<{ state: 'present' | 'absent' | 'unknown' }>('GET', `/projects/${projectId}/automation/pr-ci`),
    promptDefaults: () => request<{ implementer: string; integrator: string; fixer: string }>('GET', '/automation/prompt-defaults'),
    pauseState: () => request<AutomationPauseState>('GET', '/automation/state'),
    /** `scope`: `all` ("Pausar tudo") or a project id. `interrupt` also asks to stop the tabs running now. */
    pause: (scope: string, interrupt = false) => request<{ paused_at: string }>('POST', '/automation/pause', { scope, interrupt }),
    resume: (scope: string) => request<void>('POST', '/automation/resume', { scope }),
  },
  setup: {
    /** effective_repos (TER-1076): absent from an older server */
    get: (projectId: string) => request<{ setup: ProjectSetup; effective_repos?: EffectiveRepo[] }>('GET', `/projects/${projectId}/setup`),
    save: (projectId: string, data: ProjectSetupData) => request<{ setup: ProjectSetup; effective_repos?: EffectiveRepo[] }>('PUT', `/projects/${projectId}/setup`, data),
    /** The project's AI accounts and models (TER-589): its own endpoint, saved apart from the form. */
    ai: {
      get: (projectId: string) => request<ProjectAiView>('GET', `/projects/${projectId}/setup/ai`),
      save: (projectId: string, ai: ProjectAi) => request<ProjectAiView>('PUT', `/projects/${projectId}/setup/ai`, { ai }),
    },
    syncTickets: (projectId: string) =>
      request<{ ok: true; sources: SourceSync[]; synced_at: string; cached: boolean }>('POST', `/projects/${projectId}/tickets/sync`, {}),
    /** TER-1071: the repositories found in the project's folder, and the last scan per machine. */
    repos: (projectId: string) => request<ProjectReposView>('GET', `/projects/${projectId}/repos`),
    /** TER-1071: "Procurar agora". */
    scanRepos: (projectId: string) => request<ProjectReposView & { scans: ProjectRepoScan[] }>('POST', `/projects/${projectId}/repos/scan`, {}),
  },
  aiAccounts: {
    list: () => request<{ accounts: AiAccount[] }>('GET', '/ai-accounts'),
    create: (input: { provider: AiProvider; label: string; machine_id: string; config_dir?: string | null }) =>
      request<{ account: AiAccount }>('POST', '/ai-accounts', input),
    update: (id: string, input: { label?: string; machine_id?: string; config_dir?: string | null; exclusive_project_id?: string | null; exclusive_organization_id?: string | null }) =>
      request<{ account: AiAccount }>('PATCH', `/ai-accounts/${id}`, input),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/ai-accounts/${id}`),
    usage: (refresh = false) => request<{ usage: AiAccountUsage[] }>('GET', `/ai-accounts/usage${refresh ? '?refresh=1' : ''}`),
    usageOf: (id: string, refresh = false) => request<{ usage: AiAccountUsage }>('GET', `/ai-accounts/${id}/usage${refresh ? '?refresh=1' : ''}`),
    /** TER-1047: the login state of every account in scope; `refresh` asks the machines again. */
    loginStatus: (refresh = false) => request<{ accounts: AiLoginStatusRow[]; warn_days?: number }>('GET', `/ai-accounts/login-status${refresh ? '?refresh=1' : ''}`),
    /** TER-1212: hides the account's "login expired" warning until its login is seen working again. */
    dismissLoginWarning: (id: string) => request<{ dismissed: true }>('POST', `/ai-accounts/${id}/login/dismiss`),
    /** TER-1079: how many days before a login expires the person is warned (0 = never, at most 3). */
    setLoginWarning: (days: number) => request<{ warn_days: number }>('PUT', '/ai-accounts/login-warning', { days }),
    /** Starts a login flow in a hidden session on the account's machine. 400/403/409/503 carry a message to show. */
    startLogin: (id: string) => request<AiLoginStart>('POST', `/ai-accounts/${id}/login`),
    /** Claude: the code the page showed; Codex: null (just "already authorized"). 404 LOGIN_NOT_FOUND once expired. */
    submitLogin: (id: string, loginId: string, code: string | null) => request<AiLoginSubmitResult>('POST', `/ai-accounts/${id}/login/${loginId}/submit`, { code }),
    cancelLogin: (id: string, loginId: string) => request<{ cancelled: true }>('DELETE', `/ai-accounts/${id}/login/${loginId}`),
    resumeAfterLogin: (id: string, tabIds: string[]) => request<{ resumed: string[] }>('POST', `/ai-accounts/${id}/login/resume`, { tab_ids: tabIds }),
  },
  roles: {
    list: () => request<{ roles: Role[] }>('GET', '/roles'),
    resources: () => request<{ resources: { key: string; label: string }[]; actions: PermissionAction[] }>('GET', '/roles/resources'),
    create: (input: { name: string; label: string; description?: string | null; is_admin?: boolean }) => request<{ role: Role }>('POST', '/roles', input),
    update: (id: string, input: { label?: string; description?: string | null; is_admin?: boolean }) => request<{ role: Role }>('PATCH', `/roles/${id}`, input),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/roles/${id}`),
    permissions: (id: string) => request<{ role: Role; permissions: ResourcePermissions[] }>('GET', `/roles/${id}/permissions`),
    toggle: (id: string, resource: string, action: PermissionAction) => request<{ granted: boolean }>('POST', `/roles/${id}/permissions/toggle`, { resource, action }),
  },
  users: {
    list: () => request<{ users: User[] }>('GET', '/users'),
    access: () => request<AccessStatus>('GET', '/users/access'),
    invite: (input: { email: string; name?: string; role_id: string }) => request<InviteResult>('POST', '/users/invite', input),
    resendInvite: (id: string) => request<InviteResult>('POST', `/users/${id}/invite`),
    inviteFromWaitlist: (input: { ids: string[]; role_id: string }) => request<{ results: WaitlistInviteResult[] }>('POST', '/users/invite-from-waitlist', input),
    setRole: (id: string, role_id: string) => request<{ user: User }>('PATCH', `/users/${id}`, { role_id }),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/users/${id}`),
    /** Store-review switch (Settings → Usuários → Revisão). `days: null` turns it off. 400 REVIEW_ADMIN
     *  ("A conta de revisão não pode ser admin.") when the target is an admin. `revoked_devices` is how
     *  many of the target's active devices were actually revoked (a failing one is skipped, not fatal). */
    setReview: (id: string, input: { days: 1 | 3 | 7 | null; revoke_devices?: boolean }) => request<{ user: User; revoked_devices: number }>('POST', `/users/${id}/review`, input),
    /** The target user's own devices and device trail, for the review panel. `can_enrol` is the
     *  server's own read of the target's role grants (`devices:create`) — the BETA-role note follows
     *  it instead of guessing from a role name or a permissions list this endpoint never sent. 503
     *  MOBILE_DISABLED when this server has no mobile app configured. */
    devices: (id: string) => request<{ devices: Device[]; events: DeviceEventView[]; can_enrol: boolean }>('GET', `/users/${id}/devices`),
    revokeDevice: (id: string, deviceId: string) => request<{ device: Device }>('DELETE', `/users/${id}/devices/${deviceId}`),
  },
  apiTokens: {
    /** One page, newest first (TER-1191); `before` is the `next` of the previous page. */
    list: (filter: ApiTokenFilter = {}, before?: string | null) =>
      request<ApiTokensPage>('GET', `/api-tokens?${securityEventQuery({ ...filter, before: before ?? undefined })}`),
    facets: () => request<ApiTokenFacets>('GET', '/api-tokens/facets'),
    /** "Revogar inativos": the system tokens unused for the server's idle period; never the person's own. */
    revokeIdle: () => request<{ revoked: number }>('DELETE', '/api-tokens/idle'),
    create: (input: { name: string; scopes: ApiTokenScope[]; expires_in_days: number | null }) => request<CreatedApiToken>('POST', '/api-tokens', input),
    revoke: (id: string) => request<{ api_token: ApiToken }>('DELETE', `/api-tokens/${id}`),
    /** The token's MCP calls (metadata only), newest first; the server keeps `retention_days`. */
    events: (id: string) => request<{ events: ApiTokenEvent[]; retention_days: number }>('GET', `/api-tokens/${id}/events`),
  },
  /** "Runs da API" in Progresso (TER-1176, flag `runs_api`): the signed-in person's own runs, newest first. */
  runs: {
    list: (params: { project?: string; limit?: number } = {}) => {
      const qs = new URLSearchParams(Object.entries(params).filter((e) => e[1] !== undefined).map(([k, v]) => [k, String(v)])).toString();
      return request<{ runs: ApiRun[] }>('GET', `/runs${qs ? `?${qs}` : ''}`);
    },
  },
  /** Settings → Auditoria (TER-577): the instance's security trail, for admins. */
  securityEvents: {
    list: (filter: SecurityEventFilter, before?: string | null) =>
      request<SecurityEventsPage>('GET', `/security-events?${securityEventQuery({ ...filter, before: before ?? undefined })}`),
    /** A plain link (the browser downloads it with the session cookie); the export goes on the trail. */
    exportUrl: (filter: SecurityEventFilter, format: 'csv' | 'json') => `/api/security-events/export?${securityEventQuery({ ...filter, format })}`,
  },
  /** Settings → Recursos em teste (TER-1040): feature flags, for admins. */
  featureFlags: {
    list: () => request<{ flags: FeatureFlagInfo[] }>('GET', '/feature-flags'),
    set: (key: FeatureFlagKey, enabled: boolean) => request<{ key: FeatureFlagKey; enabled: boolean }>('PUT', `/feature-flags/${key}`, { enabled }),
    /** 404 when no account has this e-mail */
    setOverride: (key: FeatureFlagKey, email: string, enabled: boolean) => request<{ overrides: FeatureFlagOverride[] }>('PUT', `/feature-flags/${key}/overrides`, { email, enabled }),
    removeOverride: (key: FeatureFlagKey, userId: string) => request<null>('DELETE', `/feature-flags/${key}/overrides/${userId}`),
  },
  /** Configurações → Contatos de empresas: the /enterprise form's messages (instance admins only, 403 otherwise). */
  contactRequests: {
    list: () => request<{ requests: ContactRequest[] }>('GET', '/contact'),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/contact/${id}`),
  },
  waitlist: {
    list: () => request<{ entries: WaitlistEntry[] }>('GET', '/waitlist'),
    remove: (id: string) => request<{ ok: true }>('DELETE', `/waitlist/${id}`),
  },
  /** Settings → Aparelhos: the signed-in user's own phones, never a "viewing as" scope. */
  devices: {
    requests: () => request<{ requests: DeviceRequestView[] }>('GET', '/devices/requests'),
    /** 409 DEVICE_LIMIT ("Revogue um aparelho antes") once 5 devices are already active */
    approve: (id: string) => request<{ request: DeviceRequestView }>('POST', `/devices/requests/${id}/approve`, {}),
    deny: (id: string) => request<{ request: DeviceRequestView }>('POST', `/devices/requests/${id}/deny`, {}),
    list: () => request<{ devices: Device[] }>('GET', '/devices'),
    rename: (id: string, name: string) => request<{ device: Device }>('PATCH', `/devices/${id}`, { name }),
    revoke: (id: string) => request<{ device: Device }>('DELETE', `/devices/${id}`),
    /** A sample push to one of my own active devices (TER-913). 409 NO_PUSH_TOKEN, 429 PUSH_TEST_RATE_LIMITED. */
    testPush: (id: string, input: { kind: PushTestKind; delay_seconds: number }) => request<PushTestResult>('POST', `/devices/${id}/test-push`, input),
    events: () => request<{ events: DeviceEventView[] }>('GET', '/devices/events'),
    summary: () => request<DevicesSummary>('GET', '/devices/summary'),
  },
  /** A Claude Code tab read as a conversation (TER-1003): its transcript relayed by the server, never stored. */
  tabChat: {
    /** A page of the conversation, read backward from `before` (the newest when absent), with the tab's open cards. */
    page: (id: string, before?: string | null) => request<TabChatPage>('GET', `/tab-chat/${id}/chat${before ? `?before=${encodeURIComponent(before)}` : ''}`),
    /** Types the text into the tab as the person's (TER-851). 409 WAITING_PERMISSION while a dialog waits for an answer. */
    send: (id: string, text: string) => request<{ sent: true }>('POST', `/tab-chat/${id}/chat/messages`, { text }),
    /** Interrupt (Esc), cycle the mode (Shift+Tab; answers the mode the footer shows), `/clear`, `/compact`. */
    action: (id: string, action: TabChatAction) => request<{ done: true; mode: string | null }>('POST', `/tab-chat/${id}/chat/actions`, { action }),
    /** The last lines of the pane, plain text ("Ver tela"). */
    screen: (id: string, lines = 120) => request<{ text: string }>('GET', `/tab-chat/${id}/screen?lines=${lines}`),
    /** "Iniciar sessão" (TER-1094): the accounts the tab's agent can start with. */
    agentOptions: (id: string) => request<TabAgentOptions>('GET', `/tab-chat/${id}/agent`),
    /** Starts the agent in the tab, or in a new tab when its pane is busy; no account = the suggested one. */
    startAgent: (id: string, accountId?: string) => request<StartTabAgentResult>('POST', `/tab-chat/${id}/agent`, accountId ? { account_id: accountId } : {}),
  },
  tabs: {
    rename: (id: string, name: string) => request<{ tab: Tab }>('PATCH', `/tabs/${id}`, { name }),
    remove: (id: string) => request<{ ok: true; killed: boolean }>('DELETE', `/tabs/${id}`),
    update: (id: string, input: { name?: string; simulator_udid?: string | null }) => request<{ tab: Tab }>('PATCH', `/tabs/${id}`, input),
    screenshotUrl: (id: string) => `/api/tabs/${id}/simulator/screenshot`,
    /** types text into the tab's tmux session (and presses Enter) — no terminal attached needed */
    input: (id: string, text: string, enter = true) => request<{ ok: true; tab: Tab }>('POST', `/tabs/${id}/input`, { text, enter }),
    /** the user focused this tab: clears its "needs you" flag if it had one (idempotent) */
    seen: (id: string) => request<{ tab: Tab }>('POST', `/tabs/${id}/seen`),
    /** resumes a rate-limited tab's Claude session on another account (or the server's own pick); 409 with a pt-BR `message` */
    swapAccount: (id: string, accountId?: string) =>
      request<{ from: { id: string; label: string } | null; to: { id: string; label: string } }>('POST', `/tabs/${id}/account-swap`, accountId ? { account_id: accountId } : {}),
    events: (id: string, limit = 50) => request<{ events: TabEvent[] }>('GET', `/tabs/${id}/events?limit=${limit}`),
    /** writes the file to ~/.cache/termhub/paste/ on the tab's machine and returns its path */
    pasteFile: (id: string, file: Blob, name?: string) =>
      request<{ path: string; bytes: number; mime: string }>('POST', `/tabs/${id}/paste-file${name ? `?name=${encodeURIComponent(name)}` : ''}`, new Blob([file], { type: 'application/octet-stream' })),
  },
  uploads: {
    list: () => request<{ machines: UploadMachineStatus[]; files: UploadEntry[] }>('GET', '/uploads'),
    remove: (machineId: string, name: string) => request<{ ok: true; existed: boolean }>('DELETE', `/uploads/${machineId}/${encodeURIComponent(name)}`),
  },
  transcriptions: {
    config: () => request<{ enabled: boolean }>('GET', '/transcriptions/config'),
    /**
     * The blob keeps its recorder mime type (audio/webm, audio/mp4...) so the server can decode it;
     * `seconds` is the recorded length, which the server turns into a time estimate.
     */
    create: (audio: Blob, seconds: number, onProgress?: (fraction: number) => void) =>
      upload<{ transcription: Transcription }>(`/transcriptions?seconds=${Math.round(seconds)}`, audio, onProgress),
    get: (id: string) => request<{ transcription: Transcription }>('GET', `/transcriptions/${id}`),
  },
};
