import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { useFeatureFlag } from '../../../lib/feature-flags';
import type { OrgOnboarding, OrgOnboardingStep } from '../../../lib/types';
import { useTranslation } from '../../../i18n';
import { PageFrame } from '../../PageHeader';
import { parseDomains } from '../OrganizationsView';
import { AccountsStep } from './AccountsStep';
import { GovernanceStep } from './GovernanceStep';
import { ChecklistItems } from './OrgChecklist';
import { PeopleStep } from './PeopleStep';
import { ProjectStep } from './ProjectStep';
import { RolesExplainer, StepIntro } from './parts';
import { isStep, onboardingPath, STEPS } from './steps';

type Screen = OrgOnboardingStep | 'done';

/**
 * TER-1269: the guided onboarding of an organization, `/organizations/start` (create) and
 * `/organizations/:id/start?step=…` (resume). Every step can be left, skipped and come back to: what is done is
 * read from what exists (members, projects, accounts), and the server keeps only the skipped steps and the
 * governance review. Behind the `organizations` flag; the steps after the first are for the organization's admins.
 */
export function OrgOnboardingPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id?: string }>();
  const enabled = useFeatureFlag('organizations');
  if (!enabled)
    return (
      <PageFrame title={t('Configurar organização')}>
        <Notice>{t('As organizações estão em acesso antecipado e ainda não foram liberadas para a sua conta. Peça ao admin do termhub para ligar o recurso em teste «organizations».')}</Notice>
      </PageFrame>
    );
  return id ? <Wizard key={id} orgId={id} /> : <CreateOrganization />;
}

