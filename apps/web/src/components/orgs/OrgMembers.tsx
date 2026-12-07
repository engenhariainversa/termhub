import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import type { OrgMember, OrgRole } from '../../lib/types';
import { useTranslation } from '../../i18n';
import { ORG_ROLE_LABEL, type OrgWithRole } from './OrganizationsView';

const ROLES: OrgRole[] = ['admin', 'approver', 'collaborator'];

/** An admin's list of the organization's members: add by e-mail, change a role, remove (TER-1247). */
export function OrgMembers({ org }: { org: OrgWithRole }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<OrgRole>('collaborator');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setMembers((await api.orgs.members(org.id)).members);
    } catch {
      setError(t('Não foi possível carregar os membros.'));
    }
  }, [org.id, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api.orgs.addMember(org.id, { email: email.trim(), role });
      setEmail('');
      setNotice(
        r.new_account
          ? r.mail.sent
            ? t('Convite enviado para {{email}}.', { email: r.member.email })
            : t('{{email}} foi adicionado, mas o e-mail de convite não saiu: avise a pessoa.', { email: r.member.email })
          : t('{{email}} já tinha conta e entrou na organização.', { email: r.member.email }),
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível adicionar.'));
    } finally {
      setBusy(false);
    }
  };

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await work();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    }
  };

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-danger">{error}</p>}
      {notice && <p className="text-sm text-ok">{notice}</p>}
      {members === null ? (
        <p className="text-sm text-fg-dim">{t('Carregando…')}</p>
      ) : (
        <ul className="space-y-2">
          {members.map((m) => (
            <li key={m.user_id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">{m.name || m.email}</p>
                <p className="truncate text-xs text-fg-dim">
                  {m.email}
                  {m.invited_at && !m.last_login_at ? ` · ${t('convite pendente')}` : ''}
                </p>
              </div>
              <select className="input w-auto" aria-label={t('Papel de {{name}}', { name: m.name || m.email })} value={m.role} onChange={(e) => void act(() => api.orgs.setRole(org.id, m.user_id, e.target.value as OrgRole))}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {t(ORG_ROLE_LABEL[r])}
                  </option>
                ))}
              </select>
              {m.user_id !== user?.id && (
                <button type="button" className="btn-ghost shrink-0" onClick={() => void act(() => api.orgs.removeMember(org.id, m.user_id))}>
                  {t('Remover')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => void add(e)} aria-labelledby="org-member-new" className="space-y-2">
        <h2 id="org-member-new" className="text-sm font-semibold text-fg">
          {t('Adicionar pessoa')}
        </h2>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('E-mail')}
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Papel')}
            <select className="input" value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(ORG_ROLE_LABEL[r])}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn-primary" disabled={busy || !email.trim()}>
            {t('Adicionar')}
          </button>
        </div>
        <p className="text-xs text-fg-dim">
          {t('Quem ainda não tem conta recebe um convite por e-mail. Colaboradores só veem o portal de chamados e os próprios chamados; aprovadores e admins veem os projetos da organização.')}
        </p>
      </form>
    </div>
  );
}
