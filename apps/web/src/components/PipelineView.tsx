import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useTranslation } from '../i18n';
import { relativeTime } from '../lib/time';
import { formatNumber, formatTime } from '../lib/format';
import { durationLine, filterPrs, FILTERS, formatRunDuration, REPO_ERROR, shortSha, STATE_COLOR, STATE_ICON, STATE_LABEL, type PipelineFilter } from '../lib/pipeline';
import type { PipelineDetailResponse, PipelineDetailRun, PipelineJob, PipelineListResponse, PipelinePr, PipelineRun, PipelineState } from '../lib/types';

/** Not real time (TER-1344): read on open and on the button; re-read every minute only while something moves. */
export const PIPELINE_REFRESH_MS = 60_000;

function StateIcon({ state }: { state: PipelineState | null }) {
  const { t } = useTranslation();
  if (!state) return <span className="inline-block w-4 text-center text-zinc-400">·</span>;
  return (
    <span role="img" aria-label={t(STATE_LABEL[state])} title={t(STATE_LABEL[state])} className={`inline-block w-4 shrink-0 text-center font-semibold ${STATE_COLOR[state]}`}>
      {STATE_ICON[state]}
    </span>
  );
}

function Refs({ refs }: { refs: string[] }) {
  if (refs.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {refs.map((r) => (
        <Link key={r} to={`/project/${r}`} className="rounded bg-zinc-100 px-1.5 text-[11px] text-accent hover:underline dark:bg-zinc-800">
          {r}
        </Link>
      ))}
    </span>
  );
}

function PrBadge({ pr }: { pr: PipelinePr }) {
  const { t } = useTranslation();
  if (pr.state === 'merged') return <span className="rounded bg-violet-100 px-1.5 text-[11px] text-violet-700 dark:bg-violet-950 dark:text-violet-300">{t('mesclado')}</span>;
  if (pr.state === 'closed') return <span className="rounded bg-zinc-100 px-1.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">{t('fechado')}</span>;
  if (pr.draft) return <span className="rounded bg-zinc-100 px-1.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">{t('rascunho')}</span>;
  return null;
}

function RunChip({ run }: { run: PipelineRun }) {
  return (
    <span className="inline-flex items-center gap-1 rounded border border-zinc-200 px-1.5 py-0.5 text-xs dark:border-zinc-800">
      <StateIcon state={run.state} />
      <span>{run.name}</span>
      <span className="tabular-nums text-zinc-500">{durationLine(run.state, run.duration_ms)}</span>
    </span>
  );
}

function Refreshed({ at, remaining, onRefresh, busy }: { at: string | null; remaining: number | null; onRefresh: () => void; busy: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="ml-auto flex items-center gap-2 text-xs text-zinc-500">
      {remaining !== null && <span title={t('Requisições restantes do token do GitHub nesta hora')}>{t('GitHub: {{n}} req', { n: formatNumber(remaining) })}</span>}
      {at && <span>{t('atualizado {{when}}', { when: relativeTime(at) })}</span>}
      <button type="button" onClick={onRefresh} disabled={busy} className="rounded border border-zinc-300 px-2 py-0.5 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
        {busy ? t('Atualizando…') : t('Atualizar')}
      </button>
    </div>
  );
}

