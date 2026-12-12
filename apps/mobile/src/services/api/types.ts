// The `MobileApi` port (design spec §4): one method per route of P§6, typed by the contract's
// zod-inferred types. `HttpMobileApi` (`client.ts`) is the one implementation that talks to a
// real (or mocked) server through a `Transport`.
import type {
  AccountDeletionBody,
  AiLoginResumeResponse,
  AiLoginStartResponse,
  AiLoginStatusResponse,
  AiLoginSubmitResponse,
  PushSettings,
  PushTestBody,
  PushTestResponse,
  AccountDeletionStatus,
  TChallengeBody,
  TChallengeResponse,
  TChatAttachment,
  TChatEvent,
  TChatGrantListResponse,
  TChatMemory,
  TChatMemoryPatchBody,
  TChatProjectsResponse,
  TChatResponse,
  TDecisionsResponse,
  TDeviceActivateBody,
  TDeviceActivateResponse,
  TDevicePollResponse,
  TDeviceRequestBody,
  TDeviceRequestResponse,
  TDeviceSelf,
  THostOptionsResponse,
  TLessonForgetResponse,
  TLessonItem,
  TLessonsResponse,
  TMeResponse,
  TMemoryRule,
  TMemoryRulesResponse,
  TMobileBatchDecisionBody,
  TLegalStatus,
  TDecisionChallengesBody,
  TDecisionChallengesResponse,
  TMobileDecisionBody,
  TMobileMessageBody,
  TNotesResponse,
  TChatDecision,
  TConciergeNote,
  TMemoryReplacementsResponse,
  TMemoryStatus,
  TNotificationsResponse,
  TProgressResponse,
  TAutomationSetup,
  TPauseState,
  TProjectReposResponse,
  TProjectAi,
  TProjectAiResponse,
  TSendAccepted,
  TSetHostBody,
  TStartSessionBody,
  TStartSessionResponse,
  TSubagentView,
  TWatchView,
  TTabActionResponse,
  TTabChatAction,
  TTabChatFrame,
  TTabChatPage,
  TFilePreviewQuery,
  TFilePreviewResponse,
  TFileRecentResponse,
  TTabFileResponse,
  TTabScreenResponse,
  TInstallHooksResponse,
  TStartTabAgentBody,
  TStartTabAgentResponse,
  TTabAgentOptions,
  TSessionStartOptions,
  TTabsResponse,
  TTabQuestionAnswerBody,
  TTabQuestionAutoAnswerCancelResponse,
  TTabQuestionDismissResponse,
  TTabQuestionEverywhereResponse,
  TNoteEditBody,
  TTabLimit,
  TTabQuestionScreenResponse,
  TTabSuggestionSendBody,
  TTokenBody,
  TTokenResponse,
  TTranscription,
  TTranscriptionConfigResponse,
  TSupportAttachment,
  TSupportProjectsResponse,
  TSupportTicket,
  TSupportTicketBody,
  TSupportDashboardTicket,
  TSupportRefuseResponse,
} from './contract';

/**
 * The device owns the key and signs every call itself (S§4 ruling): unlike the design spec's
 * `Auth`, there is no proof factory here — the client computes `htm`/`htu`/`ath` and signs the
 * DPoP proof internally, so callers only ever hand it a token.
 */
export type Auth = { accessToken: string };

/** A file on the phone, as the pickers hand it over: the upload task streams it from `uri`. */
export type UploadFile = { uri: string; name: string; mime: string };

export interface MobileApi {
  readonly mode: 'mock' | 'http';

  /** Drops the token the last renewal produced, so a relock or wipe can never have a later
   * `TOKEN_EXPIRED` quietly reuse it (the session store calls this). */
  forgetTokens(): void;

  // enrolment (P§4)
  requestDevice(body: TDeviceRequestBody): Promise<TDeviceRequestResponse>;
  pollRequest(requestId: string, requestSecret: string): Promise<TDevicePollResponse>;
  activate(body: TDeviceActivateBody): Promise<TDeviceActivateResponse>;

