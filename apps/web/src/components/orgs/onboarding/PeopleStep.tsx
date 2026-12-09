import { useState } from 'react';
import { api, ApiError } from '../../../lib/api';
import type { OrgOnboarding, OrgRole } from '../../../lib/types';
import { useTranslation } from '../../../i18n';
import { OrgMembers } from '../OrgMembers';
import { ORG_ROLE_LABEL } from '../OrganizationsView';
import { StepIntro } from './parts';

const ROLES: OrgRole[] = ['collaborator', 'approver', 'admin'];

interface Row {
  email: string;
  role: OrgRole;
  /** after sending: ok, or the server's message */
  result?: { ok: boolean; text: string };
}

/** "a@x.com, b@x.com" or one per line → unique lowercase addresses, in the order given. */
export function parseEmails(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const e = raw.trim().replace(/^<|>$/g, '').toLowerCase();
    if (e && !out.includes(e)) out.push(e);
  }
  return out;
}

/**
 * Step 4 (TER-1269): invite several people at once, a role per person, then manage the members (change a role,
 * remove, send a pending invite again).
 */
export function PeopleStep({ view, reload }: { view: OrgOnboarding; reload: () => Promise<void> }) {
  const { t } = useTranslation();
  const orgId = view.organization.id;
  const [text, setText] = useState('');
  const [role, setRole] = useState<OrgRole>('collaborator');
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [membersVersion, setMembersVersion] = useState(0);

  const addRows = () => {
    const known = new Set(rows.map((r) => r.email));
    setRows([...rows, ...parseEmails(text).filter((e) => !known.has(e)).map((email) => ({ email, role }))]);
    setText('');
  };

  const send = async () => {
    setBusy(true);
    const next: Row[] = [];
    for (const row of rows) {
      if (row.result?.ok) continue;
      try {
        const r = await api.orgs.addMember(orgId, { email: row.email, role: row.role });
        const text = r.new_account
          ? r.mail.sent
            ? t('Convite enviado.')
            : t('Entrou na organização, mas o e-mail de convite não saiu: avise a pessoa.')
          : t('Já tinha conta e entrou na organização.');
        next.push({ ...row, result: { ok: true, text } });
      } catch (err) {
        next.push({ ...row, result: { ok: false, text: err instanceof ApiError ? err.message : t('Não foi possível adicionar.') } });
      }
    }
    setRows(next);
    setBusy(false);
    setMembersVersion((v) => v + 1);
    await reload();
  };

  const pending = rows.filter((r) => !r.result?.ok).length;

  return (
    <div className="space-y-6">
      <StepIntro
        title={t('Convide as pessoas')}
        text={t('Cole os e-mails de uma vez e escolha o papel de cada pessoa. Quem ainda não tem conta recebe um convite por e-mail; colaboradores precisam ter um e-mail dos domínios da organização.')}
      />
      <section aria-labelledby="onb-invite" className="space-y-3">
        <h3 id="onb-invite" className="text-sm font-semibold text-fg">
          {t('Convidar várias pessoas')}
        </h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-fg-dim">
            {t('E-mails (separados por vírgula ou um por linha)')}
            <textarea className="input min-h-[4.5rem]" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-xs text-fg-dim">
            {t('Papel')}
            <select className="input" value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(ORG_ROLE_LABEL[r])}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn-ghost" disabled={!text.trim()} onClick={addRows}>
            {t('Adicionar à lista')}
          </button>
        </div>
        {rows.length > 0 && (
          <ul className="space-y-2">
            {rows.map((r, i) => (
              <li key={r.email} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-fg">{r.email}</p>
                  {r.result && <p className={`text-xs ${r.result.ok ? 'text-ok' : 'text-danger'}`}>{r.result.text}</p>}
                </div>
                {!r.result?.ok && (
                  <>
                    <select
                      className="input w-auto"
                      aria-label={t('Papel de {{name}}', { name: r.email })}
                      value={r.role}
                      onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, role: e.target.value as OrgRole, result: undefined } : x)))}
                    >
                      {ROLES.map((o) => (
                        <option key={o} value={o}>
                          {t(ORG_ROLE_LABEL[o])}
                        </option>
                      ))}
                    </select>
                    <button type="button" className="btn-ghost shrink-0" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                      {t('Tirar')}
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {rows.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={busy || pending === 0} onClick={() => void send()}>
              {busy ? t('Enviando…') : t('Enviar convites')}
            </button>
            {pending === 0 && (
              <button type="button" className="btn-ghost" onClick={() => setRows([])}>
                {t('Limpar a lista')}
              </button>
            )}
          </div>
        )}
      </section>
      <section aria-labelledby="onb-members" className="space-y-3">
        <h3 id="onb-members" className="text-sm font-semibold text-fg">
          {t('Membros')}
        </h3>
        <OrgMembers key={membersVersion} org={{ ...view.organization, role: 'admin' }} hideAdd onChanged={reload} />
      </section>
    </div>
  );
}
