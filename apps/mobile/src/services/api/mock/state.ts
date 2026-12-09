// The mock "server"'s in-memory rows (design spec §4.2) and the `verify()` helper shared by
// every authenticated route. Nothing here is persisted: a fresh `createMockState()` is a fresh
// server, which is the point (§4.2's closing paragraph — a stale device must behave like a
// revoked one, not like a 404).
import { sha256 } from '@noble/hashes/sha2.js';
import { b64url, utf8 } from '../../crypto/encoding';
import type { P256Jwk } from '../../key/types';
import { verifyProof } from '../dpop';
import type { StandingGrantKind, TTabChatItem, TTabSummary, TChatAction, TChatAttachment, TChatConversation, TChatDecision, TChatGrant, TChatMessage, TConciergeNote, TDeviceInfo, TLegalVersion, TLessonItem, TMemoryRule, TNotificationRow, TAutomationSetup, TProjectAi, TProjectReposResponse, TSubagentView, TTabLimit, TTabQuestion, TTabSuggestion, TWatchView, TSupportAttachment, TSupportDashboardTicket, TSupportTicket } from '../contract';
import type { ConciergePushSettings } from '../contract';

/** Every non-2xx answer the mock throws (design spec ruling): mapped to the wire shape by
 * `transport.ts`. `error` is pt-BR text; `extra` carries `attempts_left` / `retry_after`, spread
 * into the body verbatim and mirrored onto a `Retry-After` header when `retry_after` is present. */
export class WireError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly error: string,
    readonly extra?: Record<string, unknown>
  ) {
    super(error);
    this.name = 'WireError';
  }
}

export type MockDeviceRequestStatus = 'pending' | 'approved' | 'denied' | 'activated';

export interface MockDeviceRequest {
  id: string;
  email: string;
  publicKey: P256Jwk;
  device: TDeviceInfo;
  appVersion: string;
  /** sha256 hex of the request secret — the secret itself is never stored (ruling 8). */
  secretHash: string;
  code: string;
  status: MockDeviceRequestStatus;
  createdAt: number;
  expiresAt: number;
  /** Set once `approve()` moves the row to `approved`; undefined before that. */
  activateUntil?: number;
}

export interface MockDevice {
  id: string;
  userId: string;
  email: string;
  jwk: P256Jwk;
  pinSecret: Uint8Array;
  pinFailures: number;
  lockedUntil?: number;
  status: 'active' | 'revoked';
  revokedReason?: string;
  pushToken?: string;
  name: string;
  platform: 'ios' | 'android';
  model: string;
  os: string;
  createdAt: number;
}

export interface MockToken {
  deviceId: string;
  expiresAt: number;
}

export interface MockChallenge {
  deviceId: string;
  purpose: 'refresh' | 'decision';
  actionId?: string;
  expiresAt: number;
  used: boolean;
}

/** The fake socket (`mock/socket.ts`): registered in `state.sockets` for the lifetime of one
 * upgraded connection, so `broadcast`, `revokeDevice` and `controls.dropSocket` can all reach it
 * without knowing anything about the transport underneath. */
export interface MockSocket {
  deviceId: string;
  send(event: unknown): void;
  close(code: number): void;
}

/** A socket open on `/ws/m/tabs/:id` (spec 2026-10-01 tab chat §5.5): kept apart from `sockets`, which
 * carry the chat's events. */
export interface MockTabSocket {
  tabId: string;
  send(frame: unknown): void;
  close(code: number): void;
}

/** A terminal tab read as a conversation (`handlers/tabs.ts`): its summary, its session (null: no
 * transcript yet), the items of that session, oldest first, its mode and its pane's text. */
export interface MockTab {
  summary: TTabSummary;
  session: string | null;
  items: TTabChatItem[];
  mode: string | null;
  screen: string;
  /** With no session: why (TER-1091), `not_reported` when unset. `machines/:id/hooks` turns `no_hooks` into `not_reported`;
   *  `no_agent` (TER-1094) is a plain shell, which `tabs/:id/agent` turns into a new, empty session. */
  noSessionReason?: 'no_hooks' | 'not_reported' | 'transcript_missing' | 'no_agent';
}

