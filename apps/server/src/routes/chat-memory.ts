import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { autoThresholdsBody, chatContextLimit, noteEditBody } from '@termhub/mobile-api';
import { CONCIERGE_MODEL_FAMILIES } from '../chat/concierge-model.js';
import { FOCUS_BEAT_SECONDS, reportFocus } from '../chat/auto-answer.js';
import { thresholdsFor } from '../chat/auto-thresholds.js';
import type { ChatDecision } from '../db/repositories/chat-decisions.js';
import type { MemoryItem } from '../db/repositories/memory-items.js';
import type { Repositories } from '../db/repositories/index.js';
import { config } from '../config.js';
import { publishTabQuestions } from '../chat/tab-questions.js';
import { SUGGEST_K } from '../chat/decision-memory.js';
import { EMBED_TEXT_VERSION } from '../chat/decision-text.js';
import { memoryReport } from '../chat/memory-report.js';
import { defaultEmbedder } from '../chat/embeddings.js';
import { HttpError, notFound } from '../lib/errors.js';
import type { Superseder, StatusTarget } from '../db/repositories/memory-status.js';
import { MEMORY_STATUSES } from '../memory/status.js';
import { scoped } from '../auth/scope.js';
import { indexProjectNote } from '../memory/note.js';
import { excerpt } from '../memory/text.js';
import { nudgeAiMemoryRulesForOwner } from '../memory/ai-memory-sync.js';
import { requestLocale, t, tk } from '../i18n/index.js';
import type { MemoryRule, RuleSourceRow } from '../db/repositories/memory-rules.js';
import { approveRule, refreshRules, rejectRule, removeRule, statementOf, type RulesDeps } from '../memory/rules-service.js';

const listQuery = z.object({ q: z.string().trim().max(200).optional(), cursor: z.string().max(500).optional() });
/** `scope: 'user'` is the "Perfil" filter (TER-1319): only the notes that hold in every project. */
const notesQuery = z.object({ cursor: z.string().max(500).optional(), scope: z.literal('user').optional() });
const lessonsQuery = z.object({ q: z.string().trim().max(200).optional(), project_id: z.string().min(1).max(64).optional(), cursor: z.string().max(500).optional() });
/** `GET /memory/report` (TER-1009): `threshold` defaults to the server's suggestion threshold. */
const reportQuery = z.object({ threshold: z.coerce.number().min(0).max(1).optional(), period: z.enum(['week', 'month']).default('month') });
const idParam = z.object({ id: z.string().min(1).max(64) });
/** "Aprovar" a proposal (TER-1010): the person may reword a rule before approving it. */
const approveBody = z.object({ text: z.string().trim().min(1).max(1000).optional() }).default({});
/** A decision's or a note's ref: what "Substituída por…" picks and `supersedes` stores. */
const STATUS_REF = /^(decision|note):[a-z0-9]{1,64}$/;
/** `PUT /decisions/:id/status` and `PUT /notes/:id/status` (TER-1013): `current` undoes any mark;
 *  `superseded` names the item that replaces this one. */
const statusBody = z
  .object({ status: z.enum(MEMORY_STATUSES), superseded_by: z.string().regex(STATUS_REF).optional() })
  .refine((b) => b.status !== 'superseded' || b.superseded_by !== undefined, { message: 'Informe superseded_by', path: ['superseded_by'] });
const replacementsQuery = z.object({ q: z.string().trim().max(200).optional(), exclude: z.string().regex(STATUS_REF).optional() });
/** How many items the "Substituída por…" picker offers per kind. */
const REPLACEMENTS_PER_KIND = 10;

const toTarget = (ref: string): StatusTarget => {
  const [kind, id] = ref.split(':') as ['decision' | 'note', string];
  return { kind, id };
};

