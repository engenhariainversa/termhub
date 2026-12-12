import path from 'node:path';

/*
 * TER-1230: the finished-worktree collector's rules (spec docs/superpowers/specs/2026-12-04-worktree-gc-design.md),
 * pure: which card a worktree belongs to, and whether it may go. Anything unknown keeps it.
 */

/** Why a worktree stays. */
export type WtKeepReason =
  | 'locked'
  | 'no_card'
  | 'card_not_done'
  | 'pr_open'
  | 'no_pr'
  | 'run_active'
  | 'tab_open'
  | 'dirty'
  | 'unpushed'
  | 'unknown';

export type WtVerdict = { action: 'collect' } | { action: 'keep'; reason: WtKeepReason };

export interface WtFacts {
  locked: boolean;
  /** the card it belongs to; null = none found. `waiting`: it sits in an "aguardando" column (TER-1333) */
  card: { status: string; waiting?: boolean } | null;
  /** the card's own PRs (not mention_only) */
  prs: ReadonlyArray<{ state: string }>;
  /** a run of the card is active, or its own cleanup is still due */
  runActive: boolean;
  /** an open tab is in it (the card's, its runs', or one whose folder is the worktree) */
  tabOpen: boolean;
  /** null: the agent could not tell */
  dirty: boolean | null;
  unpushed: number | null;
}

/**
 * A card whose work is over for the collector: in done, or in an "aguardando" column (Esperando validação,
 * TER-1333). Either way the PR rule below still decides: an open PR, or none merged or closed, keeps it.
 */
export function cardFinished(card: { status: string; waiting?: boolean }): boolean {
  return card.status === 'done' || card.waiting === true;
}

export function classifyWorktree(f: WtFacts): WtVerdict {
  const keep = (reason: WtKeepReason): WtVerdict => ({ action: 'keep', reason });
  if (f.locked) return keep('locked');
  if (!f.card) return keep('no_card');
  if (!cardFinished(f.card)) return keep('card_not_done');
  if (f.prs.some((p) => p.state === 'open')) return keep('pr_open');
  if (!f.prs.some((p) => p.state === 'merged' || p.state === 'closed')) return keep('no_pr');
  if (f.runActive) return keep('run_active');
  if (f.tabOpen) return keep('tab_open');
  if (f.dirty === null || f.unpushed === null) return keep('unknown');
  if (f.dirty) return keep('dirty');
  if (f.unpushed > 0) return keep('unpushed');
  return { action: 'collect' };
}

/** `p` is `dir` itself or inside it (both absolute, `/`-separated). */
export function within(dir: string, p: string): boolean {
  const d = dir.replace(/\/+$/, '');
  return p === d || p.startsWith(`${d}/`);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The card a worktree belongs to (its id), or null: an automation run whose `worktree_path` is the worktree or
 * holds it (a workspace run), else the project's ref (`KEY-123`) in the branch, else in the folder's name or its
 * parent's (`<ref>/<key>` of a workspace run).
 */
export function cardOfWorktree(
  wt: { path: string; branch: string | null },
  ctx: { key: string; runs: ReadonlyArray<{ task_id: string | null; worktree_path: string | null }>; idByRef: ReadonlyMap<string, string> },
): string | null {
  for (const r of ctx.runs) if (r.task_id && r.worktree_path && within(r.worktree_path, wt.path)) return r.task_id;
  const re = new RegExp(`(?:^|[^A-Za-z0-9])(${escape(ctx.key)}-\\d+)(?![0-9])`, 'i');
  for (const text of [wt.branch, path.posix.basename(wt.path), path.posix.basename(path.posix.dirname(wt.path))]) {
    const m = text ? re.exec(text) : null;
    const id = m ? ctx.idByRef.get(m[1]!.toUpperCase()) : undefined;
    if (id) return id;
  }
  return null;
}
