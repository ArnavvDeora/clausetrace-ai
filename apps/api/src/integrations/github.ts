/**
 * The four GitHub calls the ticket agent may make, and nothing else: a fine-grained
 * token scoped to one repository with Issues read/write is all it needs.
 */
export interface GitHubIssueRef {
  number: number;
  title: string;
  url: string;
  body: string;
}

export interface GitHubClient {
  readonly repo: string;
  searchIssues(query: string): Promise<GitHubIssueRef[]>;
  createIssue(issue: { title: string; body: string; labels: string[]; assignees: string[] }): Promise<{ number: number; url: string }>;
  commentIssue(number: number, body: string): Promise<{ url: string }>;
  labels(): Promise<string[]>;
}

export function createGitHubClient(opts: { token: string; repo: string; fetchImpl?: typeof fetch; baseUrl?: string }): GitHubClient {
  const base = opts.baseUrl ?? 'https://api.github.com';
  const fetchImpl = opts.fetchImpl ?? fetch;
  const call = async (path: string, init: RequestInit = {}): Promise<Response> =>
    fetchImpl(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${opts.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'clausetrace',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
  const fail = async (what: string, res: Response): Promise<never> => {
    throw new Error(`GitHub refused ${what} (${res.status}): ${(await res.text()).slice(0, 200)}`);
  };

  return {
    repo: opts.repo,
    async searchIssues(query) {
      const q = encodeURIComponent(`repo:${opts.repo} is:issue is:open ${query}`);
      const res = await call(`/search/issues?q=${q}&per_page=5`);
      if (!res.ok) return fail('the search', res);
      const body = (await res.json()) as { items: Array<{ number: number; title: string; html_url: string; body: string | null }> };
      return body.items.map((i) => ({ number: i.number, title: i.title, url: i.html_url, body: (i.body ?? '').slice(0, 500) }));
    },
    async createIssue({ title, body, labels, assignees }) {
      const post = (withAssignees: boolean) =>
        call(`/repos/${opts.repo}/issues`, {
          method: 'POST',
          body: JSON.stringify({ title, body, labels, ...(withAssignees && assignees.length > 0 ? { assignees } : {}) }),
        });
      let res = await post(true);
      // 422: usually an assignee who cannot be assigned here. The issue matters more.
      if (res.status === 422 && assignees.length > 0) res = await post(false);
      if (!res.ok) return fail('the new issue', res);
      const created = (await res.json()) as { number: number; html_url: string };
      return { number: created.number, url: created.html_url };
    },
    async commentIssue(number, body) {
      const res = await call(`/repos/${opts.repo}/issues/${number}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
      if (!res.ok) return fail('the comment', res);
      return { url: ((await res.json()) as { html_url: string }).html_url };
    },
    async labels() {
      const res = await call(`/repos/${opts.repo}/labels?per_page=100`);
      if (!res.ok) return [];
      return ((await res.json()) as Array<{ name: string }>).map((l) => l.name);
    },
  };
}
