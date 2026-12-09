import { Link } from 'react-router-dom';
import { useAuth } from '../../../lib/auth';
import { AUTONOMY_LABEL } from '../../../lib/automation';
import { formatDateTime } from '../../../lib/format';
import type { OrgOnboarding } from '../../../lib/types';
import { useTranslation } from '../../../i18n';
import { RolesExplainer, SoonBadge, StepIntro } from './parts';

/**
 * Step 5 (TER-1269): the organization's rules in one place: e-mail domains, who approves tickets, how far each
 * project's agents go on their own, and what a collaborator sees. Decisions of note:1lbz8gkb6fie: a low-severity
 * ticket is fixed and goes to production within the project's autonomy; medium and critical stop at the PR until
 * an approver approves it. The triage and the portal are still being built, and say so.
 */
export function GovernanceStep({ view, onEditOrganization }: { view: OrgOnboarding; onEditOrganization: () => void }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { organization: org, members } = view;

  return (
    <div className="space-y-6">
      <StepIntro title={t('Governança')} text={t('Confira as regras da organização. Você pode mudar cada uma depois; ao continuar, este passo conta como revisado.')} />

      <section aria-labelledby="gov-domains" className="space-y-2">
        <h3 id="gov-domains" className="text-sm font-semibold text-fg">
          {t('Quem pode entrar')}
        </h3>
        <p className="text-sm text-fg-muted">
          {org.domains.length > 0
            ? t('Colaboradores só com e-mail de: {{domains}}.', { domains: org.domains.join(', ') })
            : t('Nenhum domínio cadastrado: ninguém entra como colaborador até você cadastrar um.')}{' '}
          <button type="button" className="text-accent hover:underline" onClick={onEditOrganization}>
            {t('Mudar domínios')}
          </button>
        </p>
        <p className="text-xs text-fg-dim">{t('Um domínio nunca dá acesso sozinho: um admin sempre adiciona a pessoa.')}</p>
      </section>

      <section aria-labelledby="gov-roles" className="space-y-2">
        <h3 id="gov-roles" className="text-sm font-semibold text-fg">
          {t('Papéis e quem aprova os chamados')}
        </h3>
        <RolesExplainer />
        <p className="text-sm text-fg-muted">{t('Admins: {{admins}} · Aprovadores: {{approvers}} · Colaboradores: {{collaborators}}', { admins: members.admins, approvers: members.approvers, collaborators: members.collaborators })}</p>
        {members.approvers === 0 && <p className="text-xs text-fg-dim">{t('Sem aprovadores, os admins aprovam os chamados. Troque o papel de alguém no passo Pessoas.')}</p>}
      </section>

      <section aria-labelledby="gov-severity" className="space-y-2">
        <h3 id="gov-severity" className="flex items-center gap-2 text-sm font-semibold text-fg">
          {t('Gravidade dos chamados')} <SoonBadge />
        </h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
          <li>{t('Baixa: o agente corrige e o projeto segue o nível de autonomia dele (até produção, se permitido).')}</li>
          <li>{t('Média e crítica: o agente para no PR e espera um aprovador ou admin aprovar.')}</li>
          <li>{t('Aprovar o chamado faz o merge do PR; daí em diante vale o nível de autonomia do projeto.')}</li>
        </ul>
        <p className="text-xs text-fg-dim">{t('A triagem automática chega junto com o portal de chamados; as regras de gravidade poderão ser ajustadas pelos admins.')}</p>
      </section>

      <section aria-labelledby="gov-autonomy" className="space-y-2">
        <h3 id="gov-autonomy" className="text-sm font-semibold text-fg">
          {t('Até onde os agentes vão em cada projeto')}
        </h3>
        {view.projects.length === 0 ? (
          <p className="text-sm text-fg-dim">{t('Nenhum projeto nesta organização ainda.')}</p>
        ) : (
          <ul className="space-y-2">
            {view.projects.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
                <p className="min-w-0 flex-1 truncate text-sm text-fg">{p.name}</p>
                <span className="text-xs text-fg-muted">
                  {p.automation_enabled ? t('Automático ligado · {{level}}', { level: t(AUTONOMY_LABEL[p.autonomy]) }) : t('Automático desligado · nível {{level}}', { level: t(AUTONOMY_LABEL[p.autonomy]) })}
                </span>
                {p.owner_id === user?.id && (
                  <Link to={`/projects/${p.id}/settings`} className="text-xs text-accent hover:underline">
                    {t('Ajustar no Setup')}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-fg-dim">{t('Os níveis: só código e PR; merge com CI verde; deploy; publicação. Só o dono do projeto muda o nível, no Setup do projeto.')}</p>
      </section>

      <section aria-labelledby="gov-collab" className="space-y-2">
        <h3 id="gov-collab" className="flex items-center gap-2 text-sm font-semibold text-fg">
          {t('O que o colaborador vê')} <SoonBadge />
        </h3>
        <p className="text-sm text-fg-muted">{t('Só o portal de chamados da organização: abre chamados com anexos (imagem, vídeo, áudio) para os projetos que recebem chamados e acompanha o status dos próprios. Não vê terminais, board, código nem os chamados dos outros.')}</p>
      </section>

      {view.state.governance_reviewed_at && (
        <p className="text-xs text-ok">{t('Revisado em {{date}}.', { date: formatDateTime(view.state.governance_reviewed_at) })}</p>
      )}
    </div>
  );
}
