import { useEffect, useState, type ReactNode } from 'react';
// The model list, the model rule and the alias check are the shared ones (TER-1097): the server, the
// app and this card read them from the same module, so a new model enters everywhere at once.
import { CLAUDE_MODEL_ALIASES, CLAUDE_MODEL_ALIAS_LIST, isClaudeModelAlias, MODEL_ID_EXAMPLE, MODEL_RE } from '@termhub/mobile-api/models';
import { api, ApiError } from '../lib/api';
import type { Project, ProjectAi, ProjectAiOption } from '../lib/types';
import { useTranslation } from '../i18n';
import { ExclusiveBadge } from './AiAccountsView';
import { ConfirmDialog } from './Modal';
import { Combobox } from './Combobox';

const PROVIDERS = [
  { key: 'claude', label: 'Claude Code', aliases: CLAUDE_MODEL_ALIASES },
  { key: 'chatgpt', label: 'Codex', aliases: [] },
] as const;
type ProviderKey = (typeof PROVIDERS)[number]['key'];

const OTHER = '__other__';

function sameAi(a: ProjectAi, b: ProjectAi): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * "Contas de IA e modelo" in the project setup (TER-589): which accounts of the linked machines the
 * project's agents and chat use, in priority order, and the model conversations start with. Saved on
 * its own endpoint, apart from the rest of the setup.
 */
