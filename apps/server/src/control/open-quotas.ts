/**
 * The hourly quotas of the open model, per person (TER-1215, flag `chat_open_permissions`). `list_open_quotas`
 * tells the chat what is in force; `set_open_quota` changes one kind's quota. Lowering one is a brake and runs
 * at once; raising one is a write no grant or default covers, so the person approves it on a card. Every
 * value stays within the server's ceiling (`OPEN_QUOTA_MAX`).
 */
import { openPermissionsOn } from '../chat/blocks.js';
import { BLOCK_KIND_LABEL, isBlockKind, OPEN_QUOTA_MAX, openQuotaOf, openQuotas, type BlockKind, type OpenQuota } from '../chat/open-permissions.js';
import type { Repositories } from '../db/repositories/index.js';
import { msg, type LocalizedText } from '../i18n/index.js';
import { ControlError, type ControlContext } from './context.js';

const OFF = () =>
  new ControlError('OPEN_PERMISSIONS_OFF', msg('As cotas por hora só valem com o modelo "liberado por padrão", que não está ligado para esta pessoa. As permissões dela estão em Configurações › Permissões do chat.'));

/** The quotas in force for a person, in `BLOCK_KINDS` order. */
export async function openQuotasFor(repos: Pick<Repositories, 'chatOpenQuotas'>, userId: string): Promise<OpenQuota[]> {
  return openQuotas(await repos.chatOpenQuotas.listForUser(userId));
}

/** Why a value cannot be set for a kind, or null. 0 is allowed: every call of that kind asks. */
export function openQuotaProblem(kind: BlockKind, perHour: number | null): LocalizedText | null {
  if (perHour === null) return null;
  if (!Number.isInteger(perHour) || perHour < 0) return msg('A cota deve ser um número inteiro de 0 para cima.');
  if (perHour > OPEN_QUOTA_MAX[kind]) return msg('A cota de «{{label}}» vai no máximo até {{max}} por hora, o teto de segurança do termhub.', { label: BLOCK_KIND_LABEL[kind], max: OPEN_QUOTA_MAX[kind] });
  return null;
}

/** Sets (or, with null, resets to the default) one kind's quota; refuses a value past the ceiling. */
export async function saveOpenQuota(repos: Pick<Repositories, 'chatOpenQuotas'>, userId: string, kind: BlockKind, perHour: number | null): Promise<OpenQuota[]> {
  const problem = openQuotaProblem(kind, perHour);
  if (problem) throw new ControlError('QUOTA_INVALID', problem);
  await repos.chatOpenQuotas.set(userId, kind, perHour);
  return openQuotasFor(repos, userId);
}

/** `list_open_quotas`: every kind's quota, the default, the ceiling and whether the person set it. */
export async function listOpenQuotasTool(ctx: ControlContext): Promise<{ on: boolean; quotas: OpenQuota[] }> {
  const userId = ctx.scope.user.id;
  if (!(await openPermissionsOn(ctx.repos, userId))) return { on: false, quotas: [] };
  return { on: true, quotas: await openQuotasFor(ctx.repos, userId) };
}

/** `set_open_quota`: on a chat token, only after the gate let it through (a brake, or the person's card). */
export async function setOpenQuota(ctx: ControlContext, input: { kind: BlockKind; per_hour: number | null }): Promise<{ quota: OpenQuota; previous_per_hour: number }> {
  const userId = ctx.scope.user.id;
  if (!(await openPermissionsOn(ctx.repos, userId))) throw OFF();
  const previous = openQuotaOf(await ctx.repos.chatOpenQuotas.listForUser(userId), input.kind);
  const quotas = await saveOpenQuota(ctx.repos, userId, input.kind, input.per_hour);
  return { quota: quotas.find((q) => q.kind === input.kind)!, previous_per_hour: previous };
}

/**
 * Whether a `set_open_quota` call runs with no card: it lowers the quota (or keeps it), a brake like
 * `block_action`; or it is refused anyway (an unknown kind, a value past the ceiling), so a card would only
 * ask the person to approve an error. Raising a quota is a write: always a card.
 */
export async function openQuotaCallIsBrake(ctx: ControlContext, args: Record<string, unknown>): Promise<boolean> {
  const { kind, per_hour: perHour } = args;
  if (!isBlockKind(kind)) return true;
  if (perHour !== null && typeof perHour !== 'number') return true;
  if (openQuotaProblem(kind, perHour)) return true;
  const overrides = await ctx.repos.chatOpenQuotas.listForUser(ctx.scope.user.id);
  const next = openQuotaOf(perHour === null ? new Map() : new Map([[kind, perHour]]), kind);
  return next <= openQuotaOf(overrides, kind);
}
