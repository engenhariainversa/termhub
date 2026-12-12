import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RpcFailure } from '../exec.js';
import { RPC } from '@termhub/agent-protocol';
import { ENSURE_BUDGET_MS, INSPECT_BUDGET_MS, REMOVE_BUDGET_MS, ensure, inspect, parseWorktreeList, remove, scrubCredentials } from './worktree.js';

// TER-1025: `ensure` marks the worktree trusted in the machine's Claude configs; never the developer's real ones here
const trustWorktree = vi.hoisted(() => vi.fn(async () => 0));
vi.mock('../claude-trust.js', () => ({ trustWorktree }));

// A real git: a bare repo stands in for `origin`, a clone for the project folder on the machine.
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false'];
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...ID, '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let tmp: string;
let origin: string;
let repo: string;
let root: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'th-worktree-')));
  origin = path.join(tmp, 'origin.git');
  repo = path.join(tmp, 'repo');
  root = path.join(tmp, 'worktrees');
  execFileSync('git', [...ID, 'init', '-q', '--bare', origin]);
  execFileSync('git', [...ID, 'clone', '-q', origin, repo], { stdio: 'ignore' });
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'first');
  git(repo, 'push', '-q', 'origin', 'HEAD:main');
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const params = (over: Partial<Parameters<typeof ensure>[0]> = {}) => ({ repo_dir: repo, root, path: path.join(root, 'p1', 'TER-1'), branch: 'TER-1-x', base: 'main', ...over });

async function failure(p: Promise<unknown>): Promise<RpcFailure> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RpcFailure);
  return err as RpcFailure;
}

