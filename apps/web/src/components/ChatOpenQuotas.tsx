import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { ChatBlockKind, ChatOpenQuota } from '../lib/types';
import { formatNumber } from '../lib/format';
import { BLOCK_KIND_LABEL } from './ChatBlocksView';
import { useTranslation } from '../i18n';

/** What a field holds as a whole number, or NaN. */
const parseField = (raw: string): number => (/^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN);

/**
 * "Cotas por hora" in "Permissões do chat" (TER-1215, flag chat_open_permissions): how many calls of each kind
 * the chat makes per hour without asking, summed over every chat of the person. Each row shows the quota in
 * force, the default and the server's ceiling; "Salvar" sets it, "Padrão" goes back to the default. The person
 * changes their own quotas here with no card, up or down. A failed save goes to `onError`.
 */
export function ChatOpenQuotas({ onError }: { onError: (message: string | null) => void }) {
  const { t } = useTranslation();
  const [quotas, setQuotas] = useState<ChatOpenQuota[] | null>(null);
  const [fields, setFields] = useState<Partial<Record<ChatBlockKind, string>>>({});
  const [busy, setBusy] = useState<ChatBlockKind | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const apply = (qs: ChatOpenQuota[]) => {
    setQuotas(qs);
    setFields(Object.fromEntries(qs.map((q) => [q.kind, String(q.per_hour)])));
  };

  useEffect(() => {
    let alive = true;
    api.listChatOpenQuotas().then(
      (r) => alive && apply(r.quotas),
      () => alive && setLoadFailed(true),
    );
    return () => {
      alive = false;
    };
  }, []);

  const save = async (kind: ChatBlockKind, perHour: number | null) => {
    setBusy(kind);
    onError(null);
    try {
      apply((await api.setChatOpenQuota(kind, perHour)).quotas);
    } catch (e) {
      onError(e instanceof ApiError ? e.message : t('Não foi possível salvar a alteração.'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="chat-open-quotas" className="space-y-2">
      <h2 id="chat-open-quotas" className="text-sm font-semibold text-fg">
        {t('Cotas por hora')}
      </h2>
      <p className="text-xs text-fg-dim">{t('Quantas ações de cada tipo o chat faz por hora sem pedir, somando todos os seus chats. Passou da cota, cada ação a mais pede confirmação até a hora virar. O termhub tem um teto para cada cota; 0 faz o chat pedir sempre. Você também pode pedir ao chat (“aumenta o limite de agentes pra 80”).')}</p>
      {loadFailed && <p className="text-sm text-danger">{t('Não foi possível carregar as cotas.')}</p>}
      {quotas === null && !loadFailed && <p className="text-sm text-fg-dim">{t('Carregando…')}</p>}
      {quotas && (
        <ul className="space-y-2">
          {quotas.map((q) => {
            const raw = fields[q.kind] ?? '';
            const value = parseField(raw);
            const invalid = !Number.isFinite(value) || value > q.max_per_hour;
            const changed = !invalid && value !== q.per_hour;
            // A kind a newer server adds shows the server's own label.
            const label = q.kind in BLOCK_KIND_LABEL ? t(BLOCK_KIND_LABEL[q.kind]) : q.label;
            return (
              <li key={q.kind} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-bg-2 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm text-fg">{label}</p>
                  <p className="text-xs text-fg-dim">
                    {t('Padrão {{default}} · máximo {{max}}', { default: formatNumber(q.default_per_hour), max: formatNumber(q.max_per_hour) })}
                    {q.custom && q.per_hour !== q.default_per_hour ? ` · ${t('alterada por você')}` : ''}
                  </p>
                </div>
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (changed && busy === null) void save(q.kind, value);
                  }}
                >
                  <label className="flex items-center gap-1 text-xs text-fg-dim">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={q.max_per_hour}
                      step={1}
                      className="input w-24"
                      aria-label={t('Cota por hora de {{label}}', { label })}
                      aria-invalid={invalid}
                      disabled={busy !== null}
                      value={raw}
                      onChange={(e) => setFields((f) => ({ ...f, [q.kind]: e.target.value }))}
                    />
                    {t('por hora')}
                  </label>
                  <button type="submit" className="btn-primary" disabled={!changed || busy !== null}>
                    {t('Salvar')}
                  </button>
                  {q.custom && (
                    <button type="button" className="btn-ghost" disabled={busy !== null} onClick={() => void save(q.kind, null)}>
                      {t('Padrão')}
                    </button>
                  )}
                </form>
                {invalid && <p className="w-full text-xs text-danger">{t('Use um número inteiro de 0 a {{max}}.', { max: formatNumber(q.max_per_hour) })}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