  // session (P§5)
  challenge(body: TChallengeBody): Promise<TChallengeResponse>;
  token(body: TTokenBody): Promise<TTokenResponse>;
  me(auth: Auth): Promise<TMeResponse>;
  deviceSelf(auth: Auth): Promise<TDeviceSelf>;
  revokeSelf(auth: Auth): Promise<void>;
  setPushToken(auth: Auth, token: string): Promise<void>;
  /** A sample push to this device (TER-913). 409 NO_PUSH_TOKEN, 429 PUSH_TEST_RATE_LIMITED. */
  pushTest(auth: Auth, body: PushTestBody): Promise<PushTestResponse>;
  /** The account's opt-in pushes (TER-925). */
  pushSettings(auth: Auth): Promise<PushSettings>;
  setPushSettings(auth: Auth, body: PushSettings): Promise<PushSettings>;

  // account deletion (TER-720): the only routes, besides the session ones, that answer while a
  // deletion is pending — every other one is `403 ACCOUNT_PENDING_DELETION` until it is cancelled.
  accountDeletion(auth: Auth): Promise<AccountDeletionStatus>;
  /** Needs a PIN proof over a decision challenge for `ACCOUNT_DELETION_ACTION_ID`, signed with
   * `delete_account`. Same errors as an approval (PIN_INVALID, DEVICE_LOCKED, DEVICE_REVOKED,
   * CHALLENGE_INVALID), plus `409 LAST_ADMIN`. */
  requestAccountDeletion(auth: Auth, body: AccountDeletionBody): Promise<AccountDeletionStatus>;
  cancelAccountDeletion(auth: Auth): Promise<AccountDeletionStatus>;

  // legal acceptance (TER-742): the Terms and Privacy Policy versions in force still to accept.
  // A server that predates them answers 404; the app reads that as nothing pending.
  legalStatus(auth: Auth): Promise<TLegalStatus>;
  /** Records the acceptance of `versionIds` (channel `mobile`, set by the server); answers the new status. */
  acceptLegal(auth: Auth, versionIds: string[]): Promise<TLegalStatus>;

