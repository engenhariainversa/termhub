import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { tk, useTranslation } from '../i18n';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useFeatureFlag } from '../lib/feature-flags';
import { formatDateTime, formatNumber } from '../lib/format';
import { portalOnly } from '../lib/portal';
import type { OrgMembership, SupportAttachment, SupportTicket, SupportTicketStatus } from '../lib/types';
import { LegalAcceptancePage } from '../components/LegalAcceptancePage';
import { PendingDeletionPage } from '../components/PendingDeletionPage';
import { DeviceRequestBanner } from '../components/DeviceRequestBanner';

/** Attachments one ticket may carry (the server's MAX_TICKET_ATTACHMENTS). */
export const MAX_ATTACHMENTS = 10;

export const STATUS_LABEL: Record<SupportTicketStatus, string> = {
  open: tk('Aberto'),
  in_progress: tk('Em andamento'),
  awaiting_approval: tk('Aguardando aprovação'),
  refused: tk('Recusado'),
  resolved: tk('Resolvido'),
  closed: tk('Encerrado'),
};
export const STATUS_CLASS: Record<SupportTicketStatus, string> = {
  open: 'border-line text-fg-muted',
  in_progress: 'border-accent/40 text-accent',
  awaiting_approval: 'border-warn/40 text-warn',
  refused: 'border-danger/40 text-danger',
  resolved: 'border-ok/40 text-ok',
  closed: 'border-line text-fg-dim',
};

/** TER-1250: who may open an organization's ticket dashboard (the server's `approve_tickets`). */
export const mayApprove = (org: Pick<OrgMembership, 'role'>) => org.role === 'admin' || org.role === 'approver';

/** The organization last opened in the portal, on this browser. */
const LAST_ORG_KEY = 'termhub.portal.org';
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

export const size = (bytes: number): string => (bytes < 1024 * 1024 ? `${formatNumber(Math.max(1, Math.round(bytes / 1024)))} KB` : `${formatNumber(bytes / (1024 * 1024), { maximumFractionDigits: 1 })} MB`);

/**
 * TER-1248: an organization's support portal, at `/portal/:orgId` (behind `organizations`). A member opens tickets
 * for the organization's projects that take them, with any files, and follows only their own. Outside the app's
 * shell on purpose: a collaborator has no grant in the main app, so nothing here may load its data. The same
 * gates as the shell (signed in, account not being deleted, Terms accepted) apply.
 */
