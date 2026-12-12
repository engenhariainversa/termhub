import { useEffect, useId, useState, type ReactNode } from 'react';
import { tk, useTranslation } from '../i18n';
import { api } from '../lib/api';
import { AUTONOMY_LABEL, autonomyConfirmText, needsAutonomyConfirm } from '../lib/automation';
import type { AutomationAutonomy, ProjectAutomation } from '../lib/types';
import { Combobox } from './Combobox';
import { ConfirmDialog } from './Modal';

const TYPE_OPTIONS: { type: ProjectAutomation['types'][number]; label: string }[] = [
  { type: 'story', label: tk('Story') },
  { type: 'task', label: tk('Tarefa') },
  { type: 'bug', label: tk('Bug') },
  { type: 'spike', label: tk('Spike') },
];

const LEVELS = Object.keys(AUTONOMY_LABEL) as AutomationAutonomy[];

const PROMPT_MAX = 1200; // server cap (setup schema)

const PROMPT_FIELDS: { role: keyof ProjectAutomation['prompts']; label: string }[] = [
  { role: 'implementer', label: tk('Prompt do implementador') },
  { role: 'integrator', label: tk('Prompt do integrador') },
  { role: 'fixer', label: tk('Prompt de correção') },
];

interface Props {
  /** The project, to warn when its repository runs no CI on pull requests (TER-1114). */
  projectId?: string;
  value: ProjectAutomation;
  onChange: (next: ProjectAutomation) => void;
}