  // chat (P§6, §6.1)
  chatProjects(auth: Auth): Promise<TChatProjectsResponse>;
  /** Pins or unpins a project in the person's Favoritos, the web sidebar's group (TER-541). */
  setProjectFavorite(auth: Auth, projectId: string, favorite: boolean): Promise<void>;
  chat(auth: Auth, projectId: string | null): Promise<TChatResponse>;
  hostOptions(auth: Auth): Promise<THostOptionsResponse>;
  setHost(auth: Auth, body: TSetHostBody): Promise<void>;
  sendMessage(auth: Auth, body: TMobileMessageBody): Promise<TSendAccepted>;
  reset(auth: Auth, projectId: string | null): Promise<void>;
  /** "Compactar" (TER-1152): `202` once it started; its end comes over the socket (`compact`, `context`). */
  compact(auth: Auth, projectId: string | null): Promise<void>;
  decide(auth: Auth, actionId: string, body: TMobileDecisionBody): Promise<void>;
  /** A grouped confirmation: every approval carries its own proof, all checked before anything is
   * decided (a wrong PIN is a 401 and leaves the whole batch pending). */
  decideMany(auth: Auth, body: TMobileBatchDecisionBody): Promise<void>;
  /** One decision challenge per action of a grouped confirmation, in one call (TER-530). */
  decisionChallenges(auth: Auth, body: TDecisionChallengesBody): Promise<TDecisionChallengesResponse>;
  /** "Revogar" a trusted tab (no PIN: it only takes power away). 404 unknown, 409 already revoked. */
  revokeGrant(auth: Auth, grantId: string): Promise<void>;
  /** "Permissões do chat": active grants (no paging) or the ended/expired/revoked history (paged,
   * newest first) — tab, project and standing grants together (`HttpMobileApi` always asks `kinds=all_standing`). */
  listGrants(auth: Auth, q: { state: 'active' | 'ended'; cursor?: string | null }): Promise<TChatGrantListResponse>;
  /** Answers a tab's question from its card — no PIN (spec 2026-09-25 §2). 409 `TAB_PROMPT_CHANGED`
   * when the tab moved on, 404 unknown. */
  answerTabQuestion(auth: Auth, questionId: string, body: TTabQuestionAnswerBody): Promise<void>;
  /** "Cancelar" on a countdown (concierge memory spec 2026-09-26 §6): nothing is sent, the proposed
   * answer stays on the card as its own pre-selection. No PIN. 404 for another user's card, 409
   * `NOT_SCHEDULED` when no countdown runs (already sent, failed, cancelled, or never scheduled). */
  cancelAutoAnswer(auth: Auth, questionId: string): Promise<TTabQuestionAutoAnswerCancelResponse>;
  /** "Dispensar" (TER-1140): takes the card off the pending list, the tab is not touched. No PIN. */
  dismissTabQuestion(auth: Auth, questionId: string): Promise<TTabQuestionDismissResponse>;
  /** "Vale para todos os projetos" (TER-1319): the other project's decisions and notes that pre-selected
   *  this card now hold in every project. No body, no PIN. */
  tabQuestionEverywhere(auth: Auth, questionId: string): Promise<TTabQuestionEverywhereResponse>;
  /** The tab's last lines, live, for a permission card; 409 once the question is closed. */
  tabQuestionScreen(auth: Auth, questionId: string): Promise<TTabQuestionScreenResponse>;
  /** Sends a tab's suggestion, as edited — no PIN. 409 `TAB_PROMPT_CHANGED` when the tab's prompt changed, 404 unknown. */
  sendTabSuggestion(auth: Auth, suggestionId: string, body: TTabSuggestionSendBody): Promise<void>;
  /** "Dispensar": closes the card, the tab is not touched. Idempotent; 404 unknown. */
  dismissTabSuggestion(auth: Auth, suggestionId: string): Promise<void>;
  /** A usage-limit card's answer (spec 2026-09-30 project AI accounts §7.2) — no PIN: the account to swap
   * the tab to, or `null` for "Esperar". Answers the card as it now stands. 409 with a pt-BR `error` when
   * the swap failed (the card stays open), 404 unknown. */
  answerTabLimit(auth: Auth, limitId: string, accountId: string | null): Promise<TTabLimit>;
  /** "Cancelar" on a subagent's row (spec 2026-09-26 panel §5.4) — no PIN. Answers the row now
   * `stopping`; the panel's own update arrives over the socket. 404 unknown, 409 `SUBAGENT_NOT_RUNNING`
   * (already at rest) or `SUBAGENT_GONE` (its process is no longer around to ask). */
  cancelSubagent(auth: Auth, subagentId: string): Promise<TSubagentView>;
  /** "Cancelar" on a watch of the "Acompanhando" strip (TER-1099) — no PIN, like revoking a grant: it only
   * takes something away. Answers the watch as it ended; the scope's `watches` event follows. 404 unknown,
   * another user's or already closed. */
  cancelWatch(auth: Auth, watchId: string): Promise<TWatchView>;
  /** "Perguntar o status agora" (TER-1141) — no PIN: wakes the concierge to say how the watch stands; it
   * stays open. `watchId` null is "status de tudo" for `projectId`'s scope. Answers the scope's watches.
   * 404 unknown or closed; 429 `PING_TOO_SOON` within 30 s. */
  pingWatch(auth: Auth, watchId: string | null, projectId: string | null): Promise<TWatchView[]>;

  // the project's AI accounts and models (spec 2026-09-30 project AI accounts §8)
  /** The project's accounts (ids, priority order) and default models, with every account its linked
   * machines offer. 404 outside the person's scope. */
  getProjectAi(auth: Auth, projectId: string): Promise<TProjectAiResponse>;
  /** Saves them; answers the same shape. 400 with a pt-BR `error` for an account or model the server refuses. */
  saveProjectAi(auth: Auth, projectId: string, ai: TProjectAi): Promise<TProjectAiResponse>;

