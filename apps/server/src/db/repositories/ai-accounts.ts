import type { PrismaClient } from '../prisma.js';
import { newId } from '../../lib/ids.js';
import { mapAiAccount, type AiAccount, type AiProvider } from './types.js';

export interface AiAccountInput {
  provider: AiProvider;
  label: string;
  machine_id: string;
  config_dir?: string | null;
  /** TER-990: the only project the account may run in; null clears it. */
  exclusive_project_id?: string | null;
  /** TER-1247: the only organization whose projects the account may run in; null clears it. */
  exclusive_organization_id?: string | null;
}

/** An expiry date this much later than the known one belongs to a login redone since. */
const LOGIN_RENEWED_MS = 24 * 60 * 60_000;

/** Every read carries the exclusive project's (TER-990) and organization's (TER-1247) name: the errors and badges name them. */
const include = { exclusiveProject: { select: { id: true, name: true } }, exclusiveOrganization: { select: { id: true, name: true } } } as const;

export class AiAccountsRepository {
  constructor(private db: PrismaClient) {}

  /** `owner`: only accounts on machines of that user (null = all). */
  async list(owner: string | null = null): Promise<AiAccount[]> {
    return (await this.db.aiAccount.findMany({ where: owner ? { machine: { ownerId: owner } } : {}, include, orderBy: { createdAt: 'asc' } })).map(mapAiAccount);
  }

  async findById(id: string): Promise<AiAccount | undefined> {
    const a = await this.db.aiAccount.findUnique({ where: { id }, include });
    return a ? mapAiAccount(a) : undefined;
  }

  async create(input: AiAccountInput): Promise<AiAccount> {
    const a = await this.db.aiAccount.create({
      data: { id: newId(), provider: input.provider, label: input.label, machineId: input.machine_id, configDir: input.config_dir ?? null, exclusiveProjectId: input.exclusive_project_id ?? null },
      include,
    });
    return mapAiAccount(a);
  }

  async update(id: string, patch: Partial<AiAccountInput>): Promise<AiAccount | undefined> {
    const current = await this.findById(id);
    if (!current) return undefined;
    const a = await this.db.aiAccount.update({
      where: { id },
      data: {
        label: patch.label ?? current.label,
        machineId: patch.machine_id ?? current.machine_id,
        configDir: patch.config_dir === undefined ? current.config_dir : patch.config_dir,
        ...(patch.exclusive_project_id === undefined ? {} : { exclusiveProjectId: patch.exclusive_project_id }),
        ...(patch.exclusive_organization_id === undefined ? {} : { exclusiveOrganizationId: patch.exclusive_organization_id }),
      },
      include,
    });
    return mapAiAccount(a);
  }

  /**
   * The CLI's notice told when the login expires (TER-1079). A date that starts another login (none was
   * known, the known one already passed, or this one is over a day later) also re-arms the warning.
   */
  async noteLoginExpiry(id: string, expiresAt: Date, now: Date): Promise<void> {
    const renewedAfter = new Date(expiresAt.getTime() - LOGIN_RENEWED_MS);
    const fresh = await this.db.aiAccount.updateMany({
      where: { id, OR: [{ loginExpiresAt: null }, { loginExpiresAt: { lt: now } }, { loginExpiresAt: { lt: renewedAfter } }] },
      data: { loginExpiresAt: expiresAt, loginExpiryWarnedAt: null },
    });
    if (fresh.count === 0) await this.db.aiAccount.updateMany({ where: { id }, data: { loginExpiresAt: expiresAt } });
  }

  /** Takes the one warning of this login: true for the caller that got it (both colours may ask). */
  async claimLoginExpiryWarning(id: string, now: Date): Promise<boolean> {
    const r = await this.db.aiAccount.updateMany({ where: { id, loginExpiryWarnedAt: null, loginExpiresAt: { gt: now } }, data: { loginExpiryWarnedAt: now } });
    return r.count > 0;
  }

  /** The login was redone, or the known date passed: nothing is known about the next expiry. */
  async clearLoginExpiry(id: string): Promise<void> {
    await this.db.aiAccount.updateMany({ where: { id, loginExpiresAt: { not: null } }, data: { loginExpiresAt: null, loginExpiryWarnedAt: null } });
  }

  /** TER-1212: the person dismissed this account's "login expired" banner. */
  async dismissLoginWarning(id: string, now: Date): Promise<void> {
    await this.db.aiAccount.updateMany({ where: { id }, data: { loginWarningDismissedAt: now } });
  }

  /** The login works again, or the account is back in a project's Setup: its banner may show again. */
  async clearLoginWarningDismissal(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.aiAccount.updateMany({ where: { id: { in: [...ids] }, loginWarningDismissedAt: { not: null } }, data: { loginWarningDismissedAt: null } });
  }

  async delete(id: string): Promise<boolean> {
    const r = await this.db.aiAccount.deleteMany({ where: { id } });
    return r.count > 0;
  }
}