/** `setStatus`'s refusals, as the screen shows them. */
const STATUS_ERRORS = {
  replacement_not_found: [404, tk('O item escolhido para substituir não foi encontrado'), 'REPLACEMENT_NOT_FOUND'],
  self: [400, tk('Um item não pode substituir a si mesmo'), 'SELF_REPLACEMENT'],
  replacement_taken: [409, tk('O item escolhido já substitui outro; desfaça aquela substituição antes'), 'REPLACEMENT_TAKEN'],
  cycle: [409, tk('Este item já substitui o escolhido; desfaça aquela substituição antes'), 'REPLACEMENT_CYCLE'],
} as const;
/** `PATCH /memory` (spec D8/§8): at least one of the switches, never none — an empty body is a
 *  400, not a silent no-op. */
const memoryBody = z
  .object({
    enabled: z.boolean().optional(),
    autodecide: z.boolean().optional(),
    codex_replies: z.boolean().optional(),
    // TER-1088: "Contar ao chat de onde estou falando" (on by default).
    client_context: z.boolean().optional(),
    // TER-1169: "Usar o que já decidi em outros projetos" (on by default).
    cross_project: z.boolean().optional(),
    context_limit: chatContextLimit.nullable().optional(),
    // TER-642: the automatic-answer thresholds pinned by hand; null hands them back to calibration.
    auto_thresholds: autoThresholdsBody.nullable().optional(),
    // TER-1145: "Modelos do concierge", the families the concierge never runs on; at least one stays allowed.
    blocked_models: z
      .array(z.enum(CONCIERGE_MODEL_FAMILIES))
      .max(CONCIERGE_MODEL_FAMILIES.length - 1, { message: 'Deixe pelo menos um modelo liberado para o concierge' })
      .transform((families) => [...new Set(families)])
      .optional(),
  })
  .refine((b) => b.enabled !== undefined || b.autodecide !== undefined || b.codex_replies !== undefined || b.client_context !== undefined || b.cross_project !== undefined || b.context_limit !== undefined || b.auto_thresholds !== undefined || b.blocked_models !== undefined, {
    message: 'Informe enabled, autodecide, codex_replies, client_context, cross_project, context_limit, auto_thresholds ou blocked_models',
  });
/** `POST /focus` (TER-642): one screen's heartbeat. `client_id` is that screen's own random id. */
const focusBody = z.object({ client_id: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/), focused: z.boolean() });

/** Newest decisions the memory report measures at most (TER-1009): an exact scan per decision. */
export const REPORT_DECISIONS = 2000;
/** Miss cases the report lists at most, newest first. */
export const REPORT_MISSES = 50;
/** 50 decisions per page (spec 2026-09-26 §4.6). */
export const DECISIONS_PAGE = 50;
/** 50 notes per page (task-10 brief), same page size as decisions. */
export const NOTES_PAGE = 50;
/** 50 lessons per page (spec 2026-09-27 failure lessons §6), same page size as decisions/notes. */
export const LESSONS_PAGE = 50;

/** The wire shape of one remembered decision: every `ChatDecision` column but `user_id`,
 * `conversation_id`, `tab_question_id`, `question_index` and `embed_model` — none of which the
 * "Memória do chat" screen shows, and the last two of which are implementation detail. */
function toDecisionView(d: ChatDecision, supersededBy: Superseder | null = null) {
  return {
    id: d.id,
    project_id: d.project_id,
    project_name: d.project_name,
    header: d.header,
    question: d.question,
    options: d.options,
    multi_select: d.multi_select,
    answer: d.answer,
    suggested_count: d.suggested_count,
    accepted_count: d.accepted_count,
    // TER-1013: where the person put it, and (when replaced) the item that replaces it.
    status: d.status,
    expires_at: d.expires_at,
    superseded_by: d.status === 'superseded' ? supersededBy : null,
    created_at: d.created_at,
  };
}

/** Reverses `indexNote`'s stored `text` (`Decisão: …\nMotivo: …\nFontes: …`, see
 * `apps/server/src/memory/index-items.ts`) back into the two fields "Anotações do concierge" shows
 * in their own columns. A line missing (an old or malformed row, or one cut short by the 1200-char
 * limit) answers `''` for that field rather than throwing — the note still shows, just blank there. */
