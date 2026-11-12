import { describe, it, expect } from 'vitest';
import { createGitHubClient } from '../src/integrations/github.js';

function fake(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { calls, client: createGitHubClient({ token: 'tok', repo: 'acme/app', fetchImpl }) };
}

describe('the GitHub client', () => {
  it('searches only this repo’s open issues', async () => {
    const { calls, client } = fake([{ status: 200, body: { items: [{ number: 7, title: 'Session store', html_url: 'https://github.com/acme/app/issues/7', body: null }] } }]);
    expect(await client.searchIssues('session store')).toEqual([{ number: 7, title: 'Session store', url: 'https://github.com/acme/app/issues/7', body: '' }]);
    expect(decodeURIComponent(calls[0]!.url)).toContain('q=repo:acme/app is:issue is:open session store');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('files the issue without an assignee GitHub will not accept, rather than not at all', async () => {
    const { calls, client } = fake([
      { status: 422, body: { message: 'Validation Failed' } },
      { status: 201, body: { number: 12, html_url: 'https://github.com/acme/app/issues/12' } },
    ]);
    expect(await client.createIssue({ title: 't', body: 'b', labels: ['auth'], assignees: ['ghost'] })).toEqual({ number: 12, url: 'https://github.com/acme/app/issues/12' });
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ title: 't', body: 'b', labels: ['auth'] });
  });

  it('comments on an issue', async () => {
    const { calls, client } = fake([{ status: 201, body: { html_url: 'https://github.com/acme/app/issues/7#issuecomment-1' } }]);
    expect(await client.commentIssue(7, 'again')).toEqual({ url: 'https://github.com/acme/app/issues/7#issuecomment-1' });
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/app/issues/7/comments');
  });
});