/** `chat/projects`' rows minus the derived fields (`busy`, `pending_confirmations`,
 * `last_message_at`) — those are computed from `conversations`/`actions`/`busyProjects` at
 * request time rather than kept in sync by hand. */
export interface MockProject {
  id: string;
  name: string;
  key: string;
}

/** Field-for-field the wire shape of `ChatConversation` (contract `local.ts`) — the mock never
 * needs anything the app itself does not see. */
export type MockConversation = TChatConversation;

/** Field-for-field the wire shape of `ChatMessage` (contract `events.ts`). */
export type MockMessage = TChatMessage;

/** The wire shape of `ChatAction` (contract `local.ts`) plus `conversation_id`, which the app
 * never needs (actions arrive already scoped to one conversation) but the mock does, to route
 * `decision` events and to filter `GET chat`'s `actions` array. */
export interface MockAction extends TChatAction {
  conversation_id: string;
}

/** A trusted tab ("Permitir sempre nesta aba"): the wire shape plus what the server keeps beside
 * it — the conversation it belongs to and whether it was revoked. `GET chat` lists the ones of
 * that conversation still in force (not revoked, not expired). */
export interface MockGrant extends TChatGrant {
  conversation_id: string;
  revoked: boolean;
  /** When and whether a person revoked it — a reset revokes with `revoked_by_user: false`. */
  revoked_at: string | null;
  revoked_by_user: boolean;
}

/** A trusted project's board ("Permitir sempre neste projeto", design spec 2026-09-26 §7): the wire
 * shape (minus `project_name`, resolved at read time from `state.projects`) plus what the server
 * keeps beside it — the same shape as `MockGrant`, for the same reasons. */
export interface MockProjectGrant {
  id: string;
  conversation_id: string;
  project_id: string;
  /** `board` ("Permitir sempre neste projeto") or `all` ("Liberar tudo neste projeto", TER-325). */
  scope: 'board' | 'all';
  source_action_id: string | null;
  created_at: string;
  expires_at: string;
  revoked: boolean;
  revoked_at: string | null;
  revoked_by_user: boolean;
}

/** A standing grant ("Liberar sem prazo", spec 2026-09-28 TER-386): the wire shape (minus
 * `project_name`, resolved at read time) plus what the server keeps beside it — the conversation that
 * created it (it is not bound to it: a reset leaves it alone) and whether it was revoked. No expiry. */
export interface MockStandingGrant {
  id: string;
  conversation_id: string;
  project_id: string;
  kind: StandingGrantKind;
  source_action_id: string | null;
  created_at: string;
  revoked: boolean;
  revoked_at: string | null;
}

/** Field-for-field the wire shape of a notification row (contract `notifications.ts`). */
export type MockNotification = TNotificationRow;

/** "Memória do chat" (spec 2026-09-26 §4.6): field-for-field the wire shape of one remembered
 * decision (contract `chat.ts`'s `decisionViewSchema`) — the mock's single user owns every row, so
 * there is no `user_id` to keep here either. */
export type MockDecision = TChatDecision;

/** "Anotações do concierge" (spec D12): field-for-field the wire shape of one note (contract
 * `chat.ts`'s `conciergeNoteView`) — the mock's single user owns every row, so there is no
 * `owner_id` to keep here either. */
export type MockNote = TConciergeNote;

/** "Lições" (spec 2026-09-27 failure lessons §6/§8): field-for-field the wire shape of one lesson
 * (contract `chat.ts`'s `lessonItemSchema`) — the mock's single user owns every row, so there is no
 * `owner_id` to keep here either. */
export type MockLesson = TLessonItem;

/** "Regras vigentes" (TER-1010): field-for-field the wire shape of one rule or proposal (contract
 * `chat.ts`'s `memoryRuleSchema`) — the mock's single user owns every row. The mock does not
 * consolidate: its rows are seeded (`fixtures.ts`) and only change status through the routes. */
export type MockMemoryRule = TMemoryRule;

/** A tab's question (spec 2026-09-25): the wire shape plus the conversation it was pushed into. */
export type MockTabQuestion = TTabQuestion & { conversation_id: string };

/** A concierge subagent (spec 2026-09-26 panel §4): the wire shape plus the conversation it belongs
 * to (the mock filters `GET chat`'s `subagents` by it, like every other panel array). */