  // Trabalho automático (spec 2026-10-04)
  /** The project's automation block, whole (the app sends it back as it got it). 404 outside the scope. */
  getAutomationSetup(auth: Auth, projectId: string): Promise<TAutomationSetup>;
  /** Saves the block. Turning it on, or raising the level to deploy/release, needs `proof` (a PIN proof over a
   * decision challenge for `automationSetupActionId(projectId)`, signed `automation_setup`): without one the
   * server answers 401 `PIN_REQUIRED`. Lowering the level or turning off never asks. `timeZone` (TER-974): the
   * phone's zone, sent with a summary hour so the daily summary runs on the person's clock. */
  saveAutomationSetup(auth: Auth, projectId: string, automation: TAutomationSetup, proof?: { challenge: string; pin_proof: string }, timeZone?: string): Promise<TAutomationSetup>;
  /** TER-1061: the project's repositories (level, presence per linked machine), read-only. 404 outside the
   * scope, and from a server that predates it (the app then shows no repositories). */
  getProjectRepos(auth: Auth, projectId: string): Promise<TProjectReposResponse>;
  /** Tags or untags a card for automatic work; answers the tag as it now stands. No PIN. 404 outside the scope. */
  setCardAuto(auth: Auth, taskId: string, auto: boolean): Promise<boolean>;
  /** The pause switch ("Pausar tudo"): the person's pause and the projects paused on their own. */
  getPauseState(auth: Auth): Promise<TPauseState>;
  /** Pauses `scope` (`all` or a project id); answers when. `interrupt` asks to stop the tabs running now. No PIN. */
  pauseAutomation(auth: Auth, scope: string, interrupt?: boolean): Promise<string>;
  /** Lifts a pause. No PIN: the app confirms before calling it. */
  resumeAutomation(auth: Auth, scope: string): Promise<void>;

  // "Refazer login" of an AI CLI account (TER-1047, spec 2026-10-08). Only the machine's owner may start or
  // continue a flow (403 otherwise); every error carries the server's own sentence.
  /** The login state of every account in scope; `refresh` asks the machines again. */
  aiLoginStatus(auth: Auth, refresh?: boolean): Promise<AiLoginStatusResponse>;
  /** Runs the CLI's login in a hidden session on the machine and answers the page to open (and Codex's
   * device code). 400 `UNSUPPORTED_*`, 409 `AGENT_OUTDATED`, 503 when the machine cannot be reached. */
  startAiLogin(auth: Auth, accountId: string): Promise<AiLoginStartResponse>;
  /** Claude: the code the page showed; Codex: `null` ("Já autorizei"). `ok: false` names why. */
  submitAiLogin(auth: Auth, accountId: string, loginId: string, code: string | null): Promise<AiLoginSubmitResponse>;
  /** Leaving before the end: the server kills the hidden session. */
  cancelAiLogin(auth: Auth, accountId: string, loginId: string): Promise<void>;
  /** TER-1212: hides the account's banner on every screen until its login is seen working again. */
  dismissAiLogin(auth: Auth, accountId: string): Promise<void>;
  /** TER-1212: "Remover conta": removes the account's record from termhub (the CLI login on the machine stays). */
  removeAiAccount(auth: Auth, accountId: string): Promise<void>;
  /** Types `continue` into each tab still stuck on this account's login error; answers the ones it did. */
  resumeAiLoginTabs(auth: Auth, accountId: string, tabIds: string[]): Promise<AiLoginResumeResponse>;

  // support portal (TER-1281): an organization's routes, gated by the membership; 404 for any other organization
  // and everywhere while `organizations` is off.
  /** The organization's projects that take tickets. */
  supportProjects(auth: Auth, orgId: string): Promise<TSupportProjectsResponse['projects']>;
  /** The person's own tickets in the organization, newest first. */
  supportTickets(auth: Auth, orgId: string): Promise<TSupportTicket[]>;
  /** Streams the file as the raw body, unbound until the ticket is sent. 413 ATTACHMENT_TOO_LARGE / ATTACHMENT_QUOTA. */
  uploadSupportAttachment(auth: Auth, orgId: string, file: UploadFile, onProgress?: (fraction: number) => void): Promise<TSupportAttachment>;
  /** Only while unsent: 404 unknown, 409 once sent. */
  deleteSupportAttachment(auth: Auth, orgId: string, id: string): Promise<void>;
  /** 400 SUPPORT_PROJECT / SUPPORT_ATTACHMENT, 429 SUPPORT_RATE. */
  createSupportTicket(auth: Auth, orgId: string, body: TSupportTicketBody): Promise<TSupportTicket>;
  // the approvers' dashboard (TER-1294): admins and approvers of the organization; 403 for a collaborator.
  /** Every ticket of the organization, with its triage, PR and CI. */
  supportDashboard(auth: Auth, orgId: string): Promise<TSupportDashboardTicket[]>;
  /** Needs a PIN proof over a decision challenge for `supportApproveActionId(id)`, signed `support_approve`
   * (401 PIN_REQUIRED without). 409 SUPPORT_DECIDED / SUPPORT_NOT_HELD / SUPPORT_CLOSED. */
  approveSupportTicket(auth: Auth, orgId: string, id: string, proof: { challenge: string; pin_proof: string }): Promise<TSupportDashboardTicket>;
  /** No PIN. 409 SUPPORT_DECIDED / SUPPORT_CLOSED. */
  refuseSupportTicket(auth: Auth, orgId: string, id: string, reason: string): Promise<TSupportRefuseResponse>;

