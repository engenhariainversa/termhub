import type { ConnectionInfo, ExternalTicket, SourceProblem, TicketProvider } from './types.js';
import { collectPages } from './paginate.js';

const API = 'https://api.github.com';

async function gh<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'termhub', 'content-type': 'application/json' },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

/** Most labels of a filter looked up one by one before a source is saved. */
const LABELS_CHECKED_MAX = 10;

/** Whether a GitHub resource exists for this token: false on 404, throws on any other error. */
async function ghExists(token: string, path: string): Promise<boolean> {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'termhub' } });
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`GitHub ${res.status}`);
  return true;
}

type Issue = { number: number; title: string; body: string | null; html_url: string; state: string; updated_at: string; pull_request?: unknown; labels: { name: string }[]; assignee: { login: string } | null };

function toTicket(owner: string, repo: string, i: Issue): ExternalTicket {
  return {
    sync_key: `github:${owner}/${repo}#${i.number}`,
    provider: 'github',
    provider_id: String(i.number),
    key: `${owner}/${repo}#${i.number}`,
    title: i.title,
    description: i.body,
    url: i.html_url,
    state: i.state,
    // the list only brings open issues; a closed one comes from getTicket
    status: i.state === 'closed' ? 'done' : i.assignee ? 'doing' : 'backlog',
    updatedAt: i.updated_at,
    meta: { labels: i.labels.map((l) => l.name), assignee: i.assignee?.login ?? null },
  };
}

export const github: TicketProvider = {
  provider: 'github',

  async testConnection(secret) {
    try {
      const me = await gh<{ login: string }>(secret, '/user');
      const repos = await gh<{ full_name: string }[]>(secret, '/user/repos?per_page=100&sort=pushed');
      return { ok: true, account: me.login, options: { repos: repos.map((r) => ({ id: r.full_name, name: r.full_name })) } };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },

  async listTickets(secret, _config, source) {
    const [owner, repo] = source.scope.split('/');
    if (!owner || !repo) throw new Error('scope do GitHub deve ser owner/repo');
    const labels = source.filter ? `&labels=${encodeURIComponent(source.filter)}` : '';
    const { items, truncated } = await collectPages<Issue, number>(async (page) => {
      const p = page ?? 1;
      const raw = await gh<Issue[]>(secret, `/repos/${owner}/${repo}/issues?state=open&per_page=100&page=${p}${labels}`);
      return { items: raw.filter((i) => !i.pull_request), next: raw.length === 100 ? p + 1 : null };
    });
    return {
      truncated,
      tickets: items.map((i) => toTicket(owner, repo, i)),
    };
  },

  /**
   * TER-1307: the repository is readable with this login, and each label of the filter (comma-separated, all
   * required, as GitHub reads `labels=`) exists there; a label GitHub does not know would list nothing.
   */
  async validateSource(secret, _config, source): Promise<SourceProblem | null> {
    const [owner, repo] = source.scope.split('/');
    if (!owner || !repo) return { kind: 'scope_not_found' };
    const root = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    if (!(await ghExists(secret, root))) return { kind: 'scope_not_found' };
    const labels = source.filter ? source.filter.split(',').map((l) => l.trim()).filter(Boolean).slice(0, LABELS_CHECKED_MAX) : [];
    const unknown: string[] = [];
    for (const label of labels) if (!(await ghExists(secret, `${root}/labels/${encodeURIComponent(label)}`))) unknown.push(label);
    if (unknown.length === 0) return null;
    const available = (await gh<{ name: string }[]>(secret, `${root}/labels?per_page=100`)).map((l) => l.name);
    return { kind: 'unknown_names', unknown, available };
  },

  async getTicket(secret, _config, ticket) {
    const [owner, repo] = ticket.scope.split('/');
    if (!owner || !repo) throw new Error('scope do GitHub deve ser owner/repo');
    return toTicket(owner, repo, await gh<Issue>(secret, `/repos/${owner}/${repo}/issues/${encodeURIComponent(ticket.provider_id)}`));
  },

  async updateStatus(secret, _config, ticket, status) {
    const [owner, repo] = ticket.scope.split('/');
    const state = status === 'done' ? 'closed' : 'open';
    await gh(secret, `/repos/${owner}/${repo}/issues/${ticket.provider_id}`, { method: 'PATCH', body: JSON.stringify({ state }) });
    return state;
  },
};