export type MockSubagent = TSubagentView & { conversation_id: string };

/** A tab's suggestion (spec 2026-09-25 tab suggestions): the wire shape plus the conversation it was pushed into. */
export type MockTabSuggestion = TTabSuggestion & { conversation_id: string };

/** A usage-limit card (spec 2026-09-30 project AI accounts §7.2): the wire shape plus the conversation it was pushed into. */
export type MockTabLimit = TTabLimit & { conversation_id: string };

/** A concierge watch (TER-1099): the wire shape plus its scope (`null` = the account-wide chat). Closed
 * rows stay, with `closed`, so a second cancel is a 404 as on the server. */
export type MockWatch = TWatchView & { project_id: string | null; closed: boolean };

/** An uploaded file (spec 2026-09-26): the wire shape plus what the server keeps beside it. */
export interface MockAttachment extends TChatAttachment {
  conversation_id: string;
  /** Set by the send that carried it; a sent attachment can neither be deleted nor sent again. */
  message_id: string | null;
}

/** A voice clip accepted by `POST transcriptions`: "transcribed" on its second poll. */
export interface MockTranscription {
  id: string;
  seconds: number;
  polls: number;
}

export interface MockState {
  requests: Map<string, MockDeviceRequest>;
  devices: Map<string, MockDevice>;
  tokens: Map<string, MockToken>;
  challenges: Map<string, MockChallenge>;
  /** Per-device jti window (P§5.2: replayed within 5 minutes is refused), value is the `iat`
   * (seconds) the jti was first seen at, used to prune entries older than the window. */
  jtis: Map<string, Map<string, number>>;
  sockets: Set<MockSocket>;
  /** Sessions (spec 2026-10-01 tab chat): the tabs by id, and the sockets open on them. */
  tabs: Map<string, MockTab>;
  tabSockets: Set<MockTabSocket>;