function Notice({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-line bg-bg-2 p-4 text-sm text-fg-muted">{children}</p>;
}

/** The stepper on the left (on top on a phone): every step reachable, with how it stands. */
function Stepper({ current, view, onPick }: { current: Screen; view: OrgOnboarding | null; onPick: (s: Screen) => void }) {
  const { t } = useTranslation();
  const stateOf = (step: OrgOnboardingStep) => {
    const items = view?.checklist.items.filter((i) => i.step === step && i.status !== 'available') ?? [];
    if (!view) return null;
    if (items.length > 0 && items.every((i) => i.status === 'done')) return 'done';
    if (items.some((i) => i.status === 'skipped')) return 'skipped';
    return null;
  };
  const entries: { key: Screen; label: string; hint: string }[] = [...STEPS, { key: 'done', label: t('Pronto'), hint: t('O que falta') }];
  return (
    <nav aria-label={t('Passos')} className="lg:w-56 lg:shrink-0">
      <ol className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
        {entries.map((s, i) => {
          const state = s.key === 'done' ? null : stateOf(s.key);
          const active = s.key === current;
          return (
            <li key={s.key} className="shrink-0">
              <button
                type="button"
                disabled={!view && s.key !== 'organization'}
                aria-current={active ? 'step' : undefined}
                onClick={() => onPick(s.key)}
                className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm disabled:opacity-50 ${active ? 'bg-bg-3 text-fg' : 'text-fg-muted hover:bg-bg-2 hover:text-fg'}`}
              >
                <span aria-hidden className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] ${state === 'done' ? 'border-ok text-ok' : active ? 'border-accent text-accent' : 'border-line'}`}>
                  {state === 'done' ? '✓' : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block whitespace-nowrap">{s.key === 'done' ? s.label : t(s.label)}</span>
                  <span className="hidden text-xs text-fg-dim lg:block">
                    {s.key === 'done' ? s.hint : t(s.hint)}
                    {state === 'skipped' ? ` · ${t('pulado')}` : ''}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function OrgForm({ initial, submitLabel, onSubmit }: { initial: { name: string; domains: string[] }; submitLabel: string; onSubmit: (input: { name: string; domains: string[] }) => Promise<void> }) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial.name);
  const [domains, setDomains] = useState(initial.domains.join(', '));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ name: name.trim(), domains: parseDomains(domains) });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <label className="flex flex-col gap-1 text-xs text-fg-dim">
        {t('Nome da organização')}
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
      </label>
      <div className="flex flex-col gap-1 text-xs text-fg-dim">
        <label htmlFor="onboarding-domains">{t('Domínios de e-mail')}</label>
        {/* i18n-ignore: an example domain, not copy */}
        <input id="onboarding-domains" className="input" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="empresa.com.br, empresa.com" />
        <span>{t('Só e-mails desses domínios entram como colaborador. Admins e aprovadores podem ser de qualquer domínio (um consultor, um fornecedor).')}</span>
      </div>
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-fg-dim">{t('Papéis')}</p>
        <RolesExplainer />
      </div>
      {error && <p className="text-sm text-danger">{error}</p>}
      <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
        {submitLabel}
      </button>
    </form>
  );
}

/** Step 1 before the organization exists: whoever has `organizations:create` creates it and becomes its admin. */
function CreateOrganization() {
  const { t } = useTranslation();
  const { can, refresh } = useAuth();
  const navigate = useNavigate();
  return (
    <PageFrame title={t('Configurar organização')}>
      <div className="flex flex-col gap-6 lg:flex-row">
        <Stepper current="organization" view={null} onPick={() => {}} />
        <section className="min-w-0 flex-1 space-y-4">
          <StepIntro title={t('Crie a organização')} text={t('A organização reúne os projetos da empresa, as pessoas que trabalham neles e as contas que só esses projetos usam. Você vira admin dela; seus projetos pessoais continuam só seus.')} />
          {can('organizations', 'create') ? (
            <OrgForm
              initial={{ name: '', domains: [] }}
              submitLabel={t('Criar organização')}
              onSubmit={async (input) => {
                const r = await api.orgs.create(input);
                await refresh().catch(() => {});
                navigate(onboardingPath(r.organization.id, 'project'));
              }}
            />
          ) : (
            <Notice>{t('Sua conta ainda não pode criar organizações. Peça ao admin do termhub a permissão «Organizações: criar», ou peça a quem já administra a organização da sua empresa para adicionar você.')}</Notice>
          )}
        </section>
      </div>
    </PageFrame>
  );
}

function Wizard({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const { refresh: refreshAuth } = useAuth();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<OrgOnboarding | null>(null);
  const [failure, setFailure] = useState<'forbidden' | 'missing' | 'error' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setView(await api.orgs.onboarding(orgId));
      setFailure(null);
    } catch (err) {
      setFailure(err instanceof ApiError && err.status === 403 ? 'forbidden' : err instanceof ApiError && err.status === 404 ? 'missing' : 'error');
    }
  }, [orgId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const wanted = params.get('step');
  const screen: Screen = wanted === 'done' ? 'done' : isStep(wanted) ? wanted : (view?.checklist.next_step ?? 'done');
  const go = (s: Screen) => {
    setError(null);
    setParams({ step: s });
  };
  const index = STEPS.findIndex((s) => s.key === screen);
  const nextOf = (): Screen => STEPS[index + 1]?.key ?? 'done';

  if (failure)
    return (
      <PageFrame title={t('Configurar organização')}>
        <div className="space-y-3">
          <Notice>
            {failure === 'forbidden'
              ? t('Só os admins da organização fazem a configuração guiada.')
              : failure === 'missing'
                ? t('Organização não encontrada.')
                : t('Não foi possível carregar a configuração da organização.')}
          </Notice>
          {failure === 'error' ? (
            <button type="button" className="btn-ghost" onClick={() => void reload()}>
              {t('Tentar de novo')}
            </button>
          ) : (
            <Link to="/settings/organizations" className="btn-ghost">
              {t('Ir para Organizações')}
            </Link>
          )}
        </div>
      </PageFrame>
    );
  if (!view)
    return (
      <PageFrame title={t('Configurar organização')}>
        <p className="text-sm text-fg-dim">{t('Carregando…')}</p>
      </PageFrame>
    );

  const skippable = screen !== 'organization' && screen !== 'done';
  const stepDone = (s: OrgOnboardingStep) => view.checklist.items.filter((i) => i.step === s && i.status !== 'available').every((i) => i.status === 'done');

  const skip = async () => {
    if (screen === 'done' || screen === 'organization') return;
    setBusy(true);
    setError(null);
    try {
      const skipped = [...new Set([...view.state.skipped, screen])];
      setView(await api.orgs.saveOnboarding(orgId, { skipped }));
      go(nextOf());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    } finally {
      setBusy(false);
    }
  };

  const proceed = async () => {
    setBusy(true);
    setError(null);
    try {
      // continuing past a step brings it back from "skipped"; governance counts as reviewed once continued past
      const skipped = view.state.skipped.filter((s) => s !== screen);
      const reviewing = screen === 'governance' && !view.state.governance_reviewed_at;
      if (skipped.length !== view.state.skipped.length || reviewing) setView(await api.orgs.saveOnboarding(orgId, { skipped, ...(reviewing ? { governance_reviewed: true } : {}) }));
      go(nextOf());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame title={t('Configurar {{organization}}', { organization: view.organization.name })} subtitle={t('Passo a passo da organização')}>
      <div className="flex flex-col gap-6 lg:flex-row">
        <Stepper current={screen} view={view} onPick={go} />
        <section className="min-w-0 flex-1 space-y-6">
          {screen === 'organization' && (
            <>
              <StepIntro title={t('Organização')} text={t('Confira o nome e os domínios de e-mail da empresa. Eles definem quem pode entrar como colaborador.')} />
              <OrgForm
                key={`${view.organization.name}|${view.organization.domains.join(',')}`}
                initial={view.organization}
                submitLabel={t('Salvar e continuar')}
                onSubmit={async (input) => {
                  await api.orgs.update(orgId, input);
                  await Promise.all([reload(), refreshAuth().catch(() => {})]);
                  go('project');
                }}
              />
            </>
          )}
          {screen === 'project' && <ProjectStep view={view} reload={reload} />}
          {screen === 'accounts' && <AccountsStep view={view} reload={reload} />}
          {screen === 'people' && <PeopleStep view={view} reload={reload} />}
          {screen === 'governance' && <GovernanceStep view={view} onEditOrganization={() => go('organization')} />}
          {screen === 'done' && (
            <>
              <StepIntro
                title={view.checklist.ready ? t('A organização está pronta') : t('Quase lá')}
                text={view.checklist.ready ? t('Tudo está configurado. Os itens «Disponível» abrem o portal, as regras de triagem e o painel de chamados.') : t('Clique num item para voltar ao passo dele. Você pode sair e continuar depois: o checklist também fica em Configurações → Organizações.')}
              />
              <ChecklistItems view={view} linkSteps />
              <Link to="/settings/organizations" className="btn-primary inline-flex">
                {t('Ir para a organização')}
              </Link>
            </>
          )}
          {error && <p className="text-sm text-danger">{error}</p>}
          {screen !== 'organization' && screen !== 'done' && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
              <button type="button" className="btn-ghost" onClick={() => go(STEPS[index - 1]?.key ?? 'organization')}>
                {t('Voltar')}
              </button>
              <span className="flex-1" />
              {skippable && !stepDone(screen) && (
                <button type="button" className="btn-ghost" disabled={busy} onClick={() => void skip()}>
                  {t('Pular este passo')}
                </button>
              )}
              <button type="button" className="btn-primary" disabled={busy} onClick={() => void proceed()}>
                {screen === 'governance' ? t('Revisei, continuar') : t('Continuar')}
              </button>
            </div>
          )}
        </section>
      </div>
    </PageFrame>
  );
}