function PrRow({ pr, onOpen }: { pr: PipelinePr; onOpen: () => void }) {
  return (
    <li className="space-y-1 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <StateIcon state={pr.state_ci} />
        <button type="button" onClick={onOpen} className="min-w-0 truncate text-left text-sm font-medium hover:underline">
          #{pr.number} {pr.title}
        </button>
        <PrBadge pr={pr} />
        <Refs refs={pr.refs} />
        <span className="ml-auto text-xs text-zinc-500">
          {pr.author ? `${pr.author} · ` : ''}
          {pr.head_ref} → {pr.base_ref} · {relativeTime(pr.updated_at)}
        </span>
      </div>
      {pr.runs.length > 0 && (
        <div className="flex flex-wrap gap-1 pl-6">
          {pr.runs.map((r) => (
            <RunChip key={r.id} run={r} />
          ))}
        </div>
      )}
    </li>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function PipelineView({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const repoParam = params.get('repo') ?? undefined;
  const prParam = Number(params.get('pr'));
  const [data, setData] = useState<PipelineListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<PipelineFilter>('all');

  const load = useCallback(
    async (refresh = false) => {
      setBusy(true);
      try {
        setData(await api.pipeline(projectId, { repo: repoParam, refresh }));
        setError(null);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [projectId, repoParam],
  );

  const open = prParam > 0 && !!repoParam;
  useEffect(() => {
    if (!open) void load();
  }, [load, open]);

  const moving = !!data && (data.prs.some((p) => p.running) || data.others.some((r) => r.state === 'queued' || r.state === 'running'));
  useEffect(() => {
    if (open || !moving) return;
    const timer = setInterval(() => void load(), PIPELINE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, moving, load]);

  const setRepo = (repo: string) => setParams((p) => ({ ...Object.fromEntries(p), repo }));
  const openPr = (repo: string, number: number) => setParams({ repo, pr: String(number) });
  const back = () => setParams(repoParam ? { repo: repoParam } : {});

  if (open) return <PipelineDetail projectId={projectId} repo={repoParam!} number={prParam} onBack={back} />;

  const info = data?.repos.find((r) => r.repo === data.repo) ?? null;
  const prs = data ? filterPrs(data.prs, filter) : [];
  const others = data ? (filter === 'running' ? data.others.filter((r) => r.state === 'queued' || r.state === 'running') : filter === 'all' ? data.others : []) : [];

  return (
    <div className="h-full space-y-4 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">{t('Pipeline')}</h1>
        {data && data.repos.length > 1 && (
          <select aria-label={t('Repositório')} value={data.repo ?? ''} onChange={(e) => setRepo(e.target.value)} className="max-w-xs rounded border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700">
            {data.repos.map((r) => (
              <option key={r.repo} value={r.repo}>
                {r.repo}
              </option>
            ))}
          </select>
        )}
        {data?.repos.length === 1 && <span className="text-sm text-zinc-500">{data.repo}</span>}
        <div role="tablist" className="flex gap-1">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              role="tab"
              aria-selected={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={`rounded px-2 py-0.5 text-sm ${filter === f.key ? 'bg-zinc-200 font-medium dark:bg-zinc-800' : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-900'}`}
            >
              {t(f.label)}
            </button>
          ))}
        </div>
        <Refreshed at={data?.fetched_at ?? null} remaining={data?.rate_limit_remaining ?? null} onRefresh={() => void load(true)} busy={busy} />
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {!data && !error && <p className="text-sm text-zinc-500">{t('Carregando…')}</p>}
      {data && data.repos.length === 0 && (
        <p className="text-sm text-zinc-500">
          {t('Este projeto não tem repositório GitHub com integração. Configure em Setup para ver o pipeline.')}{' '}
          <Link to={`/projects/${projectId}/settings`} className="text-accent hover:underline">
            {t('Abrir Setup')}
          </Link>
        </p>
      )}
      {info?.error && (
        <p className="rounded-lg border border-amber-500 bg-amber-50 p-3 text-sm dark:bg-amber-950">
          {t(REPO_ERROR[info.error])}
          {info.reset_at && ` ${t('Volta a ler {{when}}.', { when: formatTime(info.reset_at) })}`}
        </p>
      )}

      {data && data.repo && !info?.error && (
        <>
          <Section title={filter === 'running' ? t('Rodando') : filter === 'recent' ? t('Recentes') : t('Pull requests')}>
            {prs.length === 0 ? (
              <p className="text-sm text-zinc-500">{filter === 'running' ? t('Nenhum PR com CI/CD rodando agora.') : t('Nenhum PR nos últimos 7 dias.')}</p>
            ) : (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
                {prs.map((pr) => (
                  <PrRow key={pr.number} pr={pr} onOpen={() => openPr(data.repo!, pr.number)} />
                ))}
              </ul>
            )}
          </Section>
          {others.length > 0 && (
            <Section title={t('Outras execuções')}>
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-900">
                {others.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
                    <StateIcon state={r.state} />
                    <a href={r.url} target="_blank" rel="noreferrer" className="hover:underline">
                      {r.name} #{r.run_number}
                    </a>
                    <span className="text-xs text-zinc-500">
                      {r.event} · {r.head_branch ?? ''} {shortSha(r.head_sha)}
                    </span>
                    <span className="ml-auto text-xs tabular-nums text-zinc-500">
                      {durationLine(r.state, r.duration_ms)} · {relativeTime(r.created_at)}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

function JobRow({ job, initiallyOpen }: { job: PipelineJob; initiallyOpen: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <li>
      <div className="flex items-center gap-2 py-1 text-sm">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-w-0 items-center gap-2 text-left hover:underline">
          <span className="w-3 text-zinc-400">{open ? '▾' : '▸'}</span>
          <StateIcon state={job.state} />
          <span className="truncate">{job.name}</span>
        </button>
        <span className="ml-auto flex items-center gap-2 text-xs text-zinc-500">
          {job.runner_name && <span>{t('runner: {{name}}', { name: job.runner_name })}</span>}
          <span className="tabular-nums">{job.state === 'queued' ? durationLine('queued', job.duration_ms) : formatRunDuration(job.duration_ms)}</span>
          {job.url && (
            <a href={job.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
              {t('ver job ↗')}
            </a>
          )}
        </span>
      </div>
      {open && (
        <ol className="mb-2 ml-9 space-y-0.5 border-l border-zinc-200 pl-3 dark:border-zinc-800">
          {job.steps.length === 0 && <li className="text-xs text-zinc-500">{t('Sem passos ainda.')}</li>}
          {job.steps.map((s) => (
            <li key={s.number} className={`flex items-center gap-2 text-xs ${s.state === 'failure' ? 'font-medium text-red-600 dark:text-red-400' : ''}`}>
              <StateIcon state={s.state} />
              <span className="truncate">{s.name}</span>
              <span className="ml-auto tabular-nums text-zinc-500">{s.state === 'skipped' ? t(STATE_LABEL.skipped) : formatRunDuration(s.duration_ms)}</span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function RunCard({ run }: { run: PipelineDetailRun }) {
  const { t } = useTranslation();
  const kind = run.kind === 'deploy' ? t('deploy') : run.kind === 'release' ? t('release') : null;
  return (
    <div className="rounded border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="flex flex-wrap items-center gap-2">
        <StateIcon state={run.state} />
        <span className="text-sm font-medium">
          {run.name} #{run.run_number}
        </span>
        {kind && <span className="rounded bg-zinc-100 px-1.5 text-[11px] dark:bg-zinc-800">{kind}</span>}
        <span className="text-xs text-zinc-500">
          {run.event}
          {run.attempt > 1 ? ` · ${t('tentativa {{n}}', { n: run.attempt })}` : ''}
        </span>
        <span className="ml-auto flex items-center gap-2 text-xs text-zinc-500">
          <span className="tabular-nums">{durationLine(run.state, run.duration_ms)}</span>
          <a href={run.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            {t('ver no GitHub ↗')}
          </a>
        </span>
      </div>
      {run.jobs_error ? (
        <p className="mt-2 text-xs text-red-600">{t(REPO_ERROR[run.jobs_error])}</p>
      ) : (
        <ul className="mt-2">
          {run.jobs.length === 0 && <li className="text-xs text-zinc-500">{t('Nenhum job ainda.')}</li>}
          {run.jobs.map((j) => (
            <JobRow key={j.id} job={j} initiallyOpen={j.state === 'failure' || j.state === 'running'} />
          ))}
        </ul>
      )}
    </div>
  );
}

function PipelineDetail({ projectId, repo, number, onBack }: { projectId: string; repo: string; number: number; onBack: () => void }) {
  const { t } = useTranslation();
  const [data, setData] = useState<PipelineDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      setBusy(true);
      try {
        setData(await api.pipelinePr(projectId, repo, number, refresh));
        setError(null);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [projectId, repo, number],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const moving = !!data?.pr.running;
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void load(), PIPELINE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [moving, load]);

  const ci = data?.runs.filter((r) => r.phase === 'pr') ?? [];
  const cd = data?.runs.filter((r) => r.phase === 'main') ?? [];
  const pr = data?.pr;

  return (
    <div className="h-full space-y-4 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={onBack} className="text-sm text-accent hover:underline">
          {t('← Pipeline')}
        </button>
        {pr && (
          <>
            <StateIcon state={pr.state_ci} />
            <h1 className="min-w-0 truncate text-lg font-semibold">
              #{pr.number} {pr.title}
            </h1>
            <PrBadge pr={pr} />
            <Refs refs={pr.refs} />
            <a href={pr.url} target="_blank" rel="noreferrer" className="text-sm text-accent hover:underline">
              {t('ver PR ↗')}
            </a>
          </>
        )}
        <Refreshed at={data?.fetched_at ?? null} remaining={data?.rate_limit_remaining ?? null} onRefresh={() => void load(true)} busy={busy} />
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {!data && !error && <p className="text-sm text-zinc-500">{t('Carregando…')}</p>}
      {pr && (
        <p className="text-xs text-zinc-500">
          {repo} · {pr.head_ref} → {pr.base_ref} · {shortSha(pr.head_sha)}
          {pr.author ? ` · ${pr.author}` : ''}
        </p>
      )}
      {data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title={t('CI (pull request, {{sha}})', { sha: shortSha(pr?.head_sha) })}>
            {ci.length === 0 ? <p className="text-sm text-zinc-500">{t('Nenhuma execução neste commit.')}</p> : ci.map((r) => <RunCard key={r.id} run={r} />)}
          </Section>
          {pr?.merge_commit_sha && (
            <Section title={t('CD ({{base}}, {{sha}})', { base: pr.base_ref, sha: shortSha(pr.merge_commit_sha) })}>
              {cd.length === 0 ? <p className="text-sm text-zinc-500">{t('Nenhuma execução no commit do merge.')}</p> : cd.map((r) => <RunCard key={r.id} run={r} />)}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}