/** The "Trabalho automático" block of the project Setup: a controlled part of `SetupForm`. */
export function AutomationSetup({ projectId, value, onChange }: Props) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<ProjectAutomation | null>(null);
  const autonomyId = useId();
  const [defaults, setDefaults] = useState<{ implementer: string; integrator: string; fixer: string } | null>(null);
  useEffect(() => {
    let live = true;
    api.automation.promptDefaults().then((d) => live && setDefaults(d)).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  // TER-1120: workflows a push to the base runs that nothing below names; their failure holds the merge queue
  const [unlisted, setUnlisted] = useState<Array<{ name: string; path: string }>>([]);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    api.automation.workflows(projectId).then((d) => live && setUnlisted(d.unlisted)).catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId]);
  const [prCi, setPrCi] = useState<'present' | 'absent' | 'unknown'>('unknown');
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    api.automation.prCi(projectId).then((r) => live && setPrCi(r.state)).catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId]);
  const setPrompt = (role: keyof ProjectAutomation['prompts'], text: string | null) => set('prompts', { ...value.prompts, [role]: text });

  /** Turning it on, or raising the level to Deploy or Publicação, waits for a confirmation. */
  const propose = (next: ProjectAutomation) => {
    if (needsAutonomyConfirm(value, next)) setPending(next);
    else onChange(next);
  };
  const set = <K extends keyof ProjectAutomation>(key: K, v: ProjectAutomation[K]) => onChange({ ...value, [key]: v });
  const toggleType = (type: ProjectAutomation['types'][number]) => {
    const has = value.types.includes(type);
    if (has && value.types.length === 1) return; // at least one type
    set('types', TYPE_OPTIONS.map((o) => o.type).filter((t) => (t === type ? !has : value.types.includes(t))));
  };

  return (
    <section className="rounded-lg border border-line bg-bg-2 p-4">
      <h3 className="text-sm font-semibold">{t('Trabalho automático')}</h3>
      <p className="mb-3 text-xs text-fg-dim">{t('Os agentes pegam sozinhos os cards marcados como automáticos. Desligado por padrão.')}</p>
      <div className="space-y-3">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-accent" checked={value.enabled} onChange={(e) => propose({ ...value, enabled: e.target.checked })} />
          {t('Ligar trabalho automático neste projeto')}
        </label>

        <Field label={t('Tipos de card')}>
          <div className="flex flex-wrap gap-4">
            {TYPE_OPTIONS.map((o) => (
              <label key={o.type} className="flex items-center gap-2 text-sm text-fg-muted">
                <input type="checkbox" className="accent-accent" checked={value.types.includes(o.type)} onChange={() => toggleType(o.type)} />
                {t(o.label)}
              </label>
            ))}
          </div>
        </Field>

        <Field label={t('Até onde os agentes vão sozinhos')} htmlFor={autonomyId}>
          {/* TER-1165: a native select's list can open on another monitor (macOS, several screens). */}
          <Combobox
            id={autonomyId}
            testId="automation-autonomy"
            searchable={false}
            value={value.autonomy}
            options={LEVELS.map((l) => ({ value: l, label: t(AUTONOMY_LABEL[l]) }))}
            onChange={(next) => propose({ ...value, autonomy: next as AutomationAutonomy })}
          />
          <p className="mt-1 text-xs text-fg-dim">{t('Envio às lojas nunca é automático.')}</p>
          {prCi === 'absent' && value.autonomy !== 'pr' && value.no_ci_merge !== 'merge' && (
            <p className="mt-1 text-xs text-warn">
              {t('Nenhum workflow do repositório rodou em pull_request: o termhub não mescla sem CI verde, então os PRs vão ficar esperando. Adicione um workflow em pull_request ou use o nível PR.')}
            </p>
          )}
        </Field>

        {value.autonomy !== 'pr' && (
          <Field label={t('PR sem CI')} hint={t('Quando o repositório não roda nenhum workflow em pull_request.')}>
            <select className="input" value={value.no_ci_merge ?? 'wait'} onChange={(e) => set('no_ci_merge', e.target.value as 'wait' | 'merge')}>
              <option value="wait">{t('Esperar a pessoa (um card no chat pede a confirmação)')}</option>
              <option value="merge">{t('Mesclar quando o repositório não tem CI nem regra de proteção')}</option>
            </select>
            {value.no_ci_merge === 'merge' && (
              <p className="mt-1 text-xs text-fg-dim">
                {t('O termhub mescla 2 minutos depois do último push, se o PR não tem nenhum check e a branch base não tem proteção nem ruleset exigindo checks ou revisão.')}
              </p>
            )}
          </Field>
        )}

        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="accent-accent mt-0.5" checked={value.stop_on_decisions ?? false} onChange={(e) => set('stop_on_decisions', e.target.checked)} />
          <span>
            {t('Parar em decisões de produto')}
            <span className="block text-xs text-fg-dim">
              {t('Desligado, o agente segue a própria recomendação (ou uma decisão sua anterior) e registra a escolha no PR; credenciais, deploy, lojas, dados de produção e mudança de escopo sempre param.')}
            </span>
          </span>
        </label>

        <Field label={t('Caminhos de release')} hint={t('globs, um por linha; mudanças neles exigem o nível Publicação')}>
          <ListInput value={value.release_paths} onChange={(v) => set('release_paths', v)} /* i18n-ignore */ placeholder="apps/mobile/app.json" />
        </Field>
        <Field label={t('Caminhos das lojas')} hint={t('globs, um por linha; sempre param para você')}>
          <ListInput value={value.store_paths} onChange={(v) => set('store_paths', v)} /* i18n-ignore */ placeholder="apps/mobile/ios/**" />
        </Field>
        <Field label={t('Workflows de release')} hint={t('um por linha')}>
          <ListInput value={value.release_workflows} onChange={(v) => set('release_workflows', v)} /* i18n-ignore */ placeholder="publish-agent.yml" />
          {unlisted.length > 0 && (
            <p className="mt-1 rounded border border-warn/40 bg-warn/10 px-2 py-1 text-xs text-fg-muted">
              {t('Rodam no push na branch base e não estão no deploy, nos workflows de release nem nos checks obrigatórios: {{list}}. Se algum publica algo, inclua-o aqui; uma falha dele na base segura a fila de merge.', {
                list: unlisted.map((w) => w.path.split('/').pop() ?? w.name).join(', '),
              })}
            </p>
          )}
        </Field>
        <Field label={t('Checks obrigatórios')} hint={t('workflows, um por linha; vazio = todas as execuções do PR passam')}>
          <ListInput value={value.required_checks ?? []} onChange={(v) => set('required_checks', v)} /* i18n-ignore */ placeholder="ci.yml" />
        </Field>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('Padrão da branch do épico')} hint={t('use {ref}')}>
            <input className="input font-mono" value={value.epic_branch_pattern} onChange={(e) => set('epic_branch_pattern', e.target.value)} />
          </Field>
          <Field label={t('Pasta dos worktrees')}>
            <input className="input font-mono" value={value.worktrees_dir} onChange={(e) => set('worktrees_dir', e.target.value)} />
          </Field>
          <Field label={t('Máximo em paralelo')}>
            <NumberInput value={value.max_parallel} min={1} max={100} placeholder={t('Sem limite')} onChange={(v) => set('max_parallel', v)} />
          </Field>
          <Field label={t('Orçamento diário (USD)')}>
            <NumberInput value={value.daily_budget_usd} min={0.01} max={100000} step="any" placeholder={t('Desligado')} onChange={(v) => set('daily_budget_usd', v)} />
          </Field>
          <Field label={t('Orçamento por card (USD)')}>
            <NumberInput value={value.card_budget_usd} min={0.01} max={100000} step="any" placeholder={t('Desligado')} onChange={(v) => set('card_budget_usd', v)} />
          </Field>
          <Field label={t('Retomadas por card')}>
            <NumberInput value={value.resume_max} min={0} max={10} onChange={(v) => set('resume_max', v ?? 0)} />
          </Field>
          <Field label={t('Tentativas de correção do CI')}>
            <NumberInput value={value.fix_attempts} min={0} max={10} onChange={(v) => set('fix_attempts', v ?? 0)} />
          </Field>
          <Field label={t('Novas tentativas do deploy')} hint={t('quando o deploy falha por problema do GitHub; 0 = pausa na hora')}>
            <NumberInput value={value.deploy_retries} min={0} max={10} onChange={(v) => set('deploy_retries', v ?? 0)} />
          </Field>
          <Field label={t('Retomadas após erro do GitHub')} hint={t('push ou PR com erro do GitHub; depois disso, chama você')}>
            <NumberInput value={value.github_retries} min={0} max={10} onChange={(v) => set('github_retries', v ?? 0)} />
          </Field>
          <Field label={t('Hora do resumo diário')} hint={t('0 a 23; vazio = sem resumo')}>
            <NumberInput value={value.summary_hour} min={0} max={23} placeholder={t('Sem resumo')} onChange={(v) => set('summary_hour', v)} />
          </Field>
        </div>

        {PROMPT_FIELDS.map((f) => {
          const text = value.prompts[f.role];
          return (
            <Field key={f.role} label={t(f.label)} hint={t('vazio = texto padrão; o contexto do card e as regras do termhub continuam sendo enviados')}>
              <textarea
                className="input min-h-[80px] text-xs"
                value={text ?? ''}
                maxLength={PROMPT_MAX}
                placeholder={defaults?.[f.role]}
                onChange={(e) => setPrompt(f.role, e.target.value.trim() === '' ? null : e.target.value)}
              />
              <div className="mt-1 flex items-center justify-between text-xs text-fg-dim">
                <span>{(text ?? '').length}/{PROMPT_MAX}</span>
                {text !== null && (
                  <button type="button" className="underline hover:text-fg" onClick={() => setPrompt(f.role, null)}>
                    {t('Restaurar padrão')}
                  </button>
                )}
              </div>
            </Field>
          );
        })}
      </div>

      <ConfirmDialog
        open={pending !== null}
        title={t('Trabalho automático')}
        message={pending ? autonomyConfirmText(pending.autonomy) : ''}
        onConfirm={() => {
          if (pending) onChange(pending);
          setPending(null);
        }}
        onCancel={() => setPending(null)}
      />
    </section>
  );
}

