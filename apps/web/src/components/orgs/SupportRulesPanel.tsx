import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import type { SupportRules, TicketSeverity, TicketTriageAction } from '../../lib/types';
import { tk, useTranslation } from '../../i18n';

const SEVERITIES: { key: TicketSeverity; label: string; hint: string }[] = [
  { key: 'low', label: tk('Baixa'), hint: tk('Cosmético ou pequeno: texto, cor, alinhamento, um incômodo.') },
  { key: 'medium', label: tk('Média'), hint: tk('Algo quebrado para parte dos usuários, com contorno.') },
  { key: 'critical', label: tk('Crítica'), hint: tk('Produção parada, dados perdidos ou expostos, segurança, pagamentos.') },
];

const ACTIONS: { key: TicketTriageAction; label: string }[] = [
  { key: 'auto', label: tk('Corrigir sozinho, até onde a autonomia do projeto permite') },
  { key: 'pr', label: tk('Corrigir até o PR e esperar a aprovação do chamado') },
  { key: 'manual', label: tk('Não corrigir sozinho: uma pessoa assume o card') },
];

const GUIDANCE_MAX = 2000;

/**
 * TER-1249: how the organization's tickets are triaged (spec 2026-12-09-support-ticket-pipeline-design.md). An AI
 * on the project's accounts classifies each ticket as low, medium or critical, with a justification; these rules
 * say what each severity does. Admins change them (`canEdit`); every other member reads them. Defaults of
 * note:1lbz8gkb6fie: low is fixed on its own, medium and critical stop at the PR.
 */
export function SupportRulesPanel({ orgId, canEdit }: { orgId: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<SupportRules | null>(null);
  const [draft, setDraft] = useState<SupportRules | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const { rules } = await api.orgs.supportRules(orgId);
      setSaved(rules);
      setDraft(rules);
    } catch {
      setError(t('Não foi possível carregar as regras de triagem.'));
    }
  }, [orgId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!draft || !saved) return error ? <p className="text-sm text-danger">{error}</p> : <p className="text-sm text-fg-dim">{t('Carregando…')}</p>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const setAction = (s: TicketSeverity, a: TicketTriageAction) => {
    setDone(false);
    setDraft({ ...draft, actions: { ...draft.actions, [s]: a } });
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { rules } = await api.orgs.saveSupportRules(orgId, draft);
      setSaved(rules);
      setDraft(rules);
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Não foi possível salvar.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-fg-muted">
        {t('Cada chamado aberto no portal é classificado pela IA, com as contas de IA do projeto, como baixa, média ou crítica, com uma justificativa. Sem IA disponível, regras fixas decidem. A gravidade nunca fica abaixo de crítica quando o texto fala de produção parada, dados, segurança ou pagamentos.')}
      </p>
      <ul className="space-y-2">
        {SEVERITIES.map((s) => (
          <li key={s.key} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-fg">{t(s.label)}</p>
              <p className="text-xs text-fg-dim">{t(s.hint)}</p>
            </div>
            {canEdit ? (
              <select className="input max-w-full" aria-label={t('O que fazer com um chamado de gravidade {{severity}}', { severity: t(s.label) })} value={draft.actions[s.key]} onChange={(e) => setAction(s.key, e.target.value as TicketTriageAction)}>
                {ACTIONS.map((a) => (
                  <option key={a.key} value={a.key}>
                    {t(a.label)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-fg-muted">{t(ACTIONS.find((a) => a.key === draft.actions[s.key])!.label)}</span>
            )}
          </li>
        ))}
      </ul>
      <label className="flex flex-col gap-1 text-xs text-fg-dim">
        {t('Critérios da organização para a IA (opcional)')}
        {canEdit ? (
          <textarea
            className="input min-h-[5rem]"
            maxLength={GUIDANCE_MAX}
            value={draft.guidance}
            placeholder={t('Ex.: qualquer coisa no faturamento é crítica; o app interno de RH nunca passa de média.')}
            onChange={(e) => {
              setDone(false);
              setDraft({ ...draft, guidance: e.target.value });
            }}
          />
        ) : (
          <span className="whitespace-pre-wrap text-sm text-fg-muted">{draft.guidance || t('Nenhum critério próprio.')}</span>
        )}
      </label>
      <p className="text-xs text-fg-dim">{t('Corrigir sozinho segue o nível de autonomia de cada projeto (só PR, merge, deploy ou publicação) e só acontece com o trabalho automático ligado no projeto. As mudanças valem para os próximos chamados.')}</p>
      {error && <p className="text-sm text-danger">{error}</p>}
      {canEdit && (
        <div className="flex items-center gap-3">
          <button type="button" className="btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
            {t('Salvar regras')}
          </button>
          {done && !dirty && <span className="text-xs text-ok">{t('Regras salvas.')}</span>}
        </div>
      )}
    </div>
  );
}