  projects: Map<string, MockProject>;
  /** The mock user's Favoritos (TER-541): pinned project ids, in order. Starts empty. */
  favorites: string[];
  conversations: Map<string, MockConversation>;
  /** Conversation id -> its messages, oldest first. */
  messages: Map<string, MockMessage[]>;
  actions: Map<string, MockAction>;
  /** Oldest first; revoked rows stay (a second revoke is a 409, as on the server). */
  grants: MockGrant[];
  /** "Permitir sempre neste projeto" grants (design spec 2026-09-26 §7): oldest first, revoked rows
   * stay, same rule as `grants`. */
  projectGrants: MockProjectGrant[];
  /** "Liberar sem prazo" grants (TER-386): oldest first, revoked rows stay, same rule as `grants`. */
  standingGrants: MockStandingGrant[];
  /** Oldest first; answered rows stay (a second answer is a 409, as on the server). */
  tabQuestions: MockTabQuestion[];
  /** Oldest first; closed rows stay (a second send is a 409, as on the server). */
  tabSuggestions: MockTabSuggestion[];
  /** Oldest first; closed rows stay (a second answer is a 409, as on the server). */
  tabLimits: MockTabLimit[];
  /** The concierge's watches ("Acompanhando", TER-1099), oldest first; cancelled rows stay `closed`. */
  watches: MockWatch[];
  /** The projects' AI accounts and models (spec 2026-09-30 project AI accounts §8), by project id; a
   * project with no entry has none chosen and no model set. */
  projectAi: Map<string, TProjectAi>;
  /** project id -> the saved automation block (absent = the server's default, off at `pr`) */
  automation: Map<string, TAutomationSetup>;
  /** project id -> its repositories (TER-1061); absent = none discovered */
  projectRepos: Map<string, TProjectReposResponse>;
  /** The pause switch: the person's "Pausar tudo" and the projects paused on their own (ISO times). */
  /** The mock person has a project with automatic work on (the pause switch shows). */
  hasAutomation: boolean;
  pause: { paused_at: string | null; projects: Array<{ id: string; paused_at: string }> };
  /** card id -> tagged for automatic work */
  cardAuto: Map<string, boolean>;
  /** Oldest first (push order); `GET chat` lists a conversation's own, `subagentView`'d. */
  subagents: MockSubagent[];
  attachments: Map<string, MockAttachment>;
  transcriptions: Map<string, MockTranscription>;
  /** Oldest first (push order); routes read it newest-first by reversing. */
  notifications: MockNotification[];
  /** The conversation currently "live" for a project (or, keyed by `null`, the account-wide
   * chat) — what `reset` swaps and every chat route reads to find "the" conversation. */
  activeConversation: Map<string | null, string>;
  /** Projects (or `null` for the account-wide chat) with a streaming reply in flight. */
  busyProjects: Set<string | null>;
  /** "Memória do chat" (spec 2026-09-26 §4.6): the mock's one user's remembered decisions, any
   * order (`GET decisions` sorts newest first) — "Esquecer" (`DELETE`) removes a row from here. */
  decisions: MockDecision[];
  /** The mock's one user's suggestion switch (`GET`/`PATCH memory`); defaults to `true`, like the
   * server's `chatSuggestions` column default. */
  chatMemoryEnabled: boolean;
  /** "Responder sozinho quando houver precedente" (spec D8); defaults to `false`, like the server's
   * `chatAutodecide` column default. */
  chatAutodecideEnabled: boolean;
  /** "Responder perguntas do Codex pelo chat"; defaults to `false`, like the server's column default. */
  chatCodexRepliesEnabled: boolean;
  chatClientContextEnabled: boolean;
  /** The chat's context meter limit (TER-1038); null = the model's window. */
  chatContextLimit: number | null;
  /** The automatic answer's thresholds pinned by hand (TER-642); null = the defaults. */
  chatAutoThresholds: { high: number; low: number } | null;
  /** "Anotações do concierge" (spec D12): the mock's one user's `record_decision` notes, any order
   * (`GET notes` sorts newest first) — "Esquecer" (`DELETE`) removes a row from here. */
  notes: MockNote[];
  /** "Lições" (spec 2026-09-27 failure lessons §6/§8): the mock's one user's `lesson` items, any
   * order (`GET lessons` sorts newest first) — "Esquecer" (`DELETE`) removes a row from here. */
  lessons: MockLesson[];
  /** "Regras vigentes" (TER-1010): every rule and proposal, any status, oldest first; `GET rules`
   * splits them into approved rules and proposals waiting for the person. */
  memoryRules: MockMemoryRule[];
  /** The mock user's pending account deletion (TER-720), milliseconds; `null` when none. While set,
   * every authenticated route but the account-deletion ones answers `403 ACCOUNT_PENDING_DELETION`. */
  accountDeletion: { requestedAt: number; scheduledAt: number } | null;
  /** The Terms / Privacy Policy versions in force the mock user has not accepted yet (TER-742).
   * Empty by default; a test seeds it with `controls.seedLegalPending`. */
  legalPending: TLegalVersion[];
  /** "Avisar quando uma aba terminar" (TER-925). */
  pushTabFinished: boolean;
  /** TER-1101: the concierge's notice rules. */
  conciergePush: ConciergePushSettings;
  /** Feature flags `GET me` sends for the mock user (TER-1040): all off, like a fresh server. */
  features: { subscriptions: boolean; organizations: boolean };
  /** TER-1281: the mock user's organizations (`GET me`, empty while `features.organizations` is off) and, when
   * set, the grants `GET me` sends instead of the mobile role's (`[]` makes a portal-only collaborator). */
  organizations: { id: string; name: string; role: 'admin' | 'approver' | 'collaborator' }[];
  permissions: string[] | null;
  /** The support portal: the projects that take tickets, by organization, and the tickets and uploads sent. */
  support: MockSupport;
  /** "Refazer login" (TER-1047): each AI account's login state (`ok` until a test sets otherwise), and
   * the flows started, by login id. */
  aiLoginStates: Map<string, string>;
  aiLoginFlows: Map<string, { accountId: string; needsCode: boolean }>;
  /** Accounts whose next login the machine's own browser finishes before any link shows (TER-1054). */
  aiLoginFinishOnMachine: Set<string>;
  /** TER-1212: accounts whose banner was dismissed, removed, or that nothing uses. */
  aiLoginDismissed: Set<string>;
  aiLoginRemoved: Set<string>;
  aiLoginUnused: Set<string>;
}

