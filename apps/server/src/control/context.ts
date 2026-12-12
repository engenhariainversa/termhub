import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { Repositories } from '../db/repositories/index.js';
import type { User } from '../db/repositories/types.js';
import type { ApiTokenScope } from '../auth/api-tokens.js';
import { canAccess, type Action, type Resource } from '../auth/permissions.js';
import { Scoped, type Scope } from '../auth/scope.js';
import type { ExtractionQueue } from '../chat/attachments/queue.js';
import type { AttachmentStore } from '../chat/attachments/store.js';
import type { PostRunWaker } from '../chat/wake.js';
import { LocalizedText } from '../i18n/index.js';

/** What `share_file` needs besides the context (TER-1086): the extraction queue and the person's attachment quota. */
export interface ShareDeps {
  queue: Pick<ExtractionQueue, 'enqueue'>;
  quotaBytes: number;
}

/** What every control operation runs with: the data scope of one user and their grants. */
export interface ControlContext {
  repos: Repositories;
  scope: Scope;
  scoped: Scoped;
  can(resource: Resource, action: Action): Promise<boolean>;
  /** The API token this request came in with, when it came through /mcp (absent for web sessions).
   * `gated` marks the chat concierge's token (rotated every run, see `closeTab`); `tab` marks an agent
   * tab's token (TER-212 D2–D5), pinned to that tab and its project. */
  token?: ControlToken;
  /** The chat-files store, for `read_attachment`; set by the MCP route, absent for web-session contexts. */
  attachments?: AttachmentStore;
  /** The extraction queue and the attachment quota, for `share_file` (TER-1086); set with `attachments`. */
  chatFiles?: ShareDeps;
  /** The request's logger, set by the MCP route: best-effort work a tool fires (e.g. `record_lesson`'s
   *  note re-index) logs through it — ids and codes only — instead of falling back to `console`. */
  log?: Pick<FastifyBaseLogger, 'info' | 'warn'>;
  /** Set by the gate when the call runs a confirmation card the person clicked (`grant_id` null): what
   *  it types is then text they approved word for word (TER-851 `person_approved`). Never set by a grant. */
  approval?: { actionId: string; approvedAt: Date };
  /** Set by the gate when it let the call through on its own (a grant, a default or the open model, TER-1164)
   *  and recorded the row: the gate decided, not the person. A tool that refuses a gated token without a card
   *  accepts this too (`gateAllowed`); it never makes typed text the person's (TER-851). */
  granted?: { actionId: string; grantId: string };
  /** Wakes the project's chat for a block reported in a tab whose run ended (`report_card`, TER-1112); set by
   *  the MCP route. Absent, the block is still escalated to the person. */
  postRunWaker?: PostRunWaker;
}

/**
 * Whether the chat's gate has decided this call: a token that is not the concierge's, a card the person
 * clicked (`approval`), or a grant the gate itself applied (`granted`). Tools that must never run on the
 * concierge's token behind the gate's back check this, never `approval` alone: under the open model
 * (TER-1164) the gate lets their kind through with no card, and an `approval`-only check refused that with
 * no card to approve (TER-1335).
 */
export function gateAllowed(ctx: Pick<ControlContext, 'token' | 'approval' | 'granted'>): boolean {
  return !ctx.token?.gated || !!ctx.approval || !!ctx.granted;
}

/** What a control operation knows of the /mcp token it runs under. */
export interface ControlToken {
  id: string;
  scopes: readonly ApiTokenScope[];
  gated?: boolean;
  tab?: { id: string; project_id: string };
  /** The chat conversation a concierge token was minted for (`recap_pending_cards`, TER-477). */
  chat_conversation_id?: string | null;
}

/** A user's own scope — never "view as", even for admins (API tokens act as their owner only). */
export function controlContextFor(repos: Repositories, user: User, token?: ControlToken): ControlContext {
  const scope: Scope = { user, viewAs: { kind: 'self' }, ownerId: user.id, createAs: user.id };
  return { repos, scope, scoped: new Scoped(repos, scope), can: (resource, action) => canAccess(repos, user, resource, action), token };
}

/** A route's control context: the request's own scope, "view as" included (routes, unlike tokens, honour it). */
export function controlContextForRequest(repos: Repositories, request: FastifyRequest): ControlContext {
  const scope = request.scope;
  return { repos, scope, scoped: new Scoped(repos, scope), can: (resource, action) => canAccess(repos, scope.user, resource, action) };
}

/** An expected failure the caller should see (actionable). `message` is the pt-BR rendering; the
 *  reply translates `localized` with the caller's language (`t(locale, err.localized)`). */
export class ControlError extends Error {
  /** Non-enumerable, so equality checks on the error (tests, logs) see only code and message. */
  declare readonly localized: LocalizedText;
  constructor(
    readonly code: string,
    message: string | LocalizedText,
  ) {
    const localized = message instanceof LocalizedText ? message : new LocalizedText(message);
    super(localized.toString());
    Object.defineProperty(this, 'localized', { value: localized, enumerable: false });
    this.name = 'ControlError';
  }
}
