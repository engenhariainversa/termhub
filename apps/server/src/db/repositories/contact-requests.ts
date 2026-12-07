import type { PrismaClient } from '../prisma.js';
import { newId } from '../../lib/ids.js';

/** A message sent through the contact form of the landing's /enterprise page (TER-1268). */
export interface ContactRequest {
  id: string;
  name: string;
  email: string;
  company: string;
  team_size: string;
  message: string;
  locale: string;
  source: string;
  /** when the notice e-mail went out; null = not sent */
  notified_at: string | null;
  created_at: string;
}

export type ContactRequestInput = Pick<ContactRequest, 'name' | 'email' | 'company' | 'team_size' | 'message' | 'locale'> & { source?: string };

function map(r: {
  id: string; name: string; email: string; company: string; teamSize: string; message: string; locale: string; source: string;
  notifiedAt: Date | null; createdAt: Date;
}): ContactRequest {
  return {
    id: r.id, name: r.name, email: r.email, company: r.company, team_size: r.teamSize, message: r.message, locale: r.locale, source: r.source,
    notified_at: r.notifiedAt ? r.notifiedAt.toISOString() : null, created_at: r.createdAt.toISOString(),
  };
}

export class ContactRequestsRepository {
  constructor(private db: PrismaClient) {}

  async create(input: ContactRequestInput): Promise<ContactRequest> {
    const r = await this.db.contactRequest.create({
      data: {
        id: newId(), name: input.name, email: input.email, company: input.company, teamSize: input.team_size,
        message: input.message, locale: input.locale, source: input.source ?? 'enterprise',
      },
    });
    return map(r);
  }

  async markNotified(id: string): Promise<void> {
    await this.db.contactRequest.updateMany({ where: { id }, data: { notifiedAt: new Date() } });
  }

  async list(): Promise<ContactRequest[]> {
    return (await this.db.contactRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 500 })).map(map);
  }

  /** The retention purge: requests that arrived before `cutoff`. */
  async purgeBefore(cutoff: Date): Promise<number> {
    return (await this.db.contactRequest.deleteMany({ where: { createdAt: { lt: cutoff } } })).count;
  }

  async delete(id: string): Promise<boolean> {
    return (await this.db.contactRequest.deleteMany({ where: { id } })).count > 0;
  }
}
