import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import type { Organization, OrgRole } from '../../lib/types';
import { tk, useTranslation } from '../../i18n';
import { ConfirmDialog } from '../Modal';
import { OrgMembers } from './OrgMembers';
import { OrgProjects } from './OrgProjects';
import { SupportRulesPanel } from './SupportRulesPanel';
import { OrgChecklist } from './onboarding/OrgChecklist';
import { OrgsWithoutAdmin } from './OrgsWithoutAdmin';

export type OrgWithRole = Organization & { role: OrgRole };

export const ORG_ROLE_LABEL: Record<OrgRole, string> = { admin: tk('Admin'), approver: tk('Aprovador'), collaborator: tk('Colaborador') };

/** The organization last picked in the selector, kept on this browser (TER-1247). */
const LAST_ORG_KEY = 'termhub.settings.org';
function readLastOrg(): string | null {
  try {
    return localStorage.getItem(LAST_ORG_KEY);
  } catch {
    return null;
  }
}
function writeLastOrg(id: string) {
  try {
    localStorage.setItem(LAST_ORG_KEY, id);
  } catch {
    // private mode or a full storage: the choice just is not remembered
  }
}

/** Splits "acme.com, acme.com.br" or one per line into the list the server normalises. */
export const parseDomains = (text: string): string[] =>
  text
    .split(/[\s,;]+/)
    .map((d) => d.trim())
    .filter(Boolean);

type Tab = 'members' | 'projects' | 'triage' | 'general';
const TABS: { key: Tab; label: string }[] = [
  { key: 'members', label: tk('Membros') },
  { key: 'projects', label: tk('Projetos') },
  { key: 'triage', label: tk('Triagem dos chamados') },
  { key: 'general', label: tk('Geral') },
];
const isTab = (v: string | null): v is Tab => TABS.some((x) => x.key === v);

/**
 * Configurações → Organizações (TER-1247, flag `organizations`). A person may belong to several organizations
 * and keep a personal account: the selector picks which one is shown. An admin manages its members, projects
 * and name/domains; an approver or a collaborator sees their role and may leave.
 */
