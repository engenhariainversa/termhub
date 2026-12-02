import type { ChatAttachment, ChatNotice, ReplyCardRef } from '@termhub/mobile-api';
import type { PrismaClient } from '../prisma.js';
import { Prisma, type ChatConversation as PrismaConversation, type ChatMessage as PrismaMessage } from '../../generated/prisma/client.js';
import { newId } from '../../lib/ids.js';
import { mapAttachment, toPublicAttachment } from './chat-attachments.js';

export type ChatRole = 'user' | 'assistant';

export interface ChatConversation {
  id: string;
  user_id: string;
  title: string | null;
  cli_session_id: string | null;
  model: string | null;
  /** The model the CLI's `init` last said this conversation ran on (TER-1145); null until a run said it. */
  last_model: string | null;
  /** The host: the user's own machine this conversation runs on. Null = not chosen yet. */
  machine_id: string | null;
  /** The Claude account on that host. Null = the machine's default config dir. */
  ai_account_id: string | null;
  /** The project this conversation is about. Null = the account-wide chat (spec 2026-09-23 §3). */
  project_id: string | null;
  /** Set by "Nova conversa": the row is kept, but it is no longer the scope's active conversation. */
  archived_at: string | null;
  review_mode: boolean;
  /** How many tokens the CLI session's context held after its last turn or compaction (TER-315). Null
   *  until a turn reports it, and again once the session is dropped. */
  context_tokens: number | null;
  /** The model's context window as that turn reported it; null when the CLI did not say. */
  context_window: number | null;
  /** When that session was last compacted ("Compactar" or the CLI's auto-compact, TER-1038); null
   *  when it never was, and again once the session is dropped. */
  context_compacted_at: string | null;
  last_message_at: string | null;
  created_at: string;
}

/** A session's context fill, as the chat screen shows it (TER-315). */
export interface ChatContextUsage {
  tokens: number;
  window: number | null;
  compacted_at: string | null;
}

/** What dropping a CLI session drops with it: the fill belonged to that session. */
const NO_SESSION = { cliSessionId: null, contextTokens: null, contextWindow: null, contextCompactedAt: null } as const;

/**
 * What the chat says about an answer besides its text (TER-588), in the one shape the app's contract
 * also parses (`chatNotice` in @termhub/mobile-api). `usage_limit`: the account the run used hit its
 * limit; `resets_at` is when it comes back, `fallback` why no other account answered (`auto_swap_off`:
 * the machine did not opt in, `machines.claude_auto_swap`). `account_swap`: the configured account was
 * at its limit and `to` answered instead. Account labels are null for the machine's default login.
 */
export type { ChatNotice };

/** What a message answers (TER-447): the snapshot taken when it was sent. `id` is null once the
 *  quoted row was deleted, and on a reply to a card (TER-849), which names the card in `card`. */
export interface ChatReplyRef {
  id: string | null;
  role: ChatRole;
  excerpt: string;
  card?: ReplyCardRef;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  role: ChatRole;
  text: string;
  usage: unknown | null;
  error_code: string | null;
  /** Present only when there is one. */
  notice?: ChatNotice;
  created_at: string;
  /** The files sent with a user message (spec 2026-09-26 §5.5). Present only when there is at least one. */
  attachments?: ChatAttachment[];
  /** Present only on a reply (TER-447). */
  reply_to?: ChatReplyRef;
}

const mapConversation = (c: PrismaConversation): ChatConversation => ({
  id: c.id,
  user_id: c.userId,
  title: c.title,
  cli_session_id: c.cliSessionId,
  model: c.model,
  last_model: c.lastModel ?? null,
  machine_id: c.machineId,
  ai_account_id: c.aiAccountId,
  project_id: c.projectId,
  archived_at: c.archivedAt?.toISOString() ?? null,
  review_mode: c.reviewMode,
  context_tokens: c.contextTokens,
  context_window: c.contextWindow,
  context_compacted_at: c.contextCompactedAt?.toISOString() ?? null,
  last_message_at: c.lastMessageAt?.toISOString() ?? null,
  created_at: c.createdAt.toISOString(),
});

const replyCardOf = (m: PrismaMessage): { card?: ReplyCardRef } =>
  m.replyToCardId !== null && (m.replyToCardKind === 'action' || m.replyToCardKind === 'tab_question') ? { card: { kind: m.replyToCardKind, id: m.replyToCardId } } : {};

