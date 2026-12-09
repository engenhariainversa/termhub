import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useData } from '../../../lib/data';
import type { OrgOnboarding } from '../../../lib/types';
import { useTranslation } from '../../../i18n';
import { ProjectForm } from '../../ProjectForm';
import { StepIntro } from './parts';

/**
 * Step 2 (TER-1269): the organization's first project. Its owner creates one (machine, folder) or brings one of
 * their personal projects, sees which GitHub repository each uses and turns on "Recebe chamados".
 */
export function ProjectStep({ view, reload }: { view: OrgOnboarding; reload: () => Promise<void> }) {
  const { t } = useTranslation();
  const { user, can } = useAuth();
  const { projects: mine, refresh: refreshData } = useData();
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [creating, setCreating] = useState(false);
  const orgId = view.organization.id;

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      await Promise.all([reload(), refreshData().catch(() => {})]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    }
  };

  const mayMove = can('projects', 'update');
  const mayCreate = can('projects', 'create');
  const personal = mine.filter((p) => p.owner_id === user?.id && !p.organization_id && p.status !== 'archived');

  return (
    <div className="space-y-5">
      <StepIntro
        title={t('Primeiro projeto')}
        text={t('Os chamados e o trabalho dos agentes acontecem num projeto: uma pasta numa máquina sua, com o repositório GitHub do aplicativo. Crie um novo ou traga um projeto pessoal; ele continua seu, agora dentro da organização.')}
      />
      {error && <p className="text-sm text-danger">{error}</p>}
      {view.projects.length === 0 ? (
        <p className="text-sm text-fg-dim">{t('Nenhum projeto nesta organização ainda.')}</p>
      ) : (
        <ul className="space-y-2">
          {view.projects.map((p) => {
            const own = p.owner_id === user?.id;
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-fg">
                    {p.name} <span className="text-xs text-fg-dim">{p.key}</span>
                  </p>
                  <p className="truncate text-xs text-fg-dim">
                    {p.repo ? t('Repositório: {{repo}}', { repo: p.repo }) : t('Sem repositório GitHub configurado')}
                    {own && (
                      <>
                        {' · '}
                        <Link to={`/projects/${p.id}/settings`} className="text-accent hover:underline">
                          {p.repo ? t('Setup') : t('Configurar no Setup')}
                        </Link>
                      </>
                    )}
                  </p>
                </div>
                <label className="flex items-center gap-2 text-xs text-fg-muted">
                  <input type="checkbox" checked={p.support_enabled} onChange={(e) => void act(() => api.orgs.setSupport(orgId, p.id, e.target.checked))} />
                  {t('Recebe chamados')}
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {mayCreate && (
          <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
            {t('Criar projeto novo')}
          </button>
        )}
        {mayMove && personal.length > 0 && (
          <>
            <label className="flex flex-col gap-1 text-xs text-fg-dim">
              {t('ou traga um projeto pessoal')}
              <select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">{t('Escolha um projeto')}</option>
                {personal.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn-ghost"
              disabled={!pick}
              onClick={() =>
                void act(async () => {
                  await api.orgs.attachProject(orgId, pick);
                  setPick('');
                })
              }
            >
              {t('Trazer para a organização')}
            </button>
          </>
        )}
      </div>
      <p className="text-xs text-fg-dim">
        {t('«Recebe chamados» deixa o projeto aparecer no portal onde os colaboradores abrem chamados. O portal está em construção: a marcação já fica salva para quando ele chegar.')}
      </p>
      {creating && (
        <ProjectForm
          open
          onClose={() => setCreating(false)}
          onCreated={(project) => act(() => api.orgs.attachProject(orgId, project.id))}
        />
      )}
    </div>
  );
}
