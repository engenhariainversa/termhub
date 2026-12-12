import { describe, expect, it } from 'vitest';
import { cardOfWorktree, classifyWorktree, within, type WtFacts } from './classify.js';

const safe: WtFacts = { locked: false, card: { status: 'done' }, prs: [{ state: 'merged' }], runActive: false, tabOpen: false, dirty: false, unpushed: 0 };

describe('classifyWorktree (TER-1230)', () => {
  it('collects a finished worktree: card done, PR merged or closed, clean, pushed, unused', () => {
    expect(classifyWorktree(safe)).toEqual({ action: 'collect' });
    expect(classifyWorktree({ ...safe, prs: [{ state: 'closed' }] })).toEqual({ action: 'collect' });
  });

  it('keeps it, saying why, when any rule fails', () => {
    const cases: Array<[Partial<WtFacts>, string]> = [
      [{ locked: true }, 'locked'],
      [{ card: null }, 'no_card'],
      [{ card: { status: 'doing' } }, 'card_not_done'],
      [{ prs: [{ state: 'merged' }, { state: 'open' }] }, 'pr_open'],
      [{ prs: [] }, 'no_pr'],
      [{ runActive: true }, 'run_active'],
      [{ tabOpen: true }, 'tab_open'],
      [{ dirty: true }, 'dirty'],
      [{ unpushed: 2 }, 'unpushed'],
      [{ dirty: null }, 'unknown'],
      [{ unpushed: null }, 'unknown'],
    ];
    for (const [over, reason] of cases) expect(classifyWorktree({ ...safe, ...over }), reason).toEqual({ action: 'keep', reason });
  });
});

describe('classifyWorktree: a card in an "aguardando" column (TER-1333)', () => {
  const waiting = { ...safe, card: { status: 'doing', waiting: true } };
  it('collects it once its PR is merged or closed, like a card in done', () => {
    expect(classifyWorktree(waiting)).toEqual({ action: 'collect' });
    expect(classifyWorktree({ ...waiting, prs: [{ state: 'closed' }] })).toEqual({ action: 'collect' });
  });

  it('keeps it with the PR still open, with no PR, and with every safety rule of a done card', () => {
    expect(classifyWorktree({ ...waiting, prs: [{ state: 'open' }] })).toEqual({ action: 'keep', reason: 'pr_open' });
    expect(classifyWorktree({ ...waiting, prs: [] })).toEqual({ action: 'keep', reason: 'no_pr' });
    expect(classifyWorktree({ ...waiting, dirty: true })).toEqual({ action: 'keep', reason: 'dirty' });
    expect(classifyWorktree({ ...waiting, unpushed: 1 })).toEqual({ action: 'keep', reason: 'unpushed' });
    expect(classifyWorktree({ ...waiting, tabOpen: true })).toEqual({ action: 'keep', reason: 'tab_open' });
    expect(classifyWorktree({ ...waiting, card: { status: 'doing', waiting: false } })).toEqual({ action: 'keep', reason: 'card_not_done' });
  });
});

describe('cardOfWorktree', () => {
  const idByRef = new Map([['TER-12', 'c12'], ['TER-1014', 'c1014'], ['TER-1', 'c1']]);
  const ctx = { key: 'TER', runs: [{ task_id: 'run-card', worktree_path: '/w/p/TER-99' }, { task_id: null, worktree_path: '/w/p/x' }], idByRef };

  it('an automation run whose worktree is it, or holds it (workspace run), wins', () => {
    expect(cardOfWorktree({ path: '/w/p/TER-99', branch: 'TER-12-x' }, ctx)).toBe('run-card');
    expect(cardOfWorktree({ path: '/w/p/TER-99/api', branch: null }, ctx)).toBe('run-card');
    expect(cardOfWorktree({ path: '/w/p/TER-990', branch: null }, ctx)).toBeNull();
  });

  it('else the project ref in the branch, the folder or its parent, never a longer number', () => {
    expect(cardOfWorktree({ path: '/w/p/a', branch: 'TER-12-fix-it' }, ctx)).toBe('c12');
    expect(cardOfWorktree({ path: '/w/p/a', branch: 'feature/ter-12' }, ctx)).toBe('c12');
    expect(cardOfWorktree({ path: '/w/unblock-TER-1014', branch: null }, ctx)).toBe('c1014');
    expect(cardOfWorktree({ path: '/w/p/TER-12/web', branch: null }, ctx)).toBe('c12');
    expect(cardOfWorktree({ path: '/w/p/TER-123', branch: 'TER-123-x' }, ctx)).toBeNull();
    expect(cardOfWorktree({ path: '/w/p/XTER-1', branch: 'APPTER-1' }, ctx)).toBeNull();
    expect(cardOfWorktree({ path: '/w/p/notes', branch: 'main' }, ctx)).toBeNull();
  });

  it('within compares whole path segments', () => {
    expect(within('/a/b/', '/a/b')).toBe(true);
    expect(within('/a/b', '/a/b/c')).toBe(true);
    expect(within('/a/b', '/a/bc')).toBe(false);
  });
});