  // attachments (spec 2026-09-26 §5.3, §5.6)
  /** Streams the file as the raw body; `onProgress` is 0..1. 415 ATTACHMENT_TYPE, 413 ATTACHMENT_TOO_LARGE / ATTACHMENT_QUOTA. */
  uploadAttachment(auth: Auth, file: UploadFile, projectId: string | null, onProgress?: (fraction: number) => void): Promise<TChatAttachment>;
  /** Only while unsent: 404 unknown, 409 once it was sent with a message. */
  deleteAttachment(auth: Auth, id: string): Promise<void>;
  /** A transcription whisper could not do goes back to the queue (TER-1035): answers the row pending; 409 when a retry cannot help. */
  retryAttachment(auth: Auth, id: string): Promise<TChatAttachment>;
  /** The download url plus the headers a `<Image source>` needs to fetch it (bearer and a fresh DPoP proof). */
  attachmentSource(auth: Auth, id: string): Promise<{ uri: string; headers: Record<string, string> }>;

  // voice (P§6 `/transcriptions`, guarded `terminals`; `routes/m-transcriptions.ts`)
  /** Whether the server transcribes audio at all (whisper configured). */
  transcriptionConfig(auth: Auth): Promise<TTranscriptionConfigResponse>;
  /** Uploads a clip (a `file://` URI, one of the server's accepted audio types) as the raw body;
   * `seconds` is the recorded length (at most 300). Answers the accepted job, to be polled with
   * `transcription` until `done` or `error`. 400 for an empty clip or a mime the server refuses,
   * 429 past 10 uploads per 10 min. */
  transcribe(auth: Auth, fileUri: string, mime: string, seconds: number, onProgress?: (fraction: number) => void): Promise<TTranscription>;
  transcription(auth: Auth, id: string): Promise<TTranscription>;

