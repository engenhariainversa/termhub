import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../../lib/api';
import type { AiAccount, Integration, OrgOnboarding } from '../../../lib/types';
import { useTranslation } from '../../../i18n';
import { StepIntro } from './parts';

/**
 * Step 3 (TER-1269): the AI accounts and the GitHub integration the organization's agents use. The admin marks
 * their own accounts and integrations as exclusive to the organization (only its projects use them); the counts
 * include the ones other admins marked.
 */
export function AccountsStep({ view, reload }: { view: OrgOnboarding; reload: () => Promise<void> }) {
  const { t } = useTranslation();
  const orgId = view.organization.id;
  const [accounts, setAccounts] = useState<AiAccount[] | null>(null);
  const [integrations, setIntegrations] = useState<Integration[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [a, i] = await Promise.allSettled([api.aiAccounts.list(), api.integrations.list()]);
    setAccounts(a.status === 'fulfilled' ? a.value.accounts : []);
    setIntegrations(i.status === 'fulfilled' ? i.value.integrations.filter((x) => x.provider === 'github') : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      await Promise.all([load(), reload()]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    }
  };

  const accountWhere = (a: AiAccount) =>
    a.exclusive_organization
      ? a.exclusive_organization.id === orgId
        ? t('Só desta organização')
        : t('Só da organização {{name}}', { name: a.exclusive_organization.name })
      : a.exclusive_project
        ? t('Só do projeto {{name}}', { name: a.exclusive_project.name })
        : t('Livre: qualquer projeto seu');

  return (
    <div className="space-y-6">
      <StepIntro
        title={t('Contas da organização')}
        text={t('Os agentes corrigem os chamados com as contas de IA e o GitHub que você ligar aqui. Uma conta exclusiva da organização só roda nos projetos dela: nunca num projeto pessoal nem de outra organização.')}
      />
      {error && <p className="text-sm text-danger">{error}</p>}

      <section aria-labelledby="onb-ai" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="onb-ai" className="text-sm font-semibold text-fg">
            {t('Contas de IA')}
          </h3>
          <span className="text-xs text-fg-dim">{t('Exclusivas da organização: {{n}}', { n: view.ai_accounts })}</span>
        </div>
        {accounts === null ? (
          <p className="text-sm text-fg-dim">{t('Carregando…')}</p>
        ) : accounts.length === 0 ? (
          <p className="text-sm text-fg-dim">{t('Você ainda não tem contas de IA no termhub.')}</p>
        ) : (
          <ul className="space-y-2">
            {accounts.map((a) => {
              const here = a.exclusive_organization?.id === orgId;
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-fg">{a.label}</p>
                    <p className="truncate text-xs text-fg-dim">{accountWhere(a)}</p>
                  </div>
                  <button type="button" className={here ? 'btn-ghost' : 'btn-primary'} onClick={() => void act(() => api.aiAccounts.update(a.id, { exclusive_organization_id: here ? null : orgId }))}>
                    {here ? t('Liberar') : t('Usar só nesta organização')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <Link to="/settings/ai" className="text-xs text-accent hover:underline">
          {t('Adicionar uma conta de IA em Configurações → Contas de IA')}
        </Link>
      </section>

      <section aria-labelledby="onb-github" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="onb-github" className="text-sm font-semibold text-fg">
            {t('GitHub')}
          </h3>
          <span className="text-xs text-fg-dim">{t('Integrações da organização: {{n}}', { n: view.github_integrations })}</span>
        </div>
        {integrations === null ? (
          <p className="text-sm text-fg-dim">{t('Carregando…')}</p>
        ) : integrations.length === 0 ? (
          <p className="text-sm text-fg-dim">{t('Você ainda não conectou o GitHub.')}</p>
        ) : (
          <ul className="space-y-2">
            {integrations.map((i) => {
              const here = i.organization_id === orgId;
              const elsewhere = !!i.organization_id && !here;
              return (
                <li key={i.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-fg">{i.name}</p>
                    <p className="truncate text-xs text-fg-dim">{here ? t('Só desta organização') : elsewhere ? t('De outra organização') : t('Livre: qualquer projeto seu')}</p>
                  </div>
                  {!elsewhere && (
                    <button type="button" className={here ? 'btn-ghost' : 'btn-primary'} onClick={() => void act(() => api.integrations.update(i.id, { organization_id: here ? null : orgId }))}>
                      {here ? t('Liberar') : t('Usar só nesta organização')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <Link to="/settings/integrations" className="text-xs text-accent hover:underline">
          {t('Conectar o GitHub em Configurações → Integrações')}
        </Link>
        <p className="text-xs text-fg-dim">{t('Depois, escolha a integração e o repositório no Setup de cada projeto da organização.')}</p>
      </section>
    </div>
  );
}