const mapMessage = (m: PrismaMessage): ChatMessage => ({
  id: m.id,
  conversation_id: m.conversationId,
  role: m.role as ChatRole,
  text: m.text,
  usage: m.usage ?? null,
  error_code: m.errorCode,
  ...(m.notice ? { notice: m.notice as ChatNotice } : {}),
  created_at: m.createdAt.toISOString(),
  ...(m.replyToRole === null ? {} : { reply_to: { id: m.replyToId, role: m.replyToRole as ChatRole, excerpt: m.replyToExcerpt ?? '', ...replyCardOf(m) } }),
});

export class ChatRepository {
  constructor(private db: PrismaClient) {}

  /** The active conversation of one scope — the account-wide chat (`projectId === null`) or one
   * project's — created on first use. The partial unique index `chat_conversations_one_active` makes
   * two concurrent first loads converge on one row: the loser's insert is refused (P2002) and it
   * re-reads the winner. */
  private async getOrCreateActive(userId: string, projectId: string | null): Promise<ChatConversation> {
    const where = { userId, projectId, tabId: null, archivedAt: null };
    const existing = await this.db.chatConversation.findFirst({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (existing) return mapConversation(existing);
    try {
      return mapConversation(await this.db.chatConversation.create({ data: { id: newId(), userId, projectId } }));
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await this.db.chatConversation.findFirst({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        if (winner) return mapConversation(winner);
      }
      throw err;
    }
  }

  /** The account-wide conversation: the one `/chat` shows and the one that holds the host (spec §3). */
  getOrCreateForUser(userId: string): Promise<ChatConversation> {
    return this.getOrCreateActive(userId, null);
  }

  /** A project's active conversation. Ownership of the project is the caller's check. */
  getOrCreateForProject(userId: string, projectId: string): Promise<ChatConversation> {
    return this.getOrCreateActive(userId, projectId);
  }

  /**
   * Where a tab's question is pushed (spec 2026-09-25 §5.2): the project's most recently active
   * conversation that is still on screen somewhere — not archived, not tab-bound. A project nobody has
   * chatted in yet has none, and its tabs' questions stay in the tab.
   */
  async findLatestActiveForProject(projectId: string, ownerId: string): Promise<ChatConversation | undefined> {
    const row = await this.db.chatConversation.findFirst({
      where: { projectId, userId: ownerId, tabId: null, archivedAt: null },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    return row ? mapConversation(row) : undefined;
  }

  /** The user's most recently active conversation in any scope (a test push's tap lands there, TER-913). */
  async findLatestActiveForUser(userId: string): Promise<ChatConversation | undefined> {
    const row = await this.db.chatConversation.findFirst({
      where: { userId, tabId: null, archivedAt: null },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }],
    });
    return row ? mapConversation(row) : undefined;
  }

  /**
   * TER-1212: the host of each user's account-wide conversation (the machine and the account it names), for
   * telling an AI account the chat runs on from one nobody uses. Reads only: a user who never chatted has none.
   */
  async generalHosts(userIds: readonly string[]): Promise<{ user_id: string; machine_id: string | null; ai_account_id: string | null }[]> {
    if (userIds.length === 0) return [];
    const rows = await this.db.chatConversation.findMany({
      where: { userId: { in: [...userIds] }, projectId: null, tabId: null, archivedAt: null },
      select: { userId: true, machineId: true, aiAccountId: true },
    });
    return rows.map((r) => ({ user_id: r.userId, machine_id: r.machineId, ai_account_id: r.aiAccountId }));
  }

  async findByIdForUser(id: string, userId: string): Promise<ChatConversation | undefined> {
    const row = await this.db.chatConversation.findFirst({ where: { id, userId } });
    return row ? mapConversation(row) : undefined;
  }

  /** "Nova conversa": the row and its transcript stay, but it stops being the scope's active one. */
  async archive(id: string): Promise<void> {
    await this.db.chatConversation.updateMany({ where: { id, archivedAt: null }, data: { archivedAt: new Date() } });
  }

  /**
   * "Apagar conversa" (TER-743): the row goes, and its transcript, actions, attachments, subagents and
   * grants cascade with it. The memory rows indexed from its messages and decided actions point at them
   * without a foreign key, so they go here, in the same transaction. Attachment files left on the volume
   * lose their row and the hourly sweep removes them. Decisions on tab question cards stay (their
   * conversation is nulled): they are the person's answers, forgotten from "Memória do chat".
   */
  async deleteConversation(id: string, userId: string): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const [messages, actions] = await Promise.all([
        tx.chatMessage.findMany({ where: { conversationId: id, conversation: { userId } }, select: { id: true } }),
        tx.chatAction.findMany({ where: { conversationId: id, conversation: { userId } }, select: { id: true } }),
      ]);
      if (messages.length) await tx.memoryItem.deleteMany({ where: { ownerId: userId, kind: 'message', sourceId: { in: messages.map((m) => m.id) } } });
      if (actions.length) await tx.memoryItem.deleteMany({ where: { ownerId: userId, kind: 'action', sourceId: { in: actions.map((a) => a.id) } } });
      const { count } = await tx.chatConversation.deleteMany({ where: { id, userId } });
      return count > 0;
    });
  }