  // "Memória do chat" (spec 2026-09-26 §4.6/§5.2, concierge memory D8/D12): the twin of the web's
  // `chatDecisions` / `forgetChatDecision` / `chatMemory` / `setChatMemory` / `chatNotes` /
  // `forgetChatNote`. No PIN.
  /** Newest first, 50 per page; `q` filters question/answer/project, `cursor` is `next_cursor`. */
  chatDecisions(auth: Auth, q?: string, cursor?: string | null): Promise<TDecisionsResponse>;
  /** Idempotent and silent about whether `id` ever existed or was someone else's — always 204. */
  forgetChatDecision(auth: Auth, id: string): Promise<void>;
  chatMemory(auth: Auth): Promise<TChatMemory>;
  /** A plain boolean is the same as `{ enabled: boolean }` (the pre-D8 shape every caller still
   *  uses); `{ enabled?, autodecide? }` is the D8 shape for "Responder sozinho quando houver
   *  precedente" — the server refuses a body with neither key. */
  setChatMemory(auth: Auth, body: boolean | TChatMemoryPatchBody): Promise<TChatMemory>;
  /** `POST chat/focus` (TER-642): whether termhub is in focus on this app launch (`clientId`), sent on
   *  every change and as a heartbeat — an automatic answer's countdown only runs while it is. */
  reportChatFocus(auth: Auth, clientId: string, focused: boolean): Promise<void>;
  /** "Anotações do concierge" (spec D12/§8): newest first, 50 per page, `cursor` is `next_cursor`;
   *  `scope: 'user'` (TER-1319, "Perfil") lists only the notes that hold in every project. */
  chatNotes(auth: Auth, cursor?: string | null, scope?: 'user'): Promise<TNotesResponse>;
  /** TER-1319 (owner profile): where a note holds (`user` = every project) and/or its decision. Answers the
   *  note as its list shows it; 409 `NOTE_SCOPE_REFUSED` for a note that cannot take that scope. */
  editChatNote(auth: Auth, id: string, body: TNoteEditBody): Promise<TConciergeNote>;
  /** Idempotent and silent about whether `id` ever existed, was someone else's, or was some other
   *  memory kind — always 204. */
  forgetChatNote(auth: Auth, id: string): Promise<void>;
  /** "Desatualizada" / "Errada" / "Substituída por…" (TER-1013); `current` is "Desfazer". Answers the
   *  item as its list shows it; 404 for another user's row, 400/409 for a replacement the server refuses. */
  setChatDecisionStatus(auth: Auth, id: string, status: TMemoryStatus, supersededBy?: string): Promise<TChatDecision>;
  setChatNoteStatus(auth: Auth, id: string, status: TMemoryStatus, supersededBy?: string): Promise<TConciergeNote>;
  /** "Substituída por…"'s picker: the user's current decisions and notes matching `q`, never `exclude`. */
  chatMemoryReplacements(auth: Auth, q: string, exclude: string): Promise<TMemoryReplacementsResponse>;
  /** "Lições" (spec 2026-09-27 failure lessons §6/§8): the twin of the web's
   *  `api.chat.lessons.list`/`verify`/`unverify`/`forget`. Newest `source_at` first, 50 per page;
   *  `q` filters title/text, `cursor` is `next_cursor`. No PIN. */
  chatLessons(auth: Auth, q?: string, cursor?: string | null): Promise<TLessonsResponse>;
  /** "Verificar": 404 for another user's row (or not a lesson at all), never a 403 that would
   *  confirm the id exists. */
  verifyChatLesson(auth: Auth, id: string): Promise<TLessonItem>;
  /** "Desfazer verificação": the inverse, same scope. */
  unverifyChatLesson(auth: Auth, id: string): Promise<TLessonItem>;
  /** "Esquecer": `note` is present only for a file-origin lesson, saying the file itself stays in
   *  the repository until a PR removes it. 404 for another user's row (or not a lesson at all). */
  forgetChatLesson(auth: Auth, id: string): Promise<TLessonForgetResponse>;
  /** "Regras vigentes" (TER-1010): the twin of the web's `api.chat.rules`. The server consolidates
   *  on this read, then answers the approved rules and the proposals waiting for the person. No PIN. */
  chatRules(auth: Auth): Promise<TMemoryRulesResponse>;
  /** "Aprovar": a rule is approved at once; a policy goes to `awaiting_confirmation` and asks one
   *  card per project in the chat. 409 when the proposal was already decided. */
  approveChatRule(auth: Auth, id: string): Promise<TMemoryRule>;
  /** "Recusar": the same proposal stays away for 180 days. */
  rejectChatRule(auth: Auth, id: string): Promise<TMemoryRule>;
  /** "Remover regra": an approved rule only (404 otherwise); its sources are current again. */
  removeChatRule(auth: Auth, id: string): Promise<void>;

  // notifications (P§9)
  notifications(auth: Auth, before?: string): Promise<TNotificationsResponse>;
  markRead(auth: Auth, id: string): Promise<void>;

  // progress panel (spec 2026-09-26 progress-panel D10)
  progress(auth: Auth, scope?: 'active' | 'all'): Promise<TProgressResponse>;