export function createMockState(): MockState {
  return {
    requests: new Map(),
    devices: new Map(),
    tokens: new Map(),
    challenges: new Map(),
    jtis: new Map(),
    sockets: new Set(),
    tabs: new Map(),
    tabSockets: new Set(),
    projects: new Map(),
    favorites: [],
    conversations: new Map(),
    messages: new Map(),
    actions: new Map(),
    grants: [],
    projectGrants: [],
    standingGrants: [],
    tabQuestions: [],
    tabSuggestions: [],
    tabLimits: [],
    watches: [],
    projectAi: new Map(),
    automation: new Map(),
    projectRepos: new Map(),
    hasAutomation: true,
    pause: { paused_at: null, projects: [] },
    cardAuto: new Map(),
    subagents: [],
    attachments: new Map(),
    transcriptions: new Map(),
    notifications: [],
    activeConversation: new Map(),
    busyProjects: new Set(),
    decisions: [],
    chatMemoryEnabled: true,
    chatAutodecideEnabled: false,
    chatCodexRepliesEnabled: false,
    chatClientContextEnabled: true,
    chatContextLimit: null,
    chatAutoThresholds: null,
    notes: [],
    lessons: [],
    memoryRules: [],
    accountDeletion: null,
    legalPending: [],
    pushTabFinished: false,
    conciergePush: { needs_you: true, done: true, quiet_start: null, quiet_end: null, group_minutes: 5 },
    features: { subscriptions: false, organizations: false },
    organizations: [],
    permissions: null,
    support: { projects: {}, tickets: [], attachments: new Map(), nextId: 1 },
    aiLoginStates: new Map(),
    aiLoginFlows: new Map(),
    aiLoginFinishOnMachine: new Set(),
    aiLoginDismissed: new Set(),
    aiLoginRemoved: new Set(),
    aiLoginUnused: new Set(),
  };
}

/** The support portal's data in the mock (TER-1281). */
export interface MockSupport {
  projects: Record<string, { id: string; name: string }[]>;
  /** The person's own tickets; the dashboard's fields (TER-1294) are filled when a test seeds them. */
  tickets: (TSupportTicket & { organization_id: string } & Partial<Omit<TSupportDashboardTicket, keyof TSupportTicket>>)[];
  attachments: Map<string, TSupportAttachment & { organization_id: string; sent: boolean }>;
  nextId: number;
}

/** Sends `event` to every open socket — there is only one mock user, so no per-user filtering is
 * needed (design spec §4.2 "Events"). */
