import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import type { OrgWithoutAdmin } from '../../lib/types';
import { useTranslation } from '../../i18n';
import { ConfirmDialog } from '../Modal';
import { ORG_ROLE_LABEL } from './OrganizationsView';

/**
 * Configurações → Organizações, for the instance admin (grant `organizations:update`, TER-1265): the
 * organizations left without any admin (the last one deleted their account and no approver was left to take
 * over). Names one of the members admin, or deletes the organization when no project points at it. Shows
 * nothing while every organization has an admin.
 */
export function OrgsWithoutAdmin({ onChanged }: { onChanged: () => void }) {
  const { t } = useTranslation();
  const [orgs, setOrgs] = useState<OrgWithoutAdmin[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<OrgWithoutAdmin | null>(null);

  const load = useCallback(async () => {
    try {
      setOrgs((await api.orgs.withoutAdmin()).organizations);
    } catch {
      setOrgs([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível concluir.'));
    }
  };

  if (!orgs || orgs.length === 0) return null;

  return (
    <section aria-labelledby="orgs-without-admin" className="space-y-3 rounded-lg border border-warn/30 bg-bg-2 p-4">
      <h2 id="orgs-without-admin" className="text-sm font-semibold text-fg">
        {t('Organizações sem admin')}
      </h2>
      <p className="text-sm text-fg-muted">
        {t('O último admin destas organizações excluiu a conta e não havia aprovador para assumir. Como administrador do termhub, nomeie um dos membros admin, ou apague a organização quando ela não tiver projetos.')}
      </p>
      {error && <p className="text-sm text-danger">{error}</p>}
      <ul className="space-y-3">
        {orgs.map((o) => (
          <OrgRow key={o.id} org={o} onAppoint={(userId) => void act(() => api.orgs.appointAdmin(o.id, userId))} onDelete={() => setDeleting(o)} />
        ))}
      </ul>
      <ConfirmDialog
        open={!!deleting}
        title={t('Apagar organização')}
        message={t('Apagar a organização {{name}}? Os membros saem dela, e as contas de IA e integrações exclusivas voltam a servir qualquer projeto do dono.', { name: deleting?.name ?? '' })}
        confirmLabel={t('Apagar')}
        danger
        onConfirm={() => {
          const o = deleting;
          setDeleting(null);
          if (o) void act(() => api.orgs.removeWithoutAdmin(o.id));
        }}
        onCancel={() => setDeleting(null)}
      />
    </section>
  );
}

function OrgRow({ org, onAppoint, onDelete }: { org: OrgWithoutAdmin; onAppoint: (userId: string) => void; onDelete: () => void }) {
  const { t } = useTranslation();
  const [pick, setPick] = useState(org.members[0]?.user_id ?? '');
  return (
    <li className="space-y-2 rounded-md border border-line p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium text-fg">{org.name}</span>
        <span className="text-xs text-fg-dim">
          {t('Membros: {{n}}', { n: org.members.length })} · {t('Projetos: {{n}}', { n: org.projects })}
        </span>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {org.members.length > 0 && (
          <>
            <label className="flex flex-col gap-1 text-xs text-fg-dim">
              {t('Novo admin')}
              <select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
                {org.members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.name} · {m.email} · {t(ORG_ROLE_LABEL[m.role])}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn-primary" disabled={!pick} onClick={() => onAppoint(pick)}>
              {t('Nomear admin')}
            </button>
          </>
        )}
        <button
          type="button"
          className="btn-ghost text-danger"
          disabled={org.projects > 0}
          title={org.projects > 0 ? t('Só dá para apagar uma organização sem projetos.') : undefined}
          onClick={onDelete}
        >
          {t('Apagar organização')}
        </button>
      </div>
    </li>
  );
}