export function OrganizationsView() {
  const { t } = useTranslation();
  const { can, refresh } = useAuth();
  const [orgs, setOrgs] = useState<OrgWithRole[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // a link may open one organization on one tab (the onboarding checklist does: ?org=<id>&tab=triage)
  const [params] = useSearchParams();
  const linkedOrg = params.get('org');
  const linkedTab = params.get('tab');

  const load = useCallback(async (pick?: string) => {
    setLoadFailed(false);
    try {
      const list = (await api.orgs.list()).organizations.sort((a, b) => a.name.localeCompare(b.name));
      setOrgs(list);
      const wanted = pick ?? linkedOrg ?? readLastOrg();
      setSelected(list.find((o) => o.id === wanted)?.id ?? list[0]?.id ?? null);
    } catch {
      setLoadFailed(true);
    }
  }, [linkedOrg]);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = (id: string) => {
    setSelected(id);
    writeLastOrg(id);
  };

  // the memberships also ride on /auth/me (the grouped project list reads them there)
  const changed = async (pick?: string) => {
    await load(pick);
    await refresh().catch(() => {});
  };

  if (loadFailed)
    return (
      <div className="space-y-2 text-sm">
        <p className="text-danger">{t('Não foi possível carregar as organizações.')}</p>
        <button type="button" className="btn-ghost" onClick={() => void load()}>
          {t('Tentar de novo')}
        </button>
      </div>
    );
  if (orgs === null) return <p className="text-sm text-fg-dim">{t('Carregando…')}</p>;

  const current = orgs.find((o) => o.id === selected) ?? null;
  const mayCreate = can('organizations', 'create');

  return (
    <div className="space-y-6">
      <p className="text-sm text-fg-muted">
        {t('Uma organização reúne projetos de uma empresa, as pessoas que trabalham neles e as contas de IA e integrações que só esses projetos usam. Seus projetos pessoais continuam só seus.')}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        {orgs.length > 0 && (
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Organização')}
            <select className="input" value={selected ?? ''} onChange={(e) => choose(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} · {t(ORG_ROLE_LABEL[o.role])}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* TER-1248: the organization's support portal, for anyone who also has the main app */}
        {current && (
          <a className="btn-ghost" href={`/portal/${encodeURIComponent(current.id)}`}>
            {t('Abrir portal de suporte')}
          </a>
        )}
        {/* TER-1250: the ticket dashboard, for the organization's admins and approvers */}
        {current && (current.role === 'admin' || current.role === 'approver') && (
          <a className="btn-ghost" href={`/support/${encodeURIComponent(current.id)}`}>
            {t('Abrir painel de chamados')}
          </a>
        )}
        {mayCreate && !creating && (
          <>
            <Link to="/organizations/start" className="btn-primary">
              {t('Criar com o passo a passo')}
            </Link>
            <button type="button" className="btn-ghost" onClick={() => setCreating(true)}>
              {t('Nova organização')}
            </button>
          </>
        )}
      </div>
      {orgs.length === 0 && !creating && <p className="text-sm text-fg-dim">{t('Você não faz parte de nenhuma organização.')}</p>}
      {creating && (
        <CreateOrg
          onCancel={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            writeLastOrg(id);
            void changed(id);
          }}
        />
      )}
      {current && !creating && <OrgDetail key={current.id} org={current} onChanged={changed} initialTab={current.id === linkedOrg && isTab(linkedTab) ? linkedTab : undefined} />}
      {can('organizations', 'update') && <OrgsWithoutAdmin onChanged={() => void changed()} />}
    </div>
  );
}

function CreateOrg({ onCancel, onCreated }: { onCancel: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [domains, setDomains] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.orgs.create({ name: name.trim(), domains: parseDomains(domains) });
      onCreated(r.organization.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível criar a organização.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} aria-labelledby="org-new" className="space-y-3 rounded-lg border border-line bg-bg-2 p-4">
      <h2 id="org-new" className="text-sm font-semibold text-fg">
        {t('Nova organização')}
      </h2>
      <label className="flex flex-col gap-1 text-xs text-fg-dim">
        {t('Nome')}
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
      </label>
      <DomainsField value={domains} onChange={setDomains} />
      {error && <p className="text-sm text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
          {t('Criar organização')}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          {t('Cancelar')}
        </button>
      </div>
    </form>
  );
}

function DomainsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-1 text-xs text-fg-dim">
      <label htmlFor="org-domains">{t('Domínios de e-mail')}</label>
      {/* i18n-ignore: an example domain, not copy */}
      <input id="org-domains" className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder="empresa.com.br, empresa.com" />
      <span>{t('Só e-mails desses domínios entram como colaborador. Admins e aprovadores podem ser de qualquer domínio.')}</span>
    </div>
  );
}

function OrgDetail({ org, onChanged, initialTab }: { org: OrgWithRole; onChanged: (pick?: string) => Promise<void>; initialTab?: Tab }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>(initialTab ?? 'members');
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const leave = async () => {
    setError(null);
    try {
      await api.orgs.removeMember(org.id, user!.id);
      setLeaving(false);
      await onChanged();
    } catch (err) {
      setLeaving(false);
      setError(err instanceof ApiError ? err.message : t('Não foi possível sair da organização.'));
    }
  };

  const leaveButton = (
    <button type="button" className="btn-ghost" onClick={() => setLeaving(true)}>
      {t('Sair da organização')}
    </button>
  );
  const confirm = (
    <ConfirmDialog
      open={leaving}
      title={t('Sair da organização')}
      message={t('Você deixa de ver os projetos e chamados de {{organization}}. Seus projetos pessoais não mudam.', { organization: org.name })}
      confirmLabel={t('Sair')}
      danger
      onConfirm={leave}
      onCancel={() => setLeaving(false)}
    />
  );

  if (org.role !== 'admin') {
    return (
      <section className="space-y-3">
        <p className="text-sm text-fg">
          {org.role === 'approver' ? t('Você é aprovador desta organização.') : t('Você é colaborador desta organização.')}
        </p>
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-fg">{t('Triagem dos chamados')}</h3>
          <SupportRulesPanel orgId={org.id} canEdit={false} />
        </div>
        {error && <p className="text-sm text-danger">{error}</p>}
        {leaveButton}
        {confirm}
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <OrgChecklist orgId={org.id} />
      <div role="tablist" className="flex gap-1 border-b border-line">
        {TABS.map((x) => (
          <button
            key={x.key}
            role="tab"
            type="button"
            aria-selected={tab === x.key}
            onClick={() => setTab(x.key)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === x.key ? 'border-accent text-fg' : 'border-transparent text-fg-muted hover:text-fg'}`}
          >
            {t(x.label)}
          </button>
        ))}
      </div>
      {tab === 'members' && <OrgMembers org={org} />}
      {tab === 'projects' && <OrgProjects org={org} onChanged={() => onChanged(org.id)} />}
      {tab === 'triage' && <SupportRulesPanel orgId={org.id} canEdit />}
      {tab === 'general' && <OrgGeneral org={org} onChanged={onChanged} />}
      {error && <p className="text-sm text-danger">{error}</p>}
      {tab === 'general' && leaveButton}
      {confirm}
    </section>
  );
}

function OrgGeneral({ org, onChanged }: { org: OrgWithRole; onChanged: (pick?: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [name, setName] = useState(org.name);
  const [domains, setDomains] = useState(org.domains.join(', '));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await api.orgs.update(org.id, { name: name.trim(), domains: parseDomains(domains) });
      setSaved(true);
      await onChanged(org.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setDeleting(false);
    setError(null);
    try {
      await api.orgs.remove(org.id);
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível apagar a organização.'));
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-3">
      <label className="flex flex-col gap-1 text-xs text-fg-dim">
        {t('Nome')}
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </label>
      <DomainsField value={domains} onChange={setDomains} />
      {error && <p className="text-sm text-danger">{error}</p>}
      {saved && <p className="text-sm text-ok">{t('Salvo.')}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-primary" disabled={busy || !name.trim()}>
          {t('Salvar')}
        </button>
        <button type="button" className="btn-ghost text-danger" onClick={() => setDeleting(true)}>
          {t('Apagar organização')}
        </button>
      </div>
      <ConfirmDialog
        open={deleting}
        title={t('Apagar organização')}
        message={t('Os membros perdem o acesso a {{organization}}. Tire os projetos da organização antes.', { organization: org.name })}
        confirmLabel={t('Apagar')}
        danger
        onConfirm={remove}
        onCancel={() => setDeleting(false)}
      />
    </form>
  );
}