  /** A host change moves every project conversation too: their CLI sessions live in the old host's
   * config dir and cannot be resumed anywhere else (user-hosted spec §3). */
  async clearProjectSessions(userId: string): Promise<void> {
    await this.db.chatConversation.updateMany({ where: { userId, projectId: { not: null }, archivedAt: null }, data: NO_SESSION });
  }

  /** The user's active project conversations, with when each last saw a message (null = none yet). */
  async listActiveProjectConversations(userId: string): Promise<{ id: string; project_id: string; last_message_at: string | null }[]> {
    const rows = await this.db.chatConversation.findMany({
      where: { userId, projectId: { not: null }, tabId: null, archivedAt: null },
      select: { id: true, projectId: true, lastMessageAt: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({ id: r.id, project_id: r.projectId!, last_message_at: r.lastMessageAt?.toISOString() ?? null }));
  }

  /** Only messages that belong to this conversation — a resuming instance uses it to re-read the
   * question/answer rows a saved `StoredTurn` names, and an id from another conversation (or one
   * already gone) is silently dropped rather than leaking a message across conversations. */
  async findMessagesByIds(conversationId: string, ids: string[]): Promise<ChatMessage[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.chatMessage.findMany({ where: { conversationId, id: { in: ids } } });
    return rows.map(mapMessage);
  }

  /** The person's own messages (`role: 'user'`) among `ids`, in any of `userId`'s conversations. An id of
   *  someone else's, an assistant's or a missing message is dropped (TER-851: `send_input`'s `on_behalf_of`). */
  async findUserMessagesForUser(ids: string[], userId: string): Promise<ChatMessage[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.chatMessage.findMany({ where: { id: { in: ids }, role: 'user', conversation: { userId } } });
    return rows.map(mapMessage);
  }

  /** A null session also clears the context fill: it described the session that is gone. */
  async setCliSession(id: string, sessionId: string | null): Promise<void> {
    await this.db.chatConversation.update({ where: { id }, data: sessionId === null ? NO_SESSION : { cliSessionId: sessionId } });
  }

  /** The model a run's `init` reported (TER-1145). A conversation deleted meanwhile is nobody's to update. */
  async setLastModel(id: string, model: string): Promise<void> {
    await this.db.chatConversation.updateMany({ where: { id, OR: [{ lastModel: null }, { lastModel: { not: model } }] }, data: { lastModel: model } });
  }

  /** Stores how full the session's context is (TER-315). A turn that did not report the window keeps
   *  the one stored before. Answers the stored pair. */
  /** `compacted`: this fill is what a compaction left, so it also stamps `context_compacted_at`. */
  async setContext(id: string, usage: { tokens: number; window?: number | null; compacted?: boolean }): Promise<ChatContextUsage> {
    const row = await this.db.chatConversation.update({
      where: { id },
      data: { contextTokens: usage.tokens, ...(usage.window != null ? { contextWindow: usage.window } : {}), ...(usage.compacted ? { contextCompactedAt: new Date() } : {}) },
      select: { contextTokens: true, contextWindow: true, contextCompactedAt: true },
    });
    return { tokens: row.contextTokens ?? usage.tokens, window: row.contextWindow, compacted_at: row.contextCompactedAt?.toISOString() ?? null };
  }

  /**
   * Points the conversation at the machine and the account that will run it (spec §3).
   *
   * Clears `cli_session_id` only when the pair **provably moved**: a machine that was stored and is now
   * a different one, or a different account. The CLI's session lives inside the config directory of the
   * machine that ran it, so it exists neither on another host nor under a second login on the same one,
   * and keeping the uuid would ask that host to `--resume` a session it has never seen. Our own
   * transcript is never touched either way.
   *
   * A conversation with **no machine stored keeps its session**, and that is the whole point of this
   * comparison: with a single machine the host is resolved on the fly and nothing is written, so the run
   * happened on the very machine that was then the only candidate — naming it now (which is what the
   * user does the moment they enrol a second machine and are asked to choose) moves no host at all, and
   * wiping the model's memory of the conversation for it would be pure loss. The opposite mistake is
   * cheap and self-healing: a user who instead names a machine the session was never on gets one
   * `missing_session` on their next message, which `ChatService` already answers by starting a fresh
   * session (spec §11's existing path), while a session dropped here is gone for good.
   *
   * Read and write in one transaction: two host changes racing must not both read "unchanged" and leave
   * a session pointing at neither host.
   *
   * Ownership is the caller's business: the route resolves both ids through owner-scoped reads before
   * calling this, exactly like every other write that takes an id from the browser.
   */
  /**
   * Records the machine a run is about to use, but **only when the conversation names none** — never
   * over a choice the user made, and never a second time.
   *
   * Without this, `machine_id === null` means two different things that need different screens: "nothing
   * was ever chosen" (the single-machine user, where the auto-pick is simply right) and "the host this
   * conversation ran on was unenrolled and the foreign key nulled it" (where `cli_session_id` still
   * points at a session in that machine's config dir, and the next run on another machine loses the
   * model's memory). Pinning the auto-pick the first time it actually runs is what makes the second one
   * recognisable — and it is what `resolveHost` reads to warn before that loss instead of after it.
   *
   * `updateMany` with the null in the filter, so the guard is the database's and not a read-then-write:
   * a host chosen between the resolve and this call keeps the user's choice.
   */
  async pinHostMachine(id: string, machineId: string): Promise<void> {
    await this.db.chatConversation.updateMany({ where: { id, machineId: null }, data: { machineId } });
  }

  /**
   * `moved` is the one true signal that the pair changed (see the doc comment above): callers that
   * need to strand *other* rows tied to this host (the project conversations, spec §3) must branch on
   * it and not re-derive it from the returned conversation, whose own `cli_session_id` can be null for
   * reasons that have nothing to do with a move (a fresh "Nova conversa" row, for one).
   */
  async setHost(id: string, host: { machine_id: string; ai_account_id: string | null }): Promise<{ conversation: ChatConversation; moved: boolean }> {
    return this.db.$transaction(async (tx) => {
      const current = await tx.chatConversation.findUnique({ where: { id } });
      // A null stored machine is "not known to have moved", never "moved from nothing".
      const machineMoved = current !== null && current.machineId !== null && current.machineId !== host.machine_id;
      const accountMoved = (current?.aiAccountId ?? null) !== host.ai_account_id;
      const moved = machineMoved || accountMoved;
      const row = await tx.chatConversation.update({
        where: { id },
        data: { machineId: host.machine_id, aiAccountId: host.ai_account_id, ...(moved ? NO_SESSION : {}) },
      });
      return { conversation: mapConversation(row), moved };
    });
  }

  /**
   * TER-1229: the general chat moved to another account mid-turn because its own could not run (no login,
   * subscription refused). Unlike `setHost`, the session is left alone: the run that moved already
   * decided whether it resumes there or starts fresh. True when the machine changed (the project chats'
   * sessions are then stranded, as on any host move).
   */
  async moveHostKeepingSession(id: string, host: { machine_id: string; ai_account_id: string | null }): Promise<boolean> {
    const current = await this.db.chatConversation.findUnique({ where: { id }, select: { machineId: true } });
    await this.db.chatConversation.update({ where: { id }, data: { machineId: host.machine_id, aiAccountId: host.ai_account_id } });
    return current !== null && current.machineId !== null && current.machineId !== host.machine_id;
  }

  /**
   * The account the person picked for a project chat (TER-1144; null: the project's order decides):
   * written on that project conversation's own row only, never the account-wide host, and without
   * touching its session — a session the new account cannot resume is started fresh by the run.
   */
  async setRunAccount(id: string, aiAccountId: string | null): Promise<void> {
    await this.db.chatConversation.update({ where: { id }, data: { aiAccountId } });
  }

  /** The person typed in this conversation now (TER-530): see `lastTypedAt`. */
  async markTyped(id: string, at = new Date()): Promise<void> {
    await this.db.chatConversation.update({ where: { id }, data: { lastTypedAt: at } });
  }

  /** When the person last typed here, or null. Re-injected decisions and wakes are stored as user
   * messages too, so this — set only by `ChatService.start` — is what tells a person's own words apart. */
  async lastTypedAt(id: string): Promise<string | null> {
    const row = await this.db.chatConversation.findUnique({ where: { id }, select: { lastTypedAt: true } });
    return row?.lastTypedAt?.toISOString() ?? null;
  }

  /** `id`: a row whose id was handed out before it existed (a held audio turn's answer, TER-1085). */
  async addMessage(input: { id?: string; conversation_id: string; role: ChatRole; text: string; usage?: unknown; error_code?: string | null; reply_to?: { id: string | null; role: ChatRole; excerpt: string; card?: ReplyCardRef } }): Promise<ChatMessage> {
    const [message] = await this.db.$transaction([
      this.db.chatMessage.create({
        data: {
          id: input.id ?? newId(),
          conversationId: input.conversation_id,
          role: input.role,
          text: input.text,
          usage: (input.usage ?? null) as never,
          errorCode: input.error_code ?? null,
          ...(input.reply_to ? { replyToId: input.reply_to.id, replyToRole: input.reply_to.role, replyToExcerpt: input.reply_to.excerpt } : {}),
          ...(input.reply_to?.card ? { replyToCardKind: input.reply_to.card.kind, replyToCardId: input.reply_to.card.id } : {}),
        },
      }),
      this.db.chatConversation.update({ where: { id: input.conversation_id }, data: { lastMessageAt: new Date() } }),
    ]);
    return mapMessage(message);
  }

  async updateMessage(id: string, patch: { text?: string; usage?: unknown; error_code?: string | null; notice?: ChatNotice | null }): Promise<ChatMessage> {
    const row = await this.db.chatMessage.update({
      where: { id },
      data: {
        ...(patch.text === undefined ? {} : { text: patch.text }),
        ...(patch.usage === undefined ? {} : { usage: patch.usage as never }),
        ...(patch.error_code === undefined ? {} : { errorCode: patch.error_code }),
        ...(patch.notice === undefined ? {} : { notice: (patch.notice ?? Prisma.DbNull) as never }),
      },
    });
    return mapMessage(row);
  }

  /**
   * Removes a message. Used when a run never started at all (the concierge is not configured, or
   * refused the request): the empty assistant row must not stay behind as a bubble that waits for
   * an answer that will never come. `deleteMany` so a row already gone is not an error.
   */
  async deleteMessage(id: string): Promise<void> {
    await this.db.chatMessage.deleteMany({ where: { id } });
  }

  /**
   * The newest `limit` messages, returned oldest-first. The window must be anchored at the end of
   * the conversation, not at its start: taking the *oldest* rows means that past `limit` messages
   * the payload never again contains the message the user just sent or its answer — the screen
   * would freeze on ancient history with no error and no way out.
   */
  /** TER-1101: the conversation's newest answer, for a notice whose own answer never said it was done. */
  async latestAssistantMessageId(conversationId: string): Promise<string | null> {
    const row = await this.db.chatMessage.findFirst({ where: { conversationId, role: 'assistant' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } });
    return row?.id ?? null;
  }

  async listMessages(conversationId: string, limit = 200): Promise<ChatMessage[]> {
    const rows = await this.db.chatMessage.findMany({ where: { conversationId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit });
    const messages = rows.reverse().map(mapMessage);
    if (messages.length === 0) return messages;
    // Every listed message's attachments in one query; a message with none stays as it was.
    const attached = await this.db.chatAttachment.findMany({ where: { messageId: { in: messages.map((m) => m.id) } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (attached.length === 0) return messages;
    const byMessage = new Map<string, ChatAttachment[]>();
    for (const a of attached) {
      const row = mapAttachment(a);
      byMessage.set(row.message_id!, [...(byMessage.get(row.message_id!) ?? []), toPublicAttachment(row)]);
    }
    return messages.map((m) => (byMessage.has(m.id) ? { ...m, attachments: byMessage.get(m.id) } : m));
  }
}
