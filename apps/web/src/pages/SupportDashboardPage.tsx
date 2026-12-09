import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { tk, useTranslation } from '../i18n';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFeatureFlag } from '../lib/feature-flags';
import { formatDateTime } from '../lib/format';
import type { OrgMembership, SupportDashboardTicket, SupportTicketStatus, TicketSeverity } from '../lib/types';
import { LegalAcceptancePage } from '../components/LegalAcceptancePage';
import { PendingDeletionPage } from '../components/PendingDeletionPage';
import { mayApprove, PortalFrame, size, STATUS_CLASS, STATUS_LABEL } from './PortalPage';

const SEVERITY_LABEL: Record<TicketSeverity, string> = { low: tk('Baixa'), medium: tk('Média'), critical: tk('Crítica') };
const SEVERITY_CLASS: Record<TicketSeverity, string> = { low: 'border-line text-fg-muted', medium: 'border-warn/40 text-warn', critical: 'border-danger/40 text-danger' };
const SOURCE_LABEL = { ai: tk('IA'), rules: tk('regras fixas') } as const;
type CiState = NonNullable<SupportDashboardTicket['pull']>['ci_state'];
const CI_LABEL: Record<CiState, string> = { passed: tk('CI verde'), failed: tk('CI vermelho'), running: tk('CI rodando'), none: tk('Sem CI') };
const CI_CLASS: Record<CiState, string> = { passed: 'text-ok', failed: 'text-danger', running: 'text-accent', none: 'text-fg-dim' };
const PR_STATE_LABEL = { open: tk('aberto'), merged: tk('mesclado'), closed: tk('fechado') } as const;

/** The order of the status filter; tickets waiting for an approver come first in the list. */
const STATUS_ORDER: SupportTicketStatus[] = ['awaiting_approval', 'open', 'in_progress', 'resolved', 'refused', 'closed'];
/** The dashboard reads the tickets again this often while it is open (CI and PRs move on their own). */
const REFRESH_MS = 30_000;

const isSeverity = (v: string | null): v is TicketSeverity => v === 'low' || v === 'medium' || v === 'critical';
/** A ticket an approver can still decide: approve one held at the PR, refuse anything not over yet. */
const canApprove = (t: SupportDashboardTicket) => t.triage_action === 'pr' && t.decision === null && t.status !== 'resolved' && t.status !== 'closed';
const canRefuse = (t: SupportDashboardTicket) => t.decision !== 'refused' && t.status !== 'resolved' && t.status !== 'closed' && t.pull?.state !== 'merged';

/**
 * TER-1250: the ticket dashboard of an organization, at `/support/:orgId` (behind `organizations`), for its admins
 * and approvers: every ticket with its severity and the triage's justification, project, status, PR with CI and who
 * opened it. Approving lifts the merge hold (the merge then follows the project's autonomy level); refusing closes
 * the PR and the card, with a reason the collaborator reads in the portal. Outside the app's shell like the portal,
 * since an approver may have no grant in the main app.
 */
export function SupportDashboardPage() {
  const { t } = useTranslation();
  const { user, loading, legal } = useAuth();
  const enabled = useFeatureFlag('organizations');
  const { orgId } = useParams();

  if (loading) return <div className="flex h-full items-center justify-center text-sm text-fg-dim">{t('Carregando…')}</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.deletion_scheduled_at) return <PendingDeletionPage scheduledAt={user.deletion_scheduled_at} />;
  if (legal.pending.length > 0) return <LegalAcceptancePage pending={legal.pending} />;
  if (!enabled) return <Navigate to="/" replace />;

  const orgs = (user.organizations ?? []).filter(mayApprove).sort((a, b) => a.name.localeCompare(b.name));
  // a collaborator (or a person in no organization) has no dashboard: the portal is theirs
  if (orgs.length === 0) return <Navigate to="/portal" replace />;
  const current = orgs.find((o) => o.id === orgId);
  if (!current) return <Navigate to={`/support/${orgs[0]!.id}`} replace />;
  return (
    <PortalFrame orgs={orgs} current={current} area="dashboard">
      <Dashboard key={current.id} org={current} />
    </PortalFrame>
  );
}