export function broadcast(state: MockState, event: unknown): void {
  for (const socket of state.sockets) socket.send(event);
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** sha256 hex of a UTF-8 string — used to hash request secrets and access tokens for lookups
 * without ever keeping the clear value (ruling 8). */
export const sha256Hex = (s: string): string => toHex(sha256(utf8(s)));

export function bearerToken(headers: Record<string, string>): string | undefined {
  const auth = headers.authorization;
  if (!auth) return undefined;
  const m = /^Bearer (.+)$/.exec(auth);
  return m?.[1];
}

/** The externally-visible poll status (P§4.5): `denied`/`activated` and any expiry collapse to
 * `closed`, so a decoy and a real row are indistinguishable to whoever holds the secret. */
export function requestStatus(req: MockDeviceRequest, now: number): 'pending' | 'approved' | 'closed' {
  if (req.status === 'pending') return now > req.expiresAt ? 'closed' : 'pending';
  if (req.status === 'approved') return req.activateUntil !== undefined && now <= req.activateUntil ? 'approved' : 'closed';
  return 'closed';
}

/** Prunes jtis older than the 5-minute window, then claims `jti` for `deviceId` — returns `false`
 * on a replay (P§5.2). */
export function claimJti(state: MockState, deviceId: string, jti: string, nowSeconds: number): boolean {
  let bucket = state.jtis.get(deviceId);
  if (!bucket) {
    bucket = new Map();
    state.jtis.set(deviceId, bucket);
  }
  for (const [seenJti, seenAt] of bucket) {
    if (nowSeconds - seenAt > 300) bucket.delete(seenJti);
  }
  if (bucket.has(jti)) return false;
  bucket.set(jti, nowSeconds);
  return true;
}

export type VerifiedAuth = { device: MockDevice; token: string };

/**
 * The generic authenticated-route check (`me`, `devices/self`, `devices/self/revoke`,
 * `push-token`): bearer → token row, device (revoked or missing alike answer `DEVICE_REVOKED`),
 * DPoP (bound to the token's `ath`), then the jti window — in that order (brief ruling), unlike
 * `session/token`'s order where the signature is checked before the device's revoked status.
 */
export function verifyAuth(state: MockState, ctx: { headers: Record<string, string>; htm: string; htu: string; now: number; allowPendingDeletion?: boolean }): VerifiedAuth {
  const bearer = bearerToken(ctx.headers);
  const tokenRow = bearer ? state.tokens.get(bearer) : undefined;
  if (!bearer || !tokenRow || tokenRow.expiresAt <= ctx.now) {
    throw new WireError(401, 'TOKEN_EXPIRED', 'Sessão expirada.');
  }

  const device = state.devices.get(tokenRow.deviceId);
  if (!device || device.status === 'revoked') {
    throw new WireError(401, 'DEVICE_REVOKED', 'Este aparelho foi removido da conta.');
  }

  const nowSeconds = Math.floor(ctx.now / 1000);
  const ath = b64url(sha256(utf8(bearer)));
  const dpop = ctx.headers.dpop;
  const result = dpop ? verifyProof(dpop, { htm: ctx.htm, htu: ctx.htu, now: nowSeconds, jwk: device.jwk, ath }) : undefined;
  if (!result || !result.ok) throw new WireError(401, 'PROOF_INVALID', 'Prova de posse inválida.');

  if (!claimJti(state, device.id, result.jti, nowSeconds)) {
    throw new WireError(401, 'PROOF_REPLAYED', 'Prova repetida.');
  }

  // A deactivated account (TER-720) reaches only the routes that show and cancel its deletion.
  if (state.accountDeletion && !ctx.allowPendingDeletion) {
    throw new WireError(403, 'ACCOUNT_PENDING_DELETION', 'Sua conta está desativada porque você pediu para excluí-la. Cancele a exclusão para voltar a usar o termhub.');
  }

  return { device, token: bearer };
}

/** Revokes one device and closes its (and only its) sockets with `4401` (P§5.5, P§5.7). Its
 * token rows stay, as on the server until the hourly purge: `verifyAuth` refuses them by the
 * device's status, so the next call — or socket upgrade — answers `DEVICE_REVOKED` rather than
 * an expired token. Shared by the brute-force lockout path and `controls.revokeNow`. */
export function revokeDevice(state: MockState, device: MockDevice, reason: string): void {
  device.status = 'revoked';
  device.revokedReason = reason;
  for (const socket of state.sockets) {
    if (socket.deviceId === device.id) socket.close(4401);
  }
}

export const PIN_LOCK_MS = 15 * 60_000;
const PIN_LOCK_AT = 3;
const PIN_REVOKE_AT = 6;

/** `max(0, 3 - failures)` for the first three failures, then the same shape again for the second
 * window (4, 5) once the lock has expired — i.e. 0 exactly on the failure that (re)triggers a
 * lock or a revoke, never a stray 3. */
export function pinAttemptsLeft(failures: number): number {
  const remainder = failures % PIN_LOCK_AT;
  return remainder === 0 ? 0 : PIN_LOCK_AT - remainder;
}

/** Counts one wrong PIN proof against `device`: locks at 3 failures for 15 min, revokes at 6
 * (P§5.5). Shared by `session/token` and `chat/actions/:id/decision`'s approve path — both are
 * places a PIN guess can be submitted, so both must burn the same budget. Returns the
 * `attempts_left` to report on the `401`. */
export function countPinFailure(state: MockState, device: MockDevice, now: number): number {
  device.pinFailures += 1;
  if (device.pinFailures >= PIN_REVOKE_AT) {
    revokeDevice(state, device, 'pin_bruteforce');
  } else if (device.pinFailures === PIN_LOCK_AT) {
    device.lockedUntil = now + PIN_LOCK_MS;
  }
  return pinAttemptsLeft(device.pinFailures);
}
