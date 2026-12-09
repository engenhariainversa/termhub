import { failure, GithubCiError } from './github-ci.js';

const API = 'https://api.github.com';
const PER_PAGE = 100;
/** GitHub lists at most 3000 files of a pull request. */
export const FILES_CAP = 3000;

export interface PullInfo {
  number: number;
  url: string;
}

export interface PullFiles {
  paths: string[];
  /** False when the list may be missing files (GitHub's 3000 cap reached, or pagination stopped early). */
  complete: boolean;
}

export interface GithubWriteClient {
  branchSha(token: string, repo: string, branch: string): Promise<string | null>;
  createBranch(token: string, repo: string, branch: string, fromSha: string): Promise<'created' | 'exists'>;
  /** Deletes a branch (TER-1150: a finished epic's). A branch already gone (GitHub's auto-delete on merge) is `gone`. */
  deleteBranch(token: string, repo: string, branch: string): Promise<'deleted' | 'gone'>;
  openPull(token: string, repo: string, i: { head: string; base: string; title: string; body: string; draft: boolean }): Promise<PullInfo>;
  findOpenPull(token: string, repo: string, head: string, base: string): Promise<PullInfo | null>;
  /** `head_repo`: the repository the head branch lives in (`owner/name`), null when the fork is gone. */
  pull(token: string, repo: string, n: number): Promise<{ mergeable: boolean | null; mergeable_state: string; head_sha: string; head_ref: string; head_repo: string | null; base_ref: string }>;
  /** How far `head` is from `base` (a branch or a sha): `behind_by` = commits of the base the head lacks. */
  compare(token: string, repo: string, base: string, head: string): Promise<{ ahead_by: number; behind_by: number }>;
  files(token: string, repo: string, n: number): Promise<PullFiles>;
  /** 409 (head moved) gives `{ merged: false }`; 405 (not mergeable, already merged, method not allowed) throws `not_mergeable`. */
  merge(token: string, repo: string, n: number, i: { sha: string; title: string; method: 'squash' | 'merge' }): Promise<{ merged: boolean; sha: string | null }>;
  /** Merges the base into a PR that is behind it (GitHub's "Update branch"). False when the head moved or there was nothing to do (422). */
  updateBranch(token: string, repo: string, n: number, expectedHeadSha: string): Promise<boolean>;
  /** The repository's open pull requests, newest first, at most `OPEN_LIST_PAGES` pages (TER-1110). */
  openPulls(token: string, repo: string): Promise<Array<PullInfo & { title: string; head_ref: string }>>;
  /** The repository's branch names, at most `OPEN_LIST_PAGES` pages (TER-1110). */
  branchNames(token: string, repo: string): Promise<string[]>;
  /**
   * TER-1188: whether a branch protection or an active ruleset on `branch` asks for anything before a merge
   * (status checks, reviews, deployments, a merge queue, required workflows or code scanning). `none` only
   * when both were read and neither asks; any error throws, and the caller counts it as "may have a rule".
   * Optional: a client without it never lets a PR with no CI merge by itself.
   */
  mergeRules?(token: string, repo: string, branch: string): Promise<'none' | 'rules'>;
  /** TER-1188: how many check runs and commit statuses `sha` has (Actions or any other app). */
  headChecks?(token: string, repo: string, sha: string): Promise<number>;
  /** TER-1250: closes a pull request without merging it (a refused support ticket). An already closed one is fine. */
  closePull?(token: string, repo: string, n: number): Promise<void>;
}

/** Ruleset rule types that hold a merge until something passes or someone approves (TER-1188). */
const BLOCKING_RULES = new Set(['pull_request', 'required_status_checks', 'required_deployments', 'merge_queue', 'workflows', 'code_scanning', 'required_review_thread_resolution']);

/** How many pages of 100 the work-in-progress check reads of a repository's pulls and branches. */
export const OPEN_LIST_PAGES = 5;

/** Like the CI client's mapping, but a 403 that is not a rate limit on a write means the token is read-only. */
function writeFailure(res: Response): GithubCiError {
  const err = failure(res);
  if (res.status === 403 && err.kind === 'auth') return new GithubCiError('forbidden', 403);
  if (res.status === 405) return new GithubCiError('not_mergeable', 405);
  return err;
}