describe('git.worktree.ensure', () => {
  it('creates the worktree on a new branch from origin/<base>, without tracking the base', async () => {
    const res = await ensure(params());
    expect(res.created).toBe(true);
    expect(res.path).toBe(path.join(root, 'p1', 'TER-1'));
    expect(res.head).toBe(git(repo, 'rev-parse', 'origin/main'));
    expect(git(res.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('TER-1-x');
    expect(() => git(res.path, 'rev-parse', '--abbrev-ref', 'TER-1-x@{upstream}')).toThrow();
  });

  it('marks the worktree trusted for Claude, and a failure there never fails the call (TER-1025)', async () => {
    const res = await ensure(params());
    expect(trustWorktree).toHaveBeenCalledWith(res.path, os.homedir());
    trustWorktree.mockRejectedValueOnce(new Error('EACCES'));
    await expect(ensure(params())).resolves.toMatchObject({ created: false });
  });

  it('answers created: false when called twice', async () => {
    const first = await ensure(params());
    const second = await ensure(params());
    expect(second).toEqual({ path: first.path, head: first.head, created: false });
  });

  it('refuses another branch at the same path with worktree_conflict', async () => {
    await ensure(params());
    expect((await failure(ensure(params({ branch: 'TER-2-y' })))).code).toBe('worktree_conflict');
  });

  it('refuses a folder in the way that is not a worktree', async () => {
    mkdirSync(path.join(root, 'p1', 'TER-1'), { recursive: true });
    writeFileSync(path.join(root, 'p1', 'TER-1', 'x'), 'x');
    expect((await failure(ensure(params()))).code).toBe('worktree_conflict');
  });

  it('refuses a branch already checked out in another worktree', async () => {
    await ensure(params());
    expect((await failure(ensure(params({ path: path.join(root, 'p1', 'other') })))).code).toBe('worktree_conflict');
  });

  it('refuses a path outside root', async () => {
    expect((await failure(ensure(params({ path: root + '/../x' })))).code).toBe('path_outside_root');
    expect((await failure(ensure(params({ path: root })))).code).toBe('path_outside_root');
    expect((await failure(ensure(params({ path: tmp + '/worktrees-evil/x' })))).code).toBe('path_outside_root');
    expect(existsSync(path.join(tmp, 'x'))).toBe(false);
  });

  it('refuses a worktrees root of / or of the home folder itself', async () => {
    expect((await failure(ensure(params({ root: '/', path: path.join(tmp, 'x') })))).code).toBe('path_outside_root');
    expect((await failure(ensure({ ...params(), root: '~', path: '~/x' }, tmp))).code).toBe('path_outside_root');
    expect((await failure(ensure({ ...params(), root: tmp, path: path.join(tmp, 'x') }, tmp))).code).toBe('path_outside_root');
    mkdirSync(path.join(tmp, 'h'));
    symlinkSync(tmp, path.join(tmp, 'h', 'link'));
    expect((await failure(ensure({ ...params(), root: path.join(tmp, 'h', 'link'), path: path.join(tmp, 'h', 'link', 'x') }, tmp))).code).toBe('path_outside_root');
    expect(existsSync(path.join(tmp, 'x'))).toBe(false);
  });

  it('refuses a link under root that points out of it', async () => {
    mkdirSync(root, { recursive: true });
    mkdirSync(path.join(tmp, 'elsewhere'));
    symlinkSync(path.join(tmp, 'elsewhere'), path.join(root, 'p1'));
    expect((await failure(ensure(params()))).code).toBe('path_outside_root');
    expect(existsSync(path.join(tmp, 'elsewhere', 'TER-1'))).toBe(false);
  });

  it('refuses option-looking branch names before running git', async () => {
    expect((await failure(ensure(params({ branch: '--upload-pack=x' })))).code).toBe('invalid');
    expect((await failure(ensure(params({ base: '-x' })))).code).toBe('invalid');
  });

  it('expands ~ in root, repo_dir and path', async () => {
    const res = await ensure({ repo_dir: '~/repo', root: '~/worktrees', path: '~/worktrees/p1/TER-1', branch: 'TER-1-x', base: 'main' }, tmp);
    expect(res.path).toBe(path.join(root, 'p1', 'TER-1'));
    expect(res.created).toBe(true);
  });

  it('starts from origin/<branch> when the branch was already pushed, never resetting it to the base', async () => {
    const first = await ensure(params());
    writeFileSync(path.join(first.path, 'b.txt'), 'b\n');
    git(first.path, 'add', 'b.txt');
    git(first.path, 'commit', '-q', '-m', 'work');
    git(first.path, 'push', '-q', 'origin', 'TER-1-x');
    const pushed = git(first.path, 'rev-parse', 'HEAD');
    await remove({ repo_dir: repo, root, path: first.path });
    git(repo, 'branch', '-D', 'TER-1-x');

    const again = await ensure(params());
    expect(again.created).toBe(true);
    expect(again.head).toBe(pushed);
  });

  it('keeps a local branch that differs from the remote as it is', async () => {
    const first = await ensure(params());
    writeFileSync(path.join(first.path, 'c.txt'), 'c\n');
    git(first.path, 'add', 'c.txt');
    git(first.path, 'commit', '-q', '-m', 'local only');
    const local = git(first.path, 'rev-parse', 'HEAD');
    await remove({ repo_dir: repo, root, path: first.path });

    const again = await ensure(params());
    expect(again.head).toBe(local);
  });

  it('fails with a message when the base does not exist on origin', async () => {
    const err = await failure(ensure(params({ base: 'nope' })));
    expect(err.code).toBe('failed');
  });
});

describe('git.worktree.remove', () => {
  it('removes a clean worktree and keeps the branch', async () => {
    const { path: wt } = await ensure(params());
    expect(await remove({ repo_dir: repo, root, path: wt })).toEqual({ removed: true, dirty: false });
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, 'rev-parse', '--verify', 'refs/heads/TER-1-x')).toMatch(/^[0-9a-f]{40}$/);
  });

  it('keeps a dirty worktree', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'untracked.txt'), 'x');
    expect(await remove({ repo_dir: repo, root, path: wt })).toEqual({ removed: false, dirty: true });
    expect(existsSync(path.join(wt, 'untracked.txt'))).toBe(true);
  });

  it('a workspace run (multi-repo Task 12): worktrees at <ref>/<key>, the folder removed with the last one when asked', async () => {
    // a second repository of the same origin stands in for another repo of the card
    const repo2 = path.join(tmp, 'repo2');
    execFileSync('git', [...ID, 'clone', '-q', origin, repo2], { stdio: 'ignore' });
    const ws = path.join(root, 'p1', 'TER-1');
    const api = await ensure(params({ path: path.join(ws, 'api') }));
    const web = await ensure(params({ repo_dir: repo2, path: path.join(ws, 'web') }));
    expect([api.path, web.path]).toEqual([path.join(ws, 'api'), path.join(ws, 'web')]);
    expect(git(web.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('TER-1-x');
    // a dirty one keeps the folder; the clean one goes, and the folder stays while not empty
    writeFileSync(path.join(web.path, 'untracked.txt'), 'x');
    expect(await remove({ repo_dir: repo, root, path: api.path, remove_empty_parent: true })).toEqual({ removed: true, dirty: false });
    expect(await remove({ repo_dir: repo2, root, path: web.path, remove_empty_parent: true })).toEqual({ removed: false, dirty: true });
    expect(existsSync(ws)).toBe(true);
    rmSync(path.join(web.path, 'untracked.txt'));
    expect(await remove({ repo_dir: repo2, root, path: web.path, remove_empty_parent: true })).toEqual({ removed: true, dirty: false });
    expect(existsSync(ws)).toBe(false);
    // never the project's folder of worktrees, nor root
    expect(existsSync(path.join(root, 'p1'))).toBe(true);
    mkdirSync(path.join(root, 'p2'), { recursive: true });
    expect(await remove({ repo_dir: repo, root, path: path.join(root, 'p2', 'gone'), remove_empty_parent: true })).toEqual({ removed: false, dirty: false });
    expect(existsSync(path.join(root, 'p2'))).toBe(true);
  });

  it('answers removed: false for a path that is gone', async () => {
    expect(await remove({ repo_dir: repo, root, path: path.join(root, 'p1', 'gone') })).toEqual({ removed: false, dirty: false });
  });

  it('does not create a missing root: nothing to remove', async () => {
    expect(await remove({ repo_dir: repo, root, path: path.join(root, 'p1', 'x') })).toEqual({ removed: false, dirty: false });
    expect(existsSync(root)).toBe(false);
  });

  it('refuses a folder that is not a worktree of the repo, and a path outside root', async () => {
    mkdirSync(path.join(root, 'p1', 'plain'), { recursive: true });
    expect((await failure(remove({ repo_dir: repo, root, path: path.join(root, 'p1', 'plain') }))).code).toBe('invalid');
    expect(existsSync(path.join(root, 'p1', 'plain'))).toBe(true);
    expect((await failure(remove({ repo_dir: repo, root, path: repo }))).code).toBe('path_outside_root');
  });
});