export function ProjectAiCard({ project }: { project: Project }) {
  const { t } = useTranslation();
  const [available, setAvailable] = useState<ProjectAiOption[] | null>(null);
  const [ai, setAi] = useState<ProjectAi | null>(null);
  const [saved, setSaved] = useState<ProjectAi | null>(null);
  const [other, setOther] = useState<Partial<Record<ProviderKey, boolean>>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // TER-990: the account whose exclusivity to this project is being set or cleared
  const [marking, setMarking] = useState<ProjectAiOption | null>(null);
  // TER-1231: turning on "Codex roda sem pedir permissão" waits on this dialog
  const [confirmCodex, setConfirmCodex] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.setup.ai.get(project.id).then(
      (r) => {
        if (cancelled) return;
        setAvailable(r.available);
        setAi(r.ai);
        setSaved(r.ai);
      },
      (e) => !cancelled && setLoadError(e instanceof ApiError ? e.message : t('Erro ao carregar as contas')),
    );
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  if (loadError) return <Section><p className="text-xs text-danger">{loadError}</p></Section>;
  if (!ai || !available || !saved) return <Section><p className="text-xs text-fg-dim">{t('Carregando contas…')}</p></Section>;

  // TER-990: an account exclusive to another project is never this project's: shown disabled, dropped from the list
  const blocked = (a: ProjectAiOption) => !!a.exclusive_project && a.exclusive_project.id !== project.id;
  const byId = new Map(available.map((a) => [a.id, a]));
  const included = ai.accounts.filter((id) => byId.has(id) && !blocked(byId.get(id)!));
  const excluded = available.filter((a) => !included.includes(a.id));
  const setAccounts = (accounts: string[]) => setAi({ ...ai, accounts });
  const move = (i: number, by: -1 | 1) => {
    const next = [...included];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    setAccounts(next);
  };
  const setModel = (p: ProviderKey, value: string | null) => setAi({ ...ai, models: { ...ai.models, [p]: value } });
  const providersHere = PROVIDERS.filter((p) => available.some((a) => a.provider === p.key));
  const hasCodex = providersHere.some((p) => p.key === 'chatgpt') || !!ai.codex_auto_approve;
  const invalid = PROVIDERS.some((p) => ai.models[p.key] !== null && !MODEL_RE.test(ai.models[p.key] ?? ''));
  const dirty = !sameAi(ai, saved);
  // TER-1144: the machines with a Claude account of the project, where its chat may be pinned (the saved one stays listed)
  const chatMachines = [...new Map(available.filter((a) => a.provider === 'claude' && (included.includes(a.id) || a.machine_id === ai.chat_machine_id)).map((a) => [a.machine_id, { id: a.machine_id, name: a.machine_name }])).values()];

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.setup.ai.save(project.id, { ...ai, accounts: included });
      setAvailable(r.available);
      setAi(r.ai);
      setSaved(r.ai);
      setMsg({ ok: true, text: t('Contas e modelo salvos.') });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : t('Erro ao salvar') });
    } finally {
      setBusy(false);
    }
  };

  const toggleExclusive = async (a: ProjectAiOption) => {
    setMsg(null);
    try {
      const mine = a.exclusive_project?.id === project.id;
      const r = await api.aiAccounts.update(a.id, { exclusive_project_id: mine ? null : project.id });
      setAvailable((list) => (list ?? []).map((x) => (x.id === a.id ? { ...x, exclusive_project: r.account.exclusive_project ?? null } : x)));
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : t('Erro ao salvar') });
    }
  };
  const exclusiveButton = (a: ProjectAiOption) => (
    <button type="button" className="btn-ghost shrink-0 px-1 text-xs" onClick={() => setMarking(a)}>
      {a.exclusive_project?.id === project.id ? t('Liberar') : t('Tornar exclusiva')}
    </button>
  );

  const label = (a: ProjectAiOption) => `${a.label}${a.default ? t(' (login padrão)') : ''} · ${a.provider === 'claude' ? 'Claude' : 'Codex'} · ${a.machine_name}`;

  return (
    <Section>
      {available.length === 0 ? (
        <p className="text-xs text-fg-dim">{t('Nenhuma conta do Claude ou do Codex nas máquinas deste projeto. Cadastre em Configurações → Contas de IA.')}</p>
      ) : (
        <div className="space-y-2">
          <p className="label">{t('Contas do projeto, em ordem de prioridade')}</p>
          {included.length === 0 && (
            <p className="text-xs text-fg-dim">{t('Sem contas escolhidas, cada início de agente pede a conta, como hoje.')}</p>
          )}
          <ol className="space-y-1">
            {included.map((id, i) => (
              <li key={id} className="flex items-center gap-2 text-sm">
                <span className="w-5 text-right text-xs text-fg-dim">{i + 1}.</span>
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate">{label(byId.get(id)!)}</span>
                  {byId.get(id)!.exclusive_project && <ExclusiveBadge name={byId.get(id)!.exclusive_project!.name} />}
                </span>
                {exclusiveButton(byId.get(id)!)}
                <button type="button" className="btn-ghost px-1 text-xs" aria-label={t('Subir')} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" className="btn-ghost px-1 text-xs" aria-label={t('Descer')} disabled={i === included.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button type="button" className="btn-ghost px-1 text-xs" onClick={() => setAccounts(included.filter((x) => x !== id))}>
                  {t('Remover')}
                </button>
              </li>
            ))}
          </ol>
          {excluded.length > 0 && (
            <div className="space-y-1 pt-1">
              {excluded.map((a) => (
                <div key={a.id} className="flex items-center gap-2 text-sm text-fg-muted">
                  <label className={`flex min-w-0 flex-1 items-center gap-2 ${blocked(a) ? 'opacity-60' : ''}`}>
                    <input type="checkbox" checked={false} disabled={blocked(a)} onChange={() => setAccounts([...included, a.id])} className="accent-accent" />
                    <span className="truncate">{label(a)}</span>
                    {a.exclusive_project && <ExclusiveBadge name={a.exclusive_project.name} />}
                  </label>
                  {!blocked(a) && exclusiveButton(a)}
                </div>
              ))}
            </div>
          )}
          <p className="text-xs text-fg-dim">
            {t('A primeira conta com limite livre inicia os agentes e o chat do projeto; quando ela bate o limite, a troca vai para a próxima da lista.')}
          </p>
        </div>
      )}

      {chatMachines.length > 0 && (
        <div>
          <label className="label" htmlFor="chat-machine">
            {t('Máquina do concierge')}
          </label>
          <Combobox
            id="chat-machine"
            value={ai.chat_machine_id ?? ''}
            onChange={(v) => setAi({ ...ai, chat_machine_id: v === '' ? null : v })}
            options={[{ value: '', label: t('Automática (a primeira conta com limite livre, em qualquer máquina)') }, ...chatMachines.map((m) => ({ value: m.id, label: m.name }))]}
          />
          <p className="mt-1 text-xs text-fg-dim">
            {t('O chat do projeto roda nessa máquina, com as contas dela na ordem acima. Offline ou sem conta com limite livre, ele volta para a automática.')}
          </p>
        </div>
      )}

      {providersHere.map((p) => {
        const value = ai.models[p.key];
        const custom = other[p.key] || (value !== null && !(p.aliases as readonly string[]).includes(value));
        return (
          <div key={p.key}>
            <label className="label" htmlFor={`model-${p.key}`}>
              {t('Modelo padrão — {{provider}}', { provider: p.label })}
            </label>
            <div className="flex gap-2">
              <select
                id={`model-${p.key}`}
                className="input"
                value={custom ? OTHER : value ?? ''}
                onChange={(e) => {
                  const v = e.target.value;
                  setOther((o) => ({ ...o, [p.key]: v === OTHER }));
                  if (v !== OTHER) setModel(p.key, v === '' ? null : v);
                }}
              >
                <option value="">{t('Padrão do CLI')}</option>
                {p.aliases.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
                <option value={OTHER}>{t('Outro id…')}</option>
              </select>
              {custom && (
                <input
                  className="input font-mono"
                  aria-label={t('Id do modelo — {{provider}}', { provider: p.label })}
                  value={value ?? ''}
                  onChange={(e) => setModel(p.key, e.target.value.trim() || null)}
                  // i18n-ignore: model ids
                  placeholder={MODEL_ID_EXAMPLE[p.key]}
                />
              )}
            </div>
            {value !== null && !MODEL_RE.test(value) && <p className="mt-1 text-xs text-danger">{t('Use só letras, números, ponto, hífen, dois-pontos ou colchetes.')}</p>}
            {p.key === 'claude' && value !== null && MODEL_RE.test(value) && !isClaudeModelAlias(value) && (
              <p className="mt-1 text-xs text-warn">
                {t('Um CLI mais antigo numa máquina pode não reconhecer este id. Um apelido ({{aliases}}) o próprio CLI resolve para o modelo mais novo.', { aliases: CLAUDE_MODEL_ALIAS_LIST })}
              </p>
            )}
          </div>
        );
      })}

      {hasCodex && (
        <div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-accent"
              checked={!!ai.codex_auto_approve}
              onChange={(e) => (e.target.checked ? setConfirmCodex(true) : setAi({ ...ai, codex_auto_approve: false }))}
            />
            {t('Codex roda sem pedir permissão')}
          </label>
          <p className="mt-1 text-xs text-fg-dim">
            {t('As abas do Codex abertas pelo termhub neste projeto rodam comandos sem cards de permissão, com escrita só na pasta do projeto. Vale para as abas abertas depois de salvar.')}
          </p>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button type="button" className="btn-primary" disabled={!dirty || busy || invalid} onClick={() => void save()}>
          {t('Salvar contas e modelo')}
        </button>
        {msg && <span className={`text-sm ${msg.ok ? 'text-ok' : 'text-danger'}`}>{msg.text}</span>}
      </div>
      <ConfirmDialog
        open={!!marking}
        title={marking?.exclusive_project?.id === project.id ? t('Liberar a conta') : t('Tornar a conta exclusiva')}
        message={
          marking?.exclusive_project?.id === project.id
            ? t('A conta "{{account}}" volta a poder rodar em qualquer projeto.', { account: marking?.label ?? '' })
            : t('A conta "{{account}}" passa a rodar só no projeto {{project}}: nenhum outro projeto, troca automática ou chat poderá usá-la.', { account: marking?.label ?? '', project: project.name })
        }
        confirmLabel={marking?.exclusive_project?.id === project.id ? t('Liberar') : t('Tornar exclusiva')}
        onCancel={() => setMarking(null)}
        onConfirm={async () => {
          const a = marking;
          setMarking(null);
          if (a) await toggleExclusive(a);
        }}
      />
      <ConfirmDialog
        open={confirmCodex}
        title={t('Codex sem pedir permissão')}
        message={t(
          'O Codex deste projeto passa a rodar comandos sem pedir permissão: sem cards de aprovação, com escrita só na pasta do projeto. Um comando errado roda sem ninguém conferir. Ligar?',
        )}
        confirmLabel={t('Ligar a opção')}
        danger
        onCancel={() => setConfirmCodex(false)}
        onConfirm={() => {
          setConfirmCodex(false);
          setAi({ ...ai, codex_auto_approve: true });
        }}
      />
    </Section>
  );
}

function Section({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <section className="rounded-lg border border-line bg-bg-2 p-4">
      <h3 className="text-sm font-semibold">{t('Contas de IA e modelo')}</h3>
      <p className="mb-3 text-xs text-fg-dim">{t('Quais contas os agentes e o chat deste projeto usam, em que ordem, e o modelo com que as conversas começam.')}</p>
      <div className="space-y-3">{children}</div>
    </section>
  );
}
