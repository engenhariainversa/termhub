import type { SupportAttachment } from '../db/repositories/support-tickets.js';
import { t, type Locale } from '../i18n/index.js';

const size = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/**
 * TER-1248: the description of the bug card a ticket becomes, in the project owner's language: what the person
 * wrote, then who opened it, from which organization, and the attachments with their download links (the
 * owner, the org's admins and approvers, and the person who sent them can open them).
 */
export function ticketCardDescription(input: {
  locale: Locale;
  description: string;
  orgName: string;
  creator: { name: string; email: string };
  attachments: Array<Pick<SupportAttachment, 'id' | 'name' | 'kind' | 'bytes'>>;
  publicUrl: string;
}): string {
  const { locale } = input;
  const lines = [input.description.trim(), '', '---', t(locale, 'Chamado de suporte aberto por {{name}} ({{email}}) no portal da organização {{org}}.', { name: input.creator.name, email: input.creator.email, org: input.orgName })];
  if (input.attachments.length > 0) {
    lines.push('', t(locale, 'Anexos:'));
    const base = input.publicUrl.replace(/\/+$/, '');
    for (const a of input.attachments) lines.push(`- [${a.name.replace(/[[\]]/g, '_')}](${base}/api/support/attachments/${a.id}) (${a.kind}, ${size(a.bytes)})`);
  }
  return lines.join('\n').slice(0, 20000);
}