describe('git.worktree.remove with require_pushed (TER-1230)', () => {
  it('keeps a clean worktree whose HEAD has commits on no remote, and removes it once they are pushed', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'b.txt'), 'b\n');
    git(wt, 'add', 'b.txt');
    git(wt, 'commit', '-q', '-m', 'local only');
    expect(await remove({ repo_dir: repo, root, path: wt, require_pushed: true })).toEqual({ removed: false, dirty: false, unpushed: true });
    expect(existsSync(wt)).toBe(true);
    git(wt, 'push', '-q', 'origin', 'TER-1-x');
    expect(await remove({ repo_dir: repo, root, path: wt, require_pushed: true })).toEqual({ removed: true, dirty: false });
  });

  it('without require_pushed keeps the old behavior (the automation cleanup)', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'b.txt'), 'b\n');
    git(wt, 'add', 'b.txt');
    git(wt, 'commit', '-q', '-m', 'local only');
    expect(await remove({ repo_dir: repo, root, path: wt })).toEqual({ removed: true, dirty: false });
  });
});

describe('git.worktree.remove with delete_branch (TER-1333)', () => {
  const branchExists = (name: string) => {
    try {
      git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`);
      return true;
    } catch {
      return false;
    }
  };

  it('deletes a pushed branch with no upstream (a squash merge: git branch -d alone refuses it) and its settings', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'b.txt'), 'b\n');
    git(wt, 'add', 'b.txt');
    git(wt, 'commit', '-q', '-m', 'work');
    git(wt, 'push', '-q', 'origin', 'TER-1-x');
    git(repo, 'config', 'branch.TER-1-x.description', 'x');
    expect(await remove({ repo_dir: repo, root, path: wt, require_pushed: true, delete_branch: true })).toEqual({ removed: true, dirty: false, branch: 'TER-1-x', branch_deleted: true });
    expect(existsSync(wt)).toBe(false);
    expect(branchExists('TER-1-x')).toBe(false);
    expect(() => git(repo, 'config', '--get', 'branch.TER-1-x.description')).toThrow();
    // the remote branch is never touched
    expect(git(repo, 'ls-remote', '--heads', 'origin', 'TER-1-x')).toMatch(/refs\/heads\/TER-1-x$/);
  });

  it('deletes a branch that tracks its pushed remote with git branch -d', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'b.txt'), 'b\n');
    git(wt, 'add', 'b.txt');
    git(wt, 'commit', '-q', '-m', 'work');
    git(wt, 'push', '-q', '-u', 'origin', 'TER-1-x');
    expect(await remove({ repo_dir: repo, root, path: wt, delete_branch: true })).toMatchObject({ removed: true, branch_deleted: true });
    expect(branchExists('TER-1-x')).toBe(false);
  });

  it('keeps a branch with a commit on no remote, even when the worktree itself went', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'b.txt'), 'b\n');
    git(wt, 'add', 'b.txt');
    git(wt, 'commit', '-q', '-m', 'local only');
    expect(await remove({ repo_dir: repo, root, path: wt, delete_branch: true })).toEqual({ removed: true, dirty: false, branch: 'TER-1-x', branch_deleted: false });
    expect(branchExists('TER-1-x')).toBe(true);
  });

  it('keeps everything for a dirty worktree, and has no branch to delete for a detached one', async () => {
    const { path: wt } = await ensure(params());
    writeFileSync(path.join(wt, 'dirty.txt'), 'x\n');
    expect(await remove({ repo_dir: repo, root, path: wt, delete_branch: true })).toEqual({ removed: false, dirty: true });
    expect(branchExists('TER-1-x')).toBe(true);
    const detached = path.join(root, 'p1', 'detached');
    git(repo, 'worktree', 'add', '-q', '--detach', detached, 'HEAD');
    expect(await remove({ repo_dir: repo, root, path: detached, delete_branch: true })).toEqual({ removed: true, dirty: false, branch: null, branch_deleted: false });
  });

  it('without delete_branch keeps the branch and the old answer', async () => {
    const { path: wt } = await ensure(params());
    expect(await remove({ repo_dir: repo, root, path: wt })).toEqual({ removed: true, dirty: false });
    expect(branchExists('TER-1-x')).toBe(true);
  });
});

describe('git.worktree.inspect (TER-1230)', () => {
  it('lists the worktrees under root with branch, head, dirty, unpushed and size; never the main one nor one outside root', async () => {
    const a = await ensure(params());
    const b = await ensure(params({ path: path.join(root, 'p1', 'TER-2'), branch: 'TER-2-y' }));
    writeFileSync(path.join(b.path, 'c.txt'), 'c\n');
    git(b.path, 'add', 'c.txt');
    git(b.path, 'commit', '-q', '-m', 'local');
    writeFileSync(path.join(b.path, 'untracked.txt'), 'x');
    const outside = path.join(tmp, 'elsewhere');
    git(repo, 'worktree', 'add', '-q', '-b', 'side', outside);
    git(repo, 'worktree', 'lock', a.path);

    const r = await inspect({ repo_dir: repo, root });
    expect(r.truncated).toBe(false);
    const byPath = new Map(r.worktrees.map((w) => [w.path, w]));
    expect([...byPath.keys()].sort()).toEqual([a.path, b.path].sort());
    expect(byPath.get(a.path)).toMatchObject({ branch: 'TER-1-x', head: a.head, locked: true, dirty: false, unpushed: 0 });
    expect(byPath.get(b.path)).toMatchObject({ branch: 'TER-2-y', locked: false, dirty: true, unpushed: 1 });
    expect(byPath.get(a.path)!.size_kb).toBeGreaterThanOrEqual(0);
  });

  it('answers an empty list when root does not exist, and refuses root = home', async () => {
    expect(await inspect({ repo_dir: repo, root })).toEqual({ worktrees: [], truncated: false });
    expect(existsSync(root)).toBe(false);
    expect((await failure(inspect({ repo_dir: repo, root: '~' }))).code).toBe('path_outside_root');
  });

  it('a detached worktree has no branch', async () => {
    mkdirSync(root, { recursive: true });
    const wt = path.join(root, 'unblock-TER-9');
    git(repo, 'worktree', 'add', '-q', '--detach', wt, 'HEAD');
    const r = await inspect({ repo_dir: repo, root });
    expect(r.worktrees).toEqual([expect.objectContaining({ path: wt, branch: null, dirty: false, unpushed: 0 })]);
  });
});

describe('worktree helpers', () => {
  it('keeps one deadline under the server RPC timeout', () => {
    expect(ENSURE_BUDGET_MS).toBeLessThan(RPC['git.worktree.ensure'].timeoutMs);
    expect(REMOVE_BUDGET_MS).toBeLessThan(RPC['git.worktree.remove'].timeoutMs);
    expect(INSPECT_BUDGET_MS).toBeLessThan(RPC['git.worktree.inspect'].timeoutMs);
  });

  it('scrubs credentials from git output', () => {
    expect(scrubCredentials("fatal: unable to access 'https://x-access-token:ghs_SECRET@github.com/a/b.git/': 403")).toBe("fatal: unable to access 'https://github.com/a/b.git/': 403");
    expect(scrubCredentials('ssh://git@host/x and http://tok@h/y')).toBe('ssh://host/x and http://h/y');
    expect(scrubCredentials('no url here')).toBe('no url here');
  });

  it('parses the -z porcelain list, paths with newlines included', () => {
    const out = 'worktree /r\0HEAD aaa\0branch refs/heads/main\0\0worktree /w/odd\nname\0HEAD bbb\0detached\0\0worktree /w/b\0HEAD ccc\0branch refs/heads/TER-1\0\0';
    expect(parseWorktreeList(out, '\0')).toEqual([
      { path: '/r', branch: 'main', head: 'aaa', locked: false },
      { path: '/w/odd\nname', branch: null, head: 'bbb', locked: false },
      { path: '/w/b', branch: 'TER-1', head: 'ccc', locked: false },
    ]);
    expect(parseWorktreeList('worktree /r\nbranch refs/heads/main\n\nworktree /w\ndetached\nlocked by hand', '\n')).toEqual([
      { path: '/r', branch: 'main', head: null, locked: false },
      { path: '/w', branch: null, head: null, locked: true },
    ]);
  });
});