function Dashboard({ org }: { org: OrgMembership }) {
  const { t } = useTranslation();
  const [tickets, setTickets] = useState<SupportDashboardTicket[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState<SupportTicketStatus | ''>('');
  const [severity, setSeverity] = useState<TicketSeverity | ''>('');
  const [project, setProject] = useState('');

  const load = useCallback(async () => {
    try {
      setTickets((await api.support.dashboard(org.id)).tickets);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, [org.id]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const projects = useMemo(() => {
    const byId = new Map<string, string>();
    for (const x of tickets ?? []) if (x.project) byId.set(x.project.id, x.project.name);
    return [...byId].sort((a, b) => a[1].localeCompare(b[1]));
  }, [tickets]);
  const counts = useMemo(() => {
    const c: Partial<Record<SupportTicketStatus, number>> = {};
    for (const x of tickets ?? []) c[x.status] = (c[x.status] ?? 0) + 1;
    return c;
  }, [tickets]);
  const shown = useMemo(
    () =>
      (tickets ?? [])
        .filter((x) => (!status || x.status === status) && (!severity || x.severity === severity) && (!project || x.project?.id === project))
        // waiting for an approver first, then newest first (the server's order)
        .sort((a, b) => Number(b.status === 'awaiting_approval') - Number(a.status === 'awaiting_approval')),
    [tickets, status, severity, project],
  );
  const replace = (next: SupportDashboardTicket) => setTickets((list) => (list ?? []).map((x) => (x.id === next.id ? next : x)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-fg-dim">
          {t('Status')}
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value as SupportTicketStatus | '')}>
            <option value="">{t('Todos ({{n}})', { n: tickets?.length ?? 0 })}</option>
            {STATUS_ORDER.map((s) => (
              <option key={s} value={s}>
                {t(STATUS_LABEL[s])} ({counts[s] ?? 0})
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-fg-dim">
          {t('Gravidade')}
          <select className="input" value={severity} onChange={(e) => setSeverity(e.target.value as TicketSeverity | '')}>
            <option value="">{t('Todas')}</option>
            {(['critical', 'medium', 'low'] as const).map((s) => (
              <option key={s} value={s}>
                {t(SEVERITY_LABEL[s])}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-fg-dim">
          {t('Projeto')}
          <select className="input" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">{t('Todos')}</option>
            {projects.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn-ghost text-xs" onClick={() => void load()}>
          {t('Atualizar')}
        </button>
      </div>
      {loadFailed && <p className="text-sm text-danger">{t('Não foi possível carregar os chamados.')}</p>}
      {tickets === null && !loadFailed && <p className="text-sm text-fg-dim">{t('Carregando…')}</p>}
      {tickets?.length === 0 && <p className="text-sm text-fg-dim">{t('Nenhum chamado aberto nesta organização ainda.')}</p>}
      {tickets && tickets.length > 0 && shown.length === 0 && <p className="text-sm text-fg-dim">{t('Nenhum chamado com esses filtros.')}</p>}
      <ul className="space-y-2">
        {shown.map((ticket) => (
          <DashboardItem key={ticket.id} orgId={org.id} ticket={ticket} onChange={replace} />
        ))}
      </ul>
    </div>
  );
}

function DashboardItem({ orgId, ticket, onChange }: { orgId: string; ticket: SupportDashboardTicket; onChange: (t: SupportDashboardTicket) => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<'idle' | 'approve' | 'refuse'>('idle');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notClosed, setNotClosed] = useState<{ number: number; url: string }[]>([]);
  const severity = isSeverity(ticket.severity) ? ticket.severity : null;

  async function approve() {
    setBusy(true);
    setError(null);
    try {
      onChange((await api.support.approve(orgId, ticket.id)).ticket);
      setMode('idle');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível aprovar o chamado.'));
    } finally {
      setBusy(false);
    }
  }

  async function refuse(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.support.refuse(orgId, ticket.id, reason.trim());
      setNotClosed(r.pulls_not_closed);
      onChange(r.ticket);
      setMode('idle');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível recusar o chamado.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="space-y-2 rounded-lg border border-line bg-bg-2 p-3">
      <div className="flex flex-wrap items-start gap-2">
        <span className="min-w-0 flex-1 break-words text-sm font-medium text-fg">{ticket.title}</span>
        {severity ? (
          <span className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${SEVERITY_CLASS[severity]}`}>{t(SEVERITY_LABEL[severity])}</span>
        ) : (
          <span className="shrink-0 rounded border border-line px-1.5 py-0.5 text-xs text-fg-dim">{t('Sem triagem')}</span>
        )}
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${STATUS_CLASS[ticket.status]}`}>{t(STATUS_LABEL[ticket.status])}</span>
      </div>
      <p className="text-xs text-fg-dim">
        {[
          ticket.project?.name,
          ticket.card_ref,
          ticket.created_by ? t('aberto por {{name}} ({{email}})', { name: ticket.created_by.name, email: ticket.created_by.email }) : t('aberto por uma conta excluída'),
          formatDateTime(ticket.created_at),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-fg-muted">{ticket.description}</p>
      {ticket.severity_reason && (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-fg-dim">{t('Justificativa da triagem ({{source}})', { source: t(SOURCE_LABEL[ticket.triage_source ?? 'rules']) })}</summary>
          <p className="mt-1 whitespace-pre-wrap break-words text-fg-muted">{ticket.severity_reason}</p>
        </details>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {ticket.pull ? (
          <>
            <a className="text-accent hover:underline" href={ticket.pull.url} target="_blank" rel="noreferrer">
              {t('PR #{{number}}', { number: ticket.pull.number })}
            </a>
            <span className="text-fg-dim">{t(PR_STATE_LABEL[ticket.pull.state])}</span>
            {ticket.pull.state === 'open' && (
              <span className={CI_CLASS[ticket.pull.ci_state]}>
                {t(CI_LABEL[ticket.pull.ci_state])}
                {ticket.pull.ci_summary.total > 0 && ` (${ticket.pull.ci_summary.passed}/${ticket.pull.ci_summary.total})`}
              </span>
            )}
          </>
        ) : (
          <span className="text-fg-dim">{t('Sem PR ainda')}</span>
        )}
        {ticket.attachments.map((a) => (
          <a key={a.id} className="text-accent hover:underline" href={api.support.attachmentUrl(a.id)} target="_blank" rel="noreferrer">
            {a.name} ({size(a.bytes)})
          </a>
        ))}
      </div>
      {ticket.decision === 'approved' && (
        <p className="text-xs text-ok">
          {t('Aprovado por {{name}} em {{date}}. O merge segue o nível de autonomia do projeto.', { name: ticket.decided_by?.name ?? t('uma conta excluída'), date: ticket.decided_at ? formatDateTime(ticket.decided_at) : '' })}
        </p>
      )}
      {ticket.decision === 'refused' && (
        <p className="whitespace-pre-wrap break-words text-xs text-danger">
          {t('Recusado por {{name}}: {{reason}}', { name: ticket.decided_by?.name ?? t('uma conta excluída'), reason: ticket.refusal_reason ?? '' })}
        </p>
      )}
      {notClosed.map((p) => (
        <p key={p.url} className="text-xs text-warn">
          {t('Não consegui fechar o PR #{{number}} no GitHub; feche por lá.', { number: p.number })}{' '}
          <a className="text-accent hover:underline" href={p.url} target="_blank" rel="noreferrer">
            {t('Abrir PR')}
          </a>
        </p>
      ))}
      {error && <p className="text-xs text-danger">{error}</p>}

      {mode === 'idle' && (canApprove(ticket) || canRefuse(ticket)) && (
        <div className="flex flex-wrap gap-2">
          {canApprove(ticket) && (
            <button type="button" className="btn-primary text-xs" onClick={() => setMode('approve')}>
              {t('Aprovar')}
            </button>
          )}
          {canRefuse(ticket) && (
            <button type="button" className="btn-ghost text-xs" onClick={() => setMode('refuse')}>
              {t('Recusar')}
            </button>
          )}
        </div>
      )}
      {mode === 'approve' && (
        <div className="space-y-2 rounded border border-line p-2">
          <p className="text-xs text-fg-muted">
            {ticket.pull?.state === 'open'
              ? t('Aprovar libera o merge do PR. Depois ele segue o nível de autonomia do projeto: mescla e faz deploy só se o projeto permitir; senão, o dono do projeto confirma.')
              : t('O PR ainda não foi aberto. Aprovar agora libera o merge assim que ele estiver pronto, dentro do nível de autonomia do projeto.')}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary text-xs" disabled={busy} onClick={() => void approve()}>
              {t('Confirmar aprovação')}
            </button>
            <button type="button" className="btn-ghost text-xs" disabled={busy} onClick={() => setMode('idle')}>
              {t('Cancelar')}
            </button>
          </div>
        </div>
      )}
      {mode === 'refuse' && (
        <form className="space-y-2 rounded border border-line p-2" onSubmit={(e) => void refuse(e)}>
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Motivo da recusa (quem abriu o chamado vê este texto no portal)')}
            <textarea className="input min-h-[4rem]" value={reason} maxLength={2000} required onChange={(e) => setReason(e.target.value)} />
          </label>
          <p className="text-xs text-fg-muted">{t('Recusar fecha o PR no GitHub, tira o card do trabalho automático e o move para concluído.')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="btn-danger text-xs" disabled={busy || reason.trim().length < 3}>
              {t('Recusar chamado')}
            </button>
            <button type="button" className="btn-ghost text-xs" disabled={busy} onClick={() => setMode('idle')}>
              {t('Cancelar')}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}