function parseNoteText(text: string): { decision: string; reason: string } {
  const lines = text.split('\n');
  const after = (prefix: string) => lines.find((l) => l.startsWith(prefix))?.slice(prefix.length) ?? '';
  return { decision: after('Decisão: '), reason: after('Motivo: ') };
}

/** The wire shape of one concierge note (spec D12/§8): `question` is the note's `title`; `decision`
 *  and `reason` are parsed back out of `text`. Never the project id's owner, `source_id`, `trust` or
 *  any other memory-item column the "Anotações do concierge" list has no use for. */
function toNoteView(item: MemoryItem, supersededBy: Superseder | null = null) {
  const { decision, reason } = parseNoteText(item.text);
  return {
    id: item.id,
    project_id: item.project_id,
    project_name: item.project_name,
    question: item.title,
    decision,
    reason,
    // TER-1319: `user` = holds in every project (the owner profile); `project` or `conversation` otherwise.
    scope: item.scope,
    status: item.status,
    expires_at: item.expires_at,
    superseded_by: item.status === 'superseded' ? supersededBy : null,
    created_at: item.created_at,
  };
}

/** One "Lições" list row (spec 2026-09-27 failure lessons §6/§8): a `lesson` item (chunk 0), as the
 *  list (and the verify/unverify routes, which answer the same shape) show it. `evidence` falls back
 *  to `'observed'` and `path`/`tab_id`/`card`/`pr` to `null` when `meta` is missing — never actually the
 *  case for a `lesson` row, but it keeps the mapping total rather than throwing on a malformed one.
 *  Never `source_id`, `trust`, `content_hash`, `owner_id` or any other column the list has no use for. */
function toLessonView(item: MemoryItem) {
  const meta = item.meta;
  return {
    id: item.id,
    project: item.project_id ? { id: item.project_id, name: item.project_name ?? '' } : null,
    title: item.title,
    excerpt: excerpt(item.text),
    // Older app builds only know `file` | `note` here (their contract is a closed enum), so an
    // ai-memory lesson keeps answering `file` and carries its real origin in `ai_memory` (TER-1021).
    origin: meta?.origin === 'note' ? 'note' : 'file',
    path: meta?.path ?? null,
    /** TER-1021: set only for a deliberate ai-memory page — its machine (name at import time) and kind. */
    ai_memory: meta?.origin === 'ai-memory' ? { machine_name: meta.machine_name ?? null, kind: meta.ai_memory_kind ?? null } : null,
    tab_id: meta?.tab_id ?? null,
    card: meta?.card ?? null,
    pr: meta?.pr ?? null,
    evidence: meta?.evidence ?? 'observed',
    verified: item.verified,
    verified_at: item.verified_at,
    created_at: item.created_at,
  };
}

/**
 * One "Regras vigentes" row (TER-1010): an approved rule or a proposal waiting for the person, with the
 * notes and decisions it came from (the ones still in memory). A `policy` row names its projects; the
 * screen words the change from `autonomy`/`max_parallel` itself.
 */
function toRuleView(r: MemoryRule, sources: Map<string, RuleSourceRow>) {
  const projectName = (id: string) => [...sources.values()].find((s) => s.project_id === id)?.project_name ?? null;
  return {
    id: r.id,
    kind: r.kind,
    status: r.status,
    project: r.project_id ? { id: r.project_id, name: r.project_name ?? '' } : null,
    text: r.text,
    policy: r.policy
      ? {
          autonomy: r.policy.autonomy ?? null,
          max_parallel: r.policy.max_parallel ?? null,
          projects: r.policy.project_ids.map((id) => ({ id, name: projectName(id) ?? '', applied: (r.policy?.applied ?? []).includes(id) })),
        }
      : null,
    sources: r.source_refs.flatMap((ref) => {
      const s = sources.get(ref);
      return s ? [{ ref, title: s.title, statement: excerpt(statementOf(s), 300), project_name: s.project_name }] : [];
    }),
    created_at: r.created_at,
    decided_at: r.decided_at,
  };
}