export function PortalPage() {
  const { t } = useTranslation();
  const { user, loading, legal } = useAuth();
  const enabled = useFeatureFlag('organizations');
  const { orgId } = useParams();

  if (loading) return <div className="flex h-full items-center justify-center text-sm text-fg-dim">{t('Carregando…')}</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (user.deletion_scheduled_at) return <PendingDeletionPage scheduledAt={user.deletion_scheduled_at} />;
  if (legal.pending.length > 0) return <LegalAcceptancePage pending={legal.pending} />;
  if (!enabled) return <Navigate to="/" replace />;

  const orgs = [...(user.organizations ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  if (orgs.length === 0) return <PortalFrame orgs={[]} current={null}><p className="text-sm text-fg-muted">{t('Você não faz parte de nenhuma organização.')}</p></PortalFrame>;
  const current = orgs.find((o) => o.id === orgId);
  if (!current) {
    // No organization in the address, or one the person is not a member of: their last one, else the first.
    const fallback = orgs.find((o) => o.id === readLastOrg()) ?? orgs[0]!;
    return <Navigate to={`/portal/${fallback.id}`} replace />;
  }
  return (
    <PortalFrame orgs={orgs} current={current}>
      <OrgPortal key={current.id} org={current} />
    </PortalFrame>
  );
}

/**
 * The page frame of the portal and of the ticket dashboard (TER-1250): title, organization selector and the links
 * out. Each links to the other when the person may open it.
 */
export function PortalFrame({ orgs, current, children, area = 'portal' }: { orgs: OrgMembership[]; current: OrgMembership | null; children: ReactNode; area?: 'portal' | 'dashboard' }) {
  const { t } = useTranslation();
  const { logout, can, user } = useAuth();
  const navigate = useNavigate();
  const onlyPortal = portalOnly(user, can);
  const base = area === 'portal' ? '/portal' : '/support';

  useEffect(() => {
    if (current && area === 'portal') writeLastOrg(current.id);
  }, [current, area]);

  return (
    <div className="flex h-full flex-col overflow-auto bg-bg">
      <header className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <h1 className="text-base font-semibold text-fg">{area === 'portal' ? t('Portal de suporte') : t('Painel de chamados')}</h1>
        {orgs.length > 1 && current ? (
          <label className="flex items-center gap-2 text-xs text-fg-dim">
            {t('Organização')}
            <select className="input max-w-xs" value={current.id} onChange={(e) => navigate(`${base}/${e.target.value}`)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          current && <span className="text-sm text-fg-muted">{current.name}</span>
        )}
        <nav className="ml-auto flex flex-wrap items-center gap-2 text-sm">
          {area === 'portal' && current && mayApprove(current) && (
            <Link className="btn-ghost" to={`/support/${current.id}`}>
              {t('Painel de chamados')}
            </Link>
          )}
          {area === 'dashboard' && current && (
            <Link className="btn-ghost" to={`/portal/${current.id}`}>
              {t('Portal de suporte')}
            </Link>
          )}
          {!onlyPortal && (
            <Link className="btn-ghost" to="/">
              {t('Voltar ao termhub')}
            </Link>
          )}
          <Link className="btn-ghost" to="/settings/profile">
            {t('Minha conta')}
          </Link>
          <button type="button" className="btn-ghost" onClick={() => void logout()}>
            {t('Sair')}
          </button>
        </nav>
      </header>
      {/* TER-1281: a collaborator enrolling the phone approves it here too (the portal sits outside the app shell). */}
      <DeviceRequestBanner />
      <main className="flex-1 p-4">{children}</main>
    </div>
  );
}

function OrgPortal({ org }: { org: OrgMembership }) {
  const { t } = useTranslation();
  const [tickets, setTickets] = useState<SupportTicket[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      setTickets((await api.support.tickets(org.id)).tickets);
    } catch {
      setLoadFailed(true);
    }
  }, [org.id]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <NewTicket orgId={org.id} onCreated={(ticket) => setTickets((list) => [ticket, ...(list ?? []).filter((x) => x.id !== ticket.id)])} />
      <section aria-labelledby="portal-mine" className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 id="portal-mine" className="text-sm font-semibold text-fg">
            {t('Meus chamados')}
          </h2>
          <button type="button" className="btn-ghost text-xs" onClick={() => void load()}>
            {t('Atualizar')}
          </button>
        </div>
        {loadFailed && <p className="text-sm text-danger">{t('Não foi possível carregar seus chamados.')}</p>}
        {tickets === null && !loadFailed && <p className="text-sm text-fg-dim">{t('Carregando…')}</p>}
        {tickets?.length === 0 && <p className="text-sm text-fg-dim">{t('Você ainda não abriu nenhum chamado nesta organização.')}</p>}
        <ul className="space-y-2">
          {tickets?.map((ticket) => (
            <TicketItem key={ticket.id} ticket={ticket} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function TicketItem({ ticket }: { ticket: SupportTicket }) {
  const { t } = useTranslation();
  return (
    <li className="space-y-1 rounded-lg border border-line bg-bg-2 p-3">
      <div className="flex flex-wrap items-start gap-2">
        <span className="min-w-0 flex-1 break-words text-sm font-medium text-fg">{ticket.title}</span>
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-xs ${STATUS_CLASS[ticket.status]}`}>{t(STATUS_LABEL[ticket.status])}</span>
      </div>
      <p className="text-xs text-fg-dim">
        {[ticket.project?.name, ticket.card_ref, formatDateTime(ticket.created_at)].filter(Boolean).join(' · ')}
      </p>
      <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-fg-muted">{ticket.description}</p>
      {ticket.status === 'refused' && ticket.refusal_reason && (
        <p className="whitespace-pre-wrap break-words text-sm text-danger">{t('Motivo da recusa: {{reason}}', { reason: ticket.refusal_reason })}</p>
      )}
      {ticket.attachments.length > 0 && (
        <ul className="flex flex-wrap gap-2 pt-1">
          {ticket.attachments.map((a) => (
            <li key={a.id}>
              <a className="text-xs text-accent hover:underline" href={api.support.attachmentUrl(a.id)} target="_blank" rel="noreferrer">
                {a.name} ({size(a.bytes)})
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

interface PendingFile {
  key: string;
  name: string;
  bytes: number;
  progress: number;
  attachment: SupportAttachment | null;
  error: string | null;
  abort: AbortController;
}

function NewTicket({ orgId, onCreated }: { orgId: string; onCreated: (ticket: SupportTicket) => void }) {
  const { t } = useTranslation();
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    let live = true;
    api.support
      .projects(orgId)
      .then((r) => {
        if (!live) return;
        setProjects(r.projects);
        if (r.projects.length === 1) setProjectId(r.projects[0]!.id);
      })
      .catch(() => live && setProjectsFailed(true));
    return () => {
      live = false;
    };
  }, [orgId]);

  const patch = (key: string, change: Partial<PendingFile>) => setFiles((list) => list.map((f) => (f.key === key ? { ...f, ...change } : f)));

  const add = (picked: FileList | File[]) => {
    setError(null);
    const room = MAX_ATTACHMENTS - files.length;
    const list = Array.from(picked);
    if (list.length > room) setError(t('No máximo {{max}} anexos por chamado', { max: MAX_ATTACHMENTS }));
    for (const file of list.slice(0, Math.max(0, room))) {
      const key = `f${++seq.current}`;
      const abort = new AbortController();
      setFiles((cur) => [...cur, { key, name: file.name, bytes: file.size, progress: 0, attachment: null, error: null, abort }]);
      api.support
        .upload(orgId, file, (p) => patch(key, { progress: p }), abort.signal)
        .then((r) => patch(key, { attachment: r.attachment, progress: 1 }))
        .catch((err) => {
          if (err instanceof ApiError && err.code === 'ABORTED') return;
          patch(key, { error: err instanceof ApiError ? err.message : t('Não foi possível enviar o arquivo.') });
        });
    }
  };

  const remove = (f: PendingFile) => {
    setFiles((list) => list.filter((x) => x.key !== f.key));
    if (f.attachment) void api.support.removeUpload(orgId, f.attachment.id).catch(() => {});
    else f.abort.abort();
  };

  const onPick = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) add(e.target.files);
    e.target.value = '';
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length > 0) add(e.dataTransfer.files);
  };

  const uploading = files.some((f) => !f.attachment && !f.error);
  const failed = files.some((f) => f.error);
  const ready = !!projectId && title.trim().length > 0 && description.trim().length > 0 && !uploading && !failed && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    setSent(null);
    try {
      const { ticket } = await api.support.createTicket(orgId, { project_id: projectId, title: title.trim(), description: description.trim(), attachment_ids: files.map((f) => f.attachment!.id) });
      onCreated(ticket);
      setTitle('');
      setDescription('');
      setFiles([]);
      setSent(ticket.card_ref ? t('Chamado enviado ({{ref}}).', { ref: ticket.card_ref }) : t('Chamado enviado.'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível enviar o chamado.'));
    } finally {
      setBusy(false);
    }
  };

  if (projectsFailed) return <p className="text-sm text-danger">{t('Não foi possível carregar os projetos.')}</p>;
  if (projects === null) return <p className="text-sm text-fg-dim">{t('Carregando…')}</p>;

  return (
    <form onSubmit={(e) => void submit(e)} aria-labelledby="portal-new" className="space-y-3 rounded-lg border border-line bg-bg-2 p-4">
      <h2 id="portal-new" className="text-sm font-semibold text-fg">
        {t('Abrir chamado')}
      </h2>
      {projects.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('Nenhum projeto desta organização recebe chamados ainda. Fale com o admin da organização.')}</p>
      ) : (
        <>
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Projeto')}
            <select className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)} required>
              <option value="" disabled>
                {t('Escolha o projeto')}
              </option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Título')}
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t('Resumo do problema')} required />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Descrição')}
            <textarea
              className="input min-h-32"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={10000}
              placeholder={t('O que aconteceu, o que você esperava e como reproduzir')}
              required
            />
          </label>
          <div
            className={`space-y-2 rounded-md border border-dashed p-3 text-xs ${dragging ? 'border-accent bg-accent/5' : 'border-line'}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div className="flex flex-wrap items-center gap-2 text-fg-dim">
              <button type="button" className="btn-ghost" onClick={() => input.current?.click()} disabled={files.length >= MAX_ATTACHMENTS}>
                {t('Anexar arquivos')}
              </button>
              <span>{t('Imagens, vídeos, áudios ou qualquer arquivo; arraste para cá. Até {{max}} por chamado.', { max: MAX_ATTACHMENTS })}</span>
              <input ref={input} type="file" multiple className="hidden" onChange={onPick} aria-label={t('Anexar arquivos')} />
            </div>
            {files.length > 0 && (
              <ul className="space-y-1">
                {files.map((f) => (
                  <li key={f.key} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-fg-muted">
                      {f.name} ({size(f.bytes)})
                    </span>
                    {f.error ? (
                      <span className="text-danger">{f.error}</span>
                    ) : f.attachment ? (
                      <span className="text-ok">{t('Pronto')}</span>
                    ) : (
                      <span className="text-fg-dim">{formatNumber(f.progress, { style: 'percent' })}</span>
                    )}
                    <button type="button" className="btn-ghost px-1" onClick={() => remove(f)} aria-label={t('Remover {{name}}', { name: f.name })}>
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {error && <p className="text-sm text-danger">{error}</p>}
          {sent && <p className="text-sm text-ok">{sent}</p>}
          <button type="submit" className="btn-primary" disabled={!ready}>
            {busy ? t('Enviando…') : t('Enviar chamado')}
          </button>
        </>
      )}
    </form>
  );
}