  // sessions: a terminal tab read as a conversation (spec 2026-10-01 tab chat §5.4, §5.5). Reads need
  // `terminals:read`, the rest `terminals:write`; a tab outside the person's scope is a 404.
  /** A file an agent wrote, read on its machine (spec 2026-10-04 file preview): the body, or why not.
   *  409 `AGENT_OUTDATED` when the machine's agent cannot read files yet. */
  filePreview(auth: Auth, q: TFilePreviewQuery): Promise<TFilePreviewResponse>;
  /** A project's recent Markdown files across its machines (spec 2026-10-04 recent Markdown files), and
   *  the machines left out with why. Names, sizes and dates only. */
  fileRecent(auth: Auth, projectId: string): Promise<TFileRecentResponse>;
  /** The terminal tabs of the person's projects, with each one's state and availability. */
  tabs(auth: Auth): Promise<TTabsResponse>;
  /** The machines "Nova sessão" can start on in the project, online or not, with each one's accounts (TER-1119). */
  sessionStartOptions(auth: Auth, projectId: string): Promise<TSessionStartOptions>;
  /** Starts an agent in a new tab of the project with `prompt` as its first message: on `machine_id` with
   *  `account_id` when given, else where and with what the project's accounts decide. */
  startSession(auth: Auth, body: TStartSessionBody): Promise<TStartSessionResponse>;
  /** The newest page of the conversation, or the one before `before` (an opaque cursor). */
  tabChat(auth: Auth, tabId: string, before?: string): Promise<TTabChatPage>;
  /** Types `text` into the tab. 409 `WAITING_PERMISSION` while the tab waits on a permission dialog. */
  sendTabMessage(auth: Auth, tabId: string, text: string): Promise<void>;
  /** Escape, Shift+Tab, `/clear` or `/compact`; `cycle_mode` answers the mode the footer shows then. */
  tabAction(auth: Auth, tabId: string, action: TTabChatAction): Promise<TTabActionResponse>;
  /** Saves a file on the tab's machine (raw body, its mime as content type); answers its path there. */
  uploadTabFile(auth: Auth, tabId: string, fileUri: string, name: string, mime: string): Promise<TTabFileResponse>;
  /** The last `lines` lines of the tab's pane, as plain text. */
  tabScreen(auth: Auth, tabId: string, lines?: number): Promise<TTabScreenResponse>;
  /** "Instalar hooks" on the machine (TER-1091), offered by a conversation empty because it never had them. Needs `machines:update`. */
  installMachineHooks(auth: Auth, machineId: string): Promise<TInstallHooksResponse>;
  /** The accounts "Iniciar sessão" can start the tab's agent with, and the one picked without asking (TER-1094). */
  tabAgentOptions(auth: Auth, tabId: string): Promise<TTabAgentOptions>;
  /** Starts the agent in the tab, or in a new tab when its shell is busy. 409 `ACCOUNT_CHOICE_REQUIRED` without
   *  `account_id` when no account is picked without asking, `ACCOUNT_REQUIRED` when the machine has none. */
  startTabAgent(auth: Auth, tabId: string, body: TStartTabAgentBody): Promise<TStartTabAgentResponse>;
  /** The tab's live socket (`/ws/m/tabs/:id`), opened from `after()` on every (re)connect. `onClose`'s
   * `final` is true for 4400, 4401, 4403 and 4404. A refused upgrade renews a stale token before the next
   * attempt, as `events` does. Returns the socket's `close`. */
  tabEvents(
    auth: () => Auth,
    tabId: string,
    handlers: { after(): string | null; onFrame(f: TTabChatFrame): void; onClose(code: number, final: boolean): void },
  ): () => void;

  // the socket (P§6.1): server -> client events, filtered by user on the server. `onReconnect`
  // fires on every (re)open, before `hello` arrives, so the store re-reads `GET chat` (no
  // replay, design spec §4.1); `onClose`'s `final` is true for the two terminal close codes
  // (`4400`, `4401`) — the socket is not reopened. `auth` may be a factory, read on every
  // (re)connect so a reconnect presents the current token; a refused upgrade (a close that never
  // opened — the server's HTTP 401 for an expired token, a bad proof or a revoked device) or a
  // `1008` close renews the token before the next attempt. Returns the socket's `close`.
  events(
    auth: Auth | (() => Auth),
    handlers: { onEvent(e: TChatEvent): void; onReconnect(): void; onClose(code: number, final: boolean): void },
  ): () => void;
}