/** "Memória do chat" (spec 2026-09-26 §4.6, concierge memory D8/D12/§8): the user's own decisions, the
 * suggestion and "Responder sozinho" switches, the concierge's own notes, and (spec 2026-09-27 failure
 * lessons §6/§8) the "Lições" list — verify/unverify/forget, always the signed-in user's own `lesson`
 * items. Mounted by both the web chat and the phone's, under the `chat` resource; always the
 * signed-in user's rows — `PATCH /memory`, `DELETE /decisions/:id`, `DELETE /notes/:id` and every
 * lessons route only ever touch the requester's own memory, so the ordinary `chat:update`/`chat:delete`
 * grants (held by every role with the chat — BETA has full CRUD on `chat`, migration
 * 20260921233000_chat_beta_role) are enough; the two verify routes set `action: 'update'` explicitly
 * since their HTTP methods (`POST`/`DELETE`) would otherwise default to `create`/`delete` (see the
 * task-6 report for the check). */
export async function chatMemoryRoutes(app: FastifyInstance, repos: Repositories) {
  const rulesDeps = (): RulesDeps => ({ embedder: defaultEmbedder(), log: app.log, threshold: config.rulesSimilarityThreshold });

  /** "Regras vigentes" (TER-1010): consolidates first, then answers the approved rules and the proposals
   *  waiting for the person (a rejected one stays out of sight, and out of the proposals, for 180 days). */
  app.get('/rules', async (request) => {
    const { rules, sources } = await refreshRules(repos, request.scope.user.id, rulesDeps());
    const view = (r: MemoryRule) => toRuleView(r, sources);
    return {
      rules: rules.filter((r) => r.status === 'approved').map(view),
      proposals: rules.filter((r) => r.status === 'proposed' || r.status === 'awaiting_confirmation').map(view),
    };
  });

  /** "Aprovar": a rule now; a policy only asks its `set_automation_policy` cards (spec: never applied
   *  without them). `chat:update`, like verifying a lesson. */
  app.post('/rules/:id/approve', { config: { action: 'update' } }, async (request) => {
    const { id } = idParam.parse(request.params);
    const body = approveBody.parse(request.body ?? {});
    const rule = await approveRule(repos, request.scope.user.id, id, body, rulesDeps());
    // The rule's note and its superseded sources change the current rules (TER-1019).
    if (rule.status === 'approved') nudgeAiMemoryRulesForOwner(repos, request.scope.user.id, app.log);
    return { rule: toRuleView(rule, new Map()) };
  });

  /** "Recusar": the same proposal stays away for 180 days. */
  app.post('/rules/:id/reject', { config: { action: 'update' } }, async (request) => {
    const { id } = idParam.parse(request.params);
    const rule = await rejectRule(repos, request.scope.user.id, id);
    return { rule: toRuleView(rule, new Map()) };
  });

  /** "Remover regra": an approved rule only; its sources are current again. */
  app.delete('/rules/:id', async (request, reply) => {
    const { id } = idParam.parse(request.params);
    await removeRule(repos, request.scope.user.id, id);
    nudgeAiMemoryRulesForOwner(repos, request.scope.user.id, app.log);
    return reply.code(204).send();
  });

  app.get('/decisions', async (request) => {
    const { q, cursor } = listQuery.parse(request.query);
    const userId = request.scope.user.id;
    const { items, next_cursor } = await repos.chatDecisions.listForUser(userId, { q: q || undefined, cursor, limit: DECISIONS_PAGE });
    const by = await supersedersOf(userId, 'decision', items);
    return { decisions: items.map((d) => toDecisionView(d, by.get(`decision:${d.id}`) ?? null)), next_cursor };
  });

  /** The "substituída por …" line of every superseded row of a page, in one query. */
  const supersedersOf = (ownerId: string, kind: 'decision' | 'note', rows: { id: string; status: string }[]) =>
    repos.memoryStatus.supersedersOf(
      ownerId,
      rows.filter((r) => r.status === 'superseded').map((r) => `${kind}:${r.id}`),
    );

  /** One decision or note, re-read after a status change, as its list shows it. */
  const statusView = async (ownerId: string, target: StatusTarget) => {
    const ref = `${target.kind}:${target.id}`;
    const by = (await repos.memoryStatus.supersedersOf(ownerId, [ref])).get(ref) ?? null;
    if (target.kind === 'decision') {
      const [d] = await repos.chatDecisions.findManyForUser([target.id], ownerId);
      if (!d) throw notFound();
      return toDecisionView(d, by);
    }
    const [n] = await repos.memoryItems.findManyForOwner([target.id], ownerId);
    if (!n || n.kind !== 'note') throw notFound();
    return toNoteView(n, by);
  };

  /** "Desatualizada" / "Errada" / "Substituída por…" and their undo (TER-1013). Only the requester's
   *  own rows: any other id — someone else's, a missing one — is a 404, never a 403. */
  const setStatus = async (ownerId: string, target: StatusTarget, body: z.infer<typeof statusBody>) => {
    const by = body.status === 'superseded' && body.superseded_by ? toTarget(body.superseded_by) : undefined;
    const result = await repos.memoryStatus.setStatus(ownerId, target, body.status, by);
    if (result === 'not_found') throw notFound();
    if (result !== 'ok') {
      const [code, message, errorCode] = STATUS_ERRORS[result];
      throw new HttpError(code, message, errorCode);
    }
    // A note's mark changes the current rules (TER-1019): republish the ai-memory pages in the background.
    if (target.kind === 'note' || by?.kind === 'note') nudgeAiMemoryRulesForOwner(repos, ownerId, app.log);
    return statusView(ownerId, target);
  };

  app.put('/decisions/:id/status', async (request) => {
    const { id } = idParam.parse(request.params);
    return { decision: await setStatus(request.scope.user.id, { kind: 'decision', id }, statusBody.parse(request.body)) };
  });

  app.put('/notes/:id/status', async (request) => {
    const { id } = idParam.parse(request.params);
    return { note: await setStatus(request.scope.user.id, { kind: 'note', id }, statusBody.parse(request.body)) };
  });

  /** "Substituída por…"'s picker (TER-1013): the requester's current decisions and notes matching `q`
   *  (newest first, at most `REPLACEMENTS_PER_KIND` of each), never `exclude` — the item being marked. */
  app.get('/memory/replacements', async (request) => {
    const { q, exclude } = replacementsQuery.parse(request.query);
    const userId = request.scope.user.id;
    const [decisions, notes] = await Promise.all([
      repos.chatDecisions.listForUser(userId, { q: q || undefined, limit: REPLACEMENTS_PER_KIND * 2 }),
      repos.memoryItems.listNotes(userId, { q: q || undefined, limit: REPLACEMENTS_PER_KIND * 2 }),
    ]);
    const items = [
      ...decisions.items
        .filter((d) => d.status === 'current')
        .slice(0, REPLACEMENTS_PER_KIND)
        .map((d) => ({ ref: `decision:${d.id}`, kind: 'decision' as const, title: d.question, detail: d.answer.text ?? d.answer.labels.join(', '), project_name: d.project_name, created_at: d.created_at })),
      ...notes.items
        .filter((n) => n.status === 'current')
        .slice(0, REPLACEMENTS_PER_KIND)
        .map((n) => ({ ref: `note:${n.id}`, kind: 'note' as const, title: n.title, detail: parseNoteText(n.text).decision, project_name: n.project_name, created_at: n.created_at })),
    ]
      .filter((it) => it.ref !== exclude)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { items };
  });

  /** Idempotent and silent about whether the id ever existed or was someone else's: `deleteForUser`
   * scopes the delete to this user in SQL, so there is nothing left to distinguish here. */
  app.delete('/decisions/:id', async (request, reply) => {
    const { id } = idParam.parse(request.params);
    await repos.chatDecisions.deleteForUser(id, request.scope.user.id);
    return reply.code(204).send();
  });

  const memory = async (userId: string) => ({
    enabled: await repos.users.chatSuggestions(userId),
    // "Responder sozinho quando houver precedente" (spec D8): off by default, opt-in per user.
    autodecide: await repos.users.chatAutodecide(userId),
    // "Responder perguntas do Codex pelo chat": off by default, opt-in per user.
    codex_replies: await repos.users.chatCodexReplies(userId),
    // "Contar ao chat de onde estou falando" (TER-1088): on by default, the person can turn it off.
    client_context: await repos.users.chatClientContext(userId),
    // "Usar o que já decidi em outros projetos" (TER-1169): on by default, the person can turn it off.
    cross_project: await repos.users.chatCrossProjectMemory(userId),
    // The chat's context meter limit (TER-1038): null = the model's window, the default.
    context_limit: await repos.users.chatContextLimit(userId),
    // "Modelos do concierge" (TER-1145): empty = no restriction, the default.
    blocked_models: await repos.users.chatBlockedModels(userId),
    // `false` when embeddings are not configured on this server at all: the switch has nothing to do.
    available: config.embeddings !== null,
    count: await repos.chatDecisions.countForUser(userId),
    // "Anotações do concierge" (spec D12): the ruling is `countNotesSince(userId, epoch)` — every note
    // this user has, not a windowed count.
    notes: await repos.memoryItems.countNotesSince(userId, new Date(0)),
    // TER-642: the similarity thresholds of an automatic answer, this person's own — in force, where
    // they come from (pinned by hand, calibrated from their answers, or the defaults) and the defaults.
    auto_thresholds: await thresholdsFor(repos, userId),
    // How long an answer in the band between them counts down, and how often a screen in focus beats.
    auto_delay_seconds: Math.round(config.autoAnswerDelayMs / 1000),
    focus_beat_seconds: FOCUS_BEAT_SECONDS,
  });
  app.get('/memory', async (request) => memory(request.scope.user.id));
  app.patch('/memory', async (request) => {
    const body = memoryBody.parse(request.body);
    const userId = request.scope.user.id;
    if (body.enabled !== undefined) await repos.users.setChatSuggestions(userId, body.enabled);
    if (body.autodecide !== undefined) await repos.users.setChatAutodecide(userId, body.autodecide);
    if (body.codex_replies !== undefined) await repos.users.setChatCodexReplies(userId, body.codex_replies);
    if (body.client_context !== undefined) await repos.users.setChatClientContext(userId, body.client_context);
    if (body.cross_project !== undefined) await repos.users.setChatCrossProjectMemory(userId, body.cross_project);
    if (body.context_limit !== undefined) await repos.users.setChatContextLimit(userId, body.context_limit);
    if (body.blocked_models !== undefined) await repos.users.setChatBlockedModels(userId, body.blocked_models);
    // Pinning turns calibration off for this person; null turns it back on. A countdown already
    // running keeps the thresholds it was scheduled under.
    if (body.auto_thresholds !== undefined) await repos.users.setChatAutoThresholds(userId, body.auto_thresholds);
    if (body.autodecide === false) {
      // Turning "Responder sozinho" off also stops what it already started: every countdown still
      // `scheduled` becomes `cancelled` (the card keeps its proposed answer as a pre-selection), and
      // every open screen hears it. After the switch is stored, so nothing new is scheduled behind it;
      // one already claimed (`sent`) is the sender's, which re-reads the switch and fails AUTODECIDE_OFF.
      const cancelled = await repos.tabQuestions.cancelScheduledForUser(userId);
      if (cancelled.length > 0) await publishTabQuestions(repos, 'tab_question', cancelled, { update: true });
    }
    return memory(userId);
  });

  /** The memory report (TER-1009, `docs/memory-report.md`): replay of the signed-in user's own
   *  decisions against their own memory, and the "pergunta repetida" counts. Read-only, and only ever
   *  the requester's rows — the dataset query is scoped to this user on both sides of every pair. */
  app.get('/memory/report', async (request) => {
    const { threshold, period } = reportQuery.parse(request.query);
    const ds = await repos.chatDecisions.replayDataset(request.scope.user.id, '#' + EMBED_TEXT_VERSION, SUGGEST_K, REPORT_DECISIONS);
    return memoryReport(ds, { threshold: threshold ?? config.autoAnswerLow, period, maxMisses: REPORT_MISSES });
  });

  /**
   * A screen says whether termhub is in focus on it (TER-642) — web: the page visible and focused; app:
   * in the foreground. Sent on every change and every `focus_beat_seconds` while in focus. A suggested
   * answer's countdown only runs while one of the person's screens has a fresh heartbeat; this pauses
   * or resumes theirs at once. Only ever the requester's own rows. `update`: it changes nothing but
   * the pace of the person's own countdowns.
   */
  app.post('/focus', { config: { action: 'update' } }, async (request, reply) => {
    const { client_id, focused } = focusBody.parse(request.body);
    await reportFocus(repos, request.scope.user.id, client_id, focused);
    return reply.code(204).send();
  });

  /** "Anotações do concierge" (spec D12/§8): newest first, 50 per page, keyset `cursor` like `/decisions`. */
  app.get('/notes', async (request) => {
    const { cursor, scope } = notesQuery.parse(request.query);
    const userId = request.scope.user.id;
    const { items, next_cursor } = await repos.memoryItems.listNotes(userId, { cursor, limit: NOTES_PAGE, scope });
    const by = await supersedersOf(userId, 'note', items);
    return { notes: items.map((n) => toNoteView(n, by.get(`note:${n.id}`) ?? null)), next_cursor };
  });

  /**
   * The owner profile's edit (TER-1319): "Vale para todos os projetos" / "Só neste projeto" and the
   * decision's own words. Only the requester's own note: anything else is a 404. A note recorded for one
   * conversation, or one with no project asked to hold in "this project", is a 409.
   */
  app.patch('/notes/:id', { config: { action: 'update' } }, async (request) => {
    const { id } = idParam.parse(request.params);
    const body = noteEditBody.parse(request.body);
    const ownerId = request.scope.user.id;
    const [note] = await repos.memoryItems.findManyForOwner([id], ownerId);
    if (!note || note.kind !== 'note') throw notFound();
    if (body.scope !== undefined && body.scope !== note.scope && !(await repos.memoryItems.setNoteScope(id, ownerId, body.scope))) {
      throw new HttpError(409, t(requestLocale(request), 'Esta anotação não pode valer só para um projeto, ou vale só para uma conversa'), 'NOTE_SCOPE_REFUSED');
    }
    if (body.decision !== undefined) await repos.memoryItems.setNoteDecision(id, ownerId, body.decision);
    // A rule's scope or words changed (TER-1019): republish the ai-memory pages in the background.
    nudgeAiMemoryRulesForOwner(repos, ownerId, app.log);
    return { note: await statusView(ownerId, { kind: 'note', id }) };
  });

  /** "Esquecer": idempotent and silent about whether the id ever existed, was someone else's, or was
   * some other memory kind — `deleteNote` scopes to `(id, ownerId, kind: 'note')` in SQL, so there is
   * nothing left to distinguish here. */
  app.delete('/notes/:id', async (request, reply) => {
    const { id } = idParam.parse(request.params);
    await repos.memoryItems.deleteNote(id, request.scope.user.id);
    // A forgotten note may have been a current rule (TER-1019).
    nudgeAiMemoryRulesForOwner(repos, request.scope.user.id, app.log);
    return reply.code(204).send();
  });

  /** "Lições" (spec §6/§8): the owner's `lesson` items, one row per source (chunk 0), newest first;
   *  `q` is ILIKE on title/text. `project_id`, when given, is ownership-checked through
   *  `scoped(...).project` first — a project outside the requester's scope is a 404, never an empty,
   *  silently-filtered list. */
  app.get('/lessons', async (request) => {
    const { q, project_id, cursor } = lessonsQuery.parse(request.query);
    if (project_id) await scoped(repos, request).project(project_id);
    const { items, next_cursor } = await repos.memoryItems.listLessons(request.scope.user.id, { q: q || undefined, projectId: project_id, cursor, limit: LESSONS_PAGE });
    return { lessons: items.map(toLessonView), next_cursor };
  });

  /** "Verificar" (spec D8/§7): only this user's own `lesson` chunk 0 — any other id (someone else's
   *  row, a non-lesson item, one already hidden) is a 404, never a 403 that would confirm the id
   *  exists. `POST`'s default action would be `create`; this — like "Desfazer verificação" — is
   *  `chat:update`. */
  app.post('/lessons/:id/verify', { config: { action: 'update' } }, async (request) => {
    const { id } = idParam.parse(request.params);
    const ownerId = request.scope.user.id;
    const item = await repos.memoryItems.findLessonForOwner(id, ownerId);
    if (!item) throw notFound();
    await repos.memoryItems.setVerified(id, ownerId, ownerId);
    const updated = await repos.memoryItems.findLessonForOwner(id, ownerId);
    return toLessonView(updated ?? item);
  });

  /** "Desfazer verificação": the inverse of `POST .../verify`, same scope and grant — `DELETE`'s
   *  default action would be `delete`; unverifying is `chat:update`, not a deletion of the lesson. */
  app.delete('/lessons/:id/verify', { config: { action: 'update' } }, async (request) => {
    const { id } = idParam.parse(request.params);
    const ownerId = request.scope.user.id;
    const item = await repos.memoryItems.findLessonForOwner(id, ownerId);
    if (!item) throw notFound();
    await repos.memoryItems.clearVerified(id, ownerId);
    const updated = await repos.memoryItems.findLessonForOwner(id, ownerId);
    return toLessonView(updated ?? item);
  });

  /** "Esquecer" (spec §6): a note-origin lesson (`source_id` `note:<project id>:<lesson id>`) has its
   *  block removed from the note first (row-locked; a block already gone from the note — `removeBlock`
   *  answering `null` — still lets the item delete and the route succeed), then its memory items are
   *  deleted, then the note is re-indexed (best effort) so its sections reflect the removal. A
   *  file-origin lesson is only ever hidden (`hideSource`) — the file stays in the repository until a
   *  PR removes it, which the response says in words; an ai-memory lesson (TER-1021) is hidden the
   *  same way, the page staying in that machine's ai-memory. 404 for an id that is not this user's own
   *  `lesson` (or not a lesson at all), never another user's data. */
  app.delete('/lessons/:id', async (request) => {
    const { id } = idParam.parse(request.params);
    const ownerId = request.scope.user.id;
    const item = await repos.memoryItems.findLessonForOwner(id, ownerId);
    if (!item) throw notFound();
    if (item.meta?.origin === 'note' && item.project_id) {
      const prefix = `note:${item.project_id}:`;
      const lessonId = item.source_id.startsWith(prefix) ? item.source_id.slice(prefix.length) : item.source_id;
      await repos.notes.removeBlock(item.project_id, lessonId);
      await repos.memoryItems.deleteBySource('lesson', [item.source_id]);
      void indexProjectNote(repos, item.project_id, { embedder: defaultEmbedder(), log: app.log });
      return { ok: true };
    }
    await repos.memoryItems.hideSource(id, ownerId);
    if (item.meta?.origin === 'ai-memory') {
      return { ok: true, note: t(requestLocale(request), 'A página continua no ai-memory da máquina; se ela mudar, volta como lição não verificada') };
    }
    return { ok: true, note: t(requestLocale(request), 'O arquivo continua no repositório; apague-o por um PR para sumir de vez') };
  });
}