const enc = (branch: string) => branch.split('/').map(encodeURIComponent).join('/');

/** Write side of the GitHub integration for the automation (branches, pulls, merge). The token is only ever a header. */
export function createGithubWriteClient(fetchImpl: typeof fetch = fetch): GithubWriteClient {
  const call = (token: string, method: string, url: string, body?: unknown) =>
    fetchImpl(url.startsWith('http') ? url : `${API}${url}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'termhub',
        'x-github-api-version': '2022-11-28',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const toInfo = (p: { number: number; html_url: string }): PullInfo => ({ number: p.number, url: p.html_url });
  /** Up to `pages` pages of a list, following `rel="next"` on GitHub's own origin only (the token is a header). */
  async function list<T>(token: string, first: string, pages: number): Promise<T[]> {
    const out: T[] = [];
    let url: string | null = first;
    for (let page = 0; url && page < pages; page++) {
      const res: Response = await call(token, 'GET', url);
      if (!res.ok) throw writeFailure(res);
      out.push(...((await res.json()) as T[]));
      const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null;
      url = next && new URL(next, API).origin === API ? next : null;
    }
    return out;
  }

  return {
    async branchSha(token, repo, branch) {
      const res = await call(token, 'GET', `/repos/${repo}/git/ref/heads/${enc(branch)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw writeFailure(res);
      return ((await res.json()) as { object: { sha: string } }).object.sha;
    },
    async createBranch(token, repo, branch, fromSha) {
      const res = await call(token, 'POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: fromSha });
      if (res.ok) return 'created';
      if (res.status === 422 && /already exists/i.test(await res.clone().text().catch(() => ''))) return 'exists';
      throw writeFailure(res);
    },
    async deleteBranch(token, repo, branch) {
      const res = await call(token, 'DELETE', `/repos/${repo}/git/refs/heads/${enc(branch)}`);
      if (res.ok) return 'deleted';
      if (res.status === 404 || (res.status === 422 && /does not exist/i.test(await res.clone().text().catch(() => '')))) return 'gone';
      throw writeFailure(res);
    },
    async openPull(token, repo, i) {
      const res = await call(token, 'POST', `/repos/${repo}/pulls`, i);
      if (!res.ok) throw writeFailure(res);
      return toInfo((await res.json()) as { number: number; html_url: string });
    },
    async findOpenPull(token, repo, head, base) {
      const owner = repo.split('/')[0];
      const res = await call(token, 'GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${head}`)}&base=${encodeURIComponent(base)}&per_page=1`);
      if (!res.ok) throw writeFailure(res);
      const list = (await res.json()) as Array<{ number: number; html_url: string }>;
      return list[0] ? toInfo(list[0]) : null;
    },
    async closePull(token, repo, n) {
      const res = await call(token, 'PATCH', `/repos/${repo}/pulls/${n}`, { state: 'closed' });
      if (!res.ok) throw writeFailure(res);
    },
    async pull(token, repo, n) {
      const res = await call(token, 'GET', `/repos/${repo}/pulls/${n}`);
      if (!res.ok) throw writeFailure(res);
      const p = (await res.json()) as { mergeable: boolean | null; mergeable_state: string; head: { sha: string; ref: string; repo: { full_name: string } | null }; base: { ref: string } };
      return { mergeable: p.mergeable, mergeable_state: p.mergeable_state, head_sha: p.head.sha, head_ref: p.head.ref, head_repo: p.head.repo?.full_name ?? null, base_ref: p.base.ref };
    },
    async compare(token, repo, base, head) {
      const res = await call(token, 'GET', `/repos/${repo}/compare/${enc(base)}...${enc(head)}?per_page=1`);
      if (!res.ok) throw writeFailure(res);
      const c = (await res.json()) as { ahead_by: number; behind_by: number };
      return { ahead_by: c.ahead_by, behind_by: c.behind_by };
    },
    async files(token, repo, n) {
      const paths: string[] = [];
      let url: string | null = `/repos/${repo}/pulls/${n}/files?per_page=${PER_PAGE}`;
      for (let page = 0; url && page < FILES_CAP / PER_PAGE; page++) {
        const res: Response = await call(token, 'GET', url);
        if (!res.ok) throw writeFailure(res);
        for (const f of (await res.json()) as Array<{ filename: string }>) paths.push(f.filename);
        const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null;
        // Never send the bearer token to another origin: stop and report the list as incomplete.
        if (next && new URL(next, API).origin !== API) return { paths, complete: false };
        url = next;
      }
      return { paths, complete: url === null && paths.length < FILES_CAP };
    },
    async merge(token, repo, n, i) {
      const res = await call(token, 'PUT', `/repos/${repo}/pulls/${n}/merge`, { sha: i.sha, commit_title: i.title, merge_method: i.method });
      if (res.status === 409) return { merged: false, sha: null };
      if (!res.ok) throw writeFailure(res);
      const body = (await res.json()) as { merged?: boolean; sha?: string };
      return { merged: body.merged !== false, sha: body.sha ?? null };
    },
    async updateBranch(token, repo, n, expectedHeadSha) {
      const res = await call(token, 'PUT', `/repos/${repo}/pulls/${n}/update-branch`, { expected_head_sha: expectedHeadSha });
      if (res.status === 422) return false;
      if (!res.ok) throw writeFailure(res);
      return true;
    },
    async openPulls(token, repo) {
      const pulls = await list<{ number: number; html_url: string; title: string; head: { ref: string } }>(token, `/repos/${repo}/pulls?state=open&per_page=${PER_PAGE}`, OPEN_LIST_PAGES);
      return pulls.map((p) => ({ ...toInfo(p), title: p.title, head_ref: p.head.ref }));
    },
    async branchNames(token, repo) {
      return (await list<{ name: string }>(token, `/repos/${repo}/branches?per_page=${PER_PAGE}`, OPEN_LIST_PAGES)).map((b) => b.name);
    },
    async mergeRules(token, repo, branch) {
      // rulesets: the active rules that apply to the branch (readable with read access)
      const rules = await list<{ type: string }>(token, `/repos/${repo}/rules/branches/${enc(branch)}?per_page=${PER_PAGE}`, OPEN_LIST_PAGES);
      if (rules.some((r) => BLOCKING_RULES.has(r.type))) return 'rules';
      // classic protection: the branch says whether it has one; its details need admin, so a 403 throws
      const b = await call(token, 'GET', `/repos/${repo}/branches/${enc(branch)}`);
      if (!b.ok) throw writeFailure(b);
      if (!((await b.json()) as { protected?: boolean }).protected) return 'none';
      const res = await call(token, 'GET', `/repos/${repo}/branches/${enc(branch)}/protection`);
      // "Branch not protected": the flag came from a ruleset alone, already read above. Any other 404 may be a
      // token that cannot see the protection: it throws below, and the caller assumes a rule.
      if (res.status === 404 && /branch not protected/i.test(await res.clone().text().catch(() => ''))) return 'none';
      if (!res.ok) throw writeFailure(res);
      const p = (await res.json()) as { required_status_checks?: unknown; required_pull_request_reviews?: unknown; required_conversation_resolution?: { enabled?: boolean } };
      return p.required_status_checks || p.required_pull_request_reviews || p.required_conversation_resolution?.enabled ? 'rules' : 'none';
    },
    async headChecks(token, repo, sha) {
      const checks = await call(token, 'GET', `/repos/${repo}/commits/${encodeURIComponent(sha)}/check-runs?per_page=1`);
      if (!checks.ok) throw writeFailure(checks);
      const statuses = await call(token, 'GET', `/repos/${repo}/commits/${encodeURIComponent(sha)}/status?per_page=1`);
      if (!statuses.ok) throw writeFailure(statuses);
      return (((await checks.json()) as { total_count?: number }).total_count ?? 0) + (((await statuses.json()) as { total_count?: number }).total_count ?? 0);
    },
  };
}
