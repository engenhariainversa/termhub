import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useData } from '../../lib/data';
import type { OrgProject } from '../../lib/types';
import { useTranslation } from '../../i18n';
import type { OrgWithRole } from './OrganizationsView';

/**
 * The organization's projects (TER-1247): its admin moves one of their own personal projects in, takes one
 * out, and turns its tickets portal on or off. Moving a project between two organizations is not offered:
 * take it out of one first.
 */
export function OrgProjects({ org, onChanged }: { org: OrgWithRole; onChanged: () => Promise<void> }) {
  const { t } = useTranslation();
  const { user, can } = useAuth();
  const { projects: mine, refresh: refreshData } = useData();
  const [projects, setProjects] = useState<OrgProject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState('');

  const load = useCallback(async () => {
    try {
      setProjects((await api.orgs.projects(org.id)).projects);
    } catch {
      setError(t('Não foi possível carregar os projetos.'));
    }
  }, [org.id, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      await load();
      // the project list elsewhere (grouped by organization) reads organization_id from the data context
      await Promise.all([onChanged(), refreshData().catch(() => {})]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    }
  };

  const mayMove = can('projects', 'update');
  const personal = mine.filter((p) => p.owner_id === user?.id && !p.organization_id && p.status !== 'archived' && !projects?.some((o) => o.id === p.id));

  return (
    <div className="space-y-4">
      {error && <p className="text-sm text-danger">{error}</p>}
      {projects === null ? (
        <p className="text-sm text-fg-dim">{t('Carregando…')}</p>
      ) : projects.length === 0 ? (
        <p className="text-sm text-fg-dim">{t('Nenhum projeto nesta organização.')}</p>
      ) : (
        <ul className="space-y-2">
          {projects.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
              <p className="min-w-0 flex-1 truncate text-sm text-fg">
                {p.name} <span className="text-xs text-fg-dim">{p.key}</span>
              </p>
              <label className="flex items-center gap-2 text-xs text-fg-muted">
                <input type="checkbox" checked={p.support_enabled} onChange={(e) => void act(() => api.orgs.setSupport(org.id, p.id, e.target.checked))} />
                {t('Recebe chamados')}
              </label>
              {mayMove && p.owner_id === user?.id && (
                <button type="button" className="btn-ghost shrink-0" onClick={() => void act(() => api.orgs.detachProject(org.id, p.id))}>
                  {t('Tirar da organização')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {mayMove && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Trazer um projeto pessoal')}
            <select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">{personal.length ? t('Escolha um projeto') : t('Nenhum projeto pessoal disponível')}</option>
              {personal.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn-primary"
            disabled={!pick}
            onClick={() =>
              void act(async () => {
                await api.orgs.attachProject(org.id, pick);
                setPick('');
              })
            }
          >
            {t('Trazer para a organização')}
          </button>
        </div>
      )}
      <p className="text-xs text-fg-dim">{t('Os projetos da organização usam só as contas de IA e integrações dela, ou as livres; a memória deles não se mistura com a dos seus projetos pessoais.')}</p>
    </div>
  );
}