function Field({ label, hint, htmlFor, children }: { label: string; hint?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>
        {label}
        {hint && <span className="ml-1 normal-case tracking-normal text-fg-dim">— {hint}</span>}
      </label>
      {children}
    </div>
  );
}

/** One entry per line. Keeps the raw text while typing so a trailing newline is not eaten. */
export function ListInput({ value, onChange, placeholder, 'aria-label': ariaLabel }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; 'aria-label'?: string }) {
  const [text, setText] = useState(value.join('\n'));
  return (
    <textarea
      className="input min-h-[60px] font-mono text-xs"
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split('\n').map((s) => s.trim()).filter(Boolean));
      }}
    />
  );
}

/** Empty = null (the field's "off"). */
function NumberInput({ value, onChange, min, max, step, placeholder }: { value: number | null; onChange: (v: number | null) => void; min: number; max: number; step?: string; placeholder?: string }) {
  // every field but the budget is an integer: a decimal is ignored, never sent to the server
  const integer = step !== 'any';
  return (
    <input
      type="number"
      className="input"
      value={value ?? ''}
      min={min}
      max={max}
      step={step ?? 1}
      placeholder={placeholder}
      onChange={(e) => {
        const n = e.target.value === '' ? null : Number(e.target.value);
        if (n !== null && (Number.isNaN(n) || (integer && !Number.isInteger(n)))) return;
        onChange(n);
      }}
    />
  );
}
