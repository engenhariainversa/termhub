import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { ContactRequest } from '../lib/types';
import { ConfirmDialog } from './Modal';
import { formatDateTime } from '../lib/format';
import { Trans, useTranslation } from '../i18n';

/**
 * Configurações → Contatos de empresas: the messages sent through the contact form of the landing's
 * /enterprise page (TER-1268), most recent first. Instance admins only — the section is admin-only in
 * settings-sections.ts and the server answers 403 to anyone else, even a role granted waitlist.
 */
export function ContactRequestsView() {
  const { t } = useTranslation();
  const [requests, setRequests] = useState<ContactRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ContactRequest | null>(null);
  const [filter, setFilter] = useState('');

  const load = () =>
    api.contactRequests
      .list()
      .then((r) => {
        setRequests(r.requests);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : t('Erro ao carregar os contatos')));

  useEffect(() => {
    void load();
  }, []);

  const visible = (requests ?? []).filter((r) => {
    const q = filter.trim().toLowerCase();
    return !q || `${r.name} ${r.email} ${r.company} ${r.message}`.toLowerCase().includes(q);
  });

  return (
    <div>
      <div className="mb-5 flex items-end gap-4">
        <div>
          <h2 className="text-lg font-semibold">{t('Contatos de empresas')}</h2>
          <p className="text-sm text-fg-muted">{requests ? t('{{n}} mensagem(ns) pelo formulário de termhub.dev/enterprise', { n: requests.length }) : t('Carregando…')}</p>
        </div>
        <span className="ml-auto flex items-center gap-2">
          <input className="input w-48 py-1 text-xs" placeholder={t('filtrar…')} value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className="btn-ghost text-xs" onClick={() => void load()} title={t('Recarregar')}>
            ↻
          </button>
        </span>
      </div>
      {error && <p className="mb-3 text-sm text-danger">{error}</p>}
      {requests && requests.length === 0 && <p className="text-sm text-fg-dim">{t('Nenhuma mensagem ainda. O formulário fica em termhub.dev/enterprise.')}</p>}
      {visible.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-line bg-bg-2">
          <table className="w-full text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wide text-fg-dim">
              <tr className="border-b border-line">
                <th className="px-3 py-2">{t('Quando')}</th>
                <th className="px-3 py-2">{t('Nome')}</th>
                <th className="px-3 py-2">{t('E-mail')}</th>
                <th className="px-3 py-2">{t('Empresa')}</th>
                <th className="px-3 py-2">{t('Tamanho do time')}</th>
                <th className="px-3 py-2">{t('Mensagem')}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.id} className="border-b border-line align-top last:border-0 hover:bg-bg-3">
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-fg-dim">
                    {formatDateTime(r.created_at)}
                    <div className="uppercase">{r.locale}</div>
                    {!r.notified_at && <div className="text-warn">{t('e-mail não enviado')}</div>}
                  </td>
                  <td className="px-3 py-2">{r.name}</td>
                  <td className="px-3 py-2">
                    <a href={`mailto:${r.email}`} className="hover:underline">
                      {r.email}
                    </a>
                  </td>
                  <td className="px-3 py-2">{r.company}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs">{r.team_size}</td>
                  <td className="min-w-[16rem] whitespace-pre-line break-words px-3 py-2 text-xs">{r.message}</td>
                  <td className="px-3 py-2 text-right">
                    <button className="rounded px-1 text-xs text-fg-dim hover:bg-bg-4 hover:text-danger" title={t('Apagar')} aria-label={t('Apagar mensagem de {{email}}', { email: r.email })} onClick={() => setDeleting(r)}>
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={!!deleting}
        title={t('Apagar contato')}
        message={<Trans i18nKey="Apagar a mensagem de <0>{{email}}</0>? Não dá para desfazer." values={{ email: deleting?.email ?? '' }} components={[<strong key="e" />]} />}
        confirmLabel={t('Apagar')}
        danger
        onCancel={() => setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.contactRequests.remove(deleting.id);
            setRequests((l) => (l ?? []).filter((x) => x.id !== deleting.id));
          } catch (err) {
            setError(err instanceof ApiError ? err.message : t('Erro ao apagar'));
          }
          setDeleting(null);
        }}
      />
    </div>
  );
}
