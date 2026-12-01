import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { createTicketAgent } from '../../src/pipeline/tickets.js';
import type { GitHubClient, GitHubIssueRef } from '../../src/integrations/github.js';

function fakeGitHub(existing: GitHubIssueRef[] = []) {
  const created: Array<{ title: string; body: string; labels: string[]; assignees: string[] }> = [];
  const comments: Array<{ number: number; body: string }> = [];
  const searches: string[] = [];
  const github: GitHubClient = {
    repo: 'acme/app',
    async searchIssues(q) {
      searches.push(q);
      return existing;
    },
    async createIssue(i) {
      created.push(i);
      return { number: 50 + created.length, url: `https://github.com/acme/app/issues/${50 + created.length}` };
    },
    async commentIssue(number, body) {
      comments.push({ number, body });
      return { url: `https://github.com/acme/app/issues/${number}#c` };
    },
    async labels() {
      return ['auth', 'backend'];
    },
  };
  return { github, created, comments, searches };
}

const item = { text: 'Dev will build the Redis session store by Friday', owner: 'Dev', segmentIds: ['s3', 's4'] };
const context = {
  meetingTitle: 'Auth service planning',
  meetingDate: '2026-11-12',
  dashboardUrl: 'https://ct.example/?meeting=m1',
  lines: [
    { id: 's3', speaker: 'Priya', text: "who's building the session store" },
    { id: 's4', speaker: 'Dev', text: "I'll write the session store, done by friday" },
  ],
};

describe('the ticket agent', () => {
  it('searches for a duplicate, then files a new issue with the meeting as evidence', async () => {
    const gh = fakeGitHub();
    const llm = new FakeLlm().reply(
      'ticket',
      { action: 'search_issues', query: 'session store' },
      { action: 'create_issue', title: 'Build the Redis session store', body: 'Sessions move to Redis with a one-hour expiry.', labels: ['backend', 'made-up'] },
    );
    const agent = createTicketAgent({ llm, github: gh.github, assignees: { Dev: 'devk' } });

    const r = await agent.file(item, context);

    expect(r).toMatchObject({ action: 'created', number: 51, decidedBy: 'llm', steps: 2 });
    expect(gh.searches).toEqual(['session store']);
    const issue = gh.created[0]!;
    expect(issue.title).toBe('Build the Redis session store');
    // Labels are the repo's own; the model cannot invent one.
    expect(issue.labels).toEqual(['backend']);
    expect(issue.assignees).toEqual(['devk']);
    // The evidence is written by the code, not left to the model.
    expect(issue.body).toContain('Sessions move to Redis');
    expect(issue.body).toContain('Auth service planning');
    expect(issue.body).toContain("> **Dev:** I'll write the session store, done by friday");
    expect(issue.body).toContain('https://ct.example/?meeting=m1');
  });

  it('comments on the issue that already exists instead of opening a duplicate', async () => {
    const gh = fakeGitHub([{ number: 7, title: 'Session store in Redis', url: 'u', body: 'Build it' }]);
    const llm = new FakeLlm().reply(
      'ticket',
      { action: 'search_issues', query: 'session store' },
      { action: 'comment_issue', number: 7, body: 'Discussed again: Dev owns it, due Friday.' },
    );
    const r = await createTicketAgent({ llm, github: gh.github }).file(item, context);

    expect(r).toMatchObject({ action: 'commented', number: 7 });
    expect(gh.created).toHaveLength(0);
    expect(gh.comments[0]!.body).toContain('Dev owns it');
    expect(gh.comments[0]!.body).toContain('Auth service planning');
  });

  it('will not create before it has searched', async () => {
    const gh = fakeGitHub();
    const llm = new FakeLlm().reply(
      'ticket',
      { action: 'create_issue', title: 'Too eager', body: 'x', labels: [] },
      { action: 'search_issues', query: 'session store' },
      { action: 'create_issue', title: 'Build the session store', body: 'x', labels: [] },
    );
    const r = await createTicketAgent({ llm, github: gh.github }).file(item, context);
    expect(gh.created.map((c) => c.title)).toEqual(['Build the session store']);
    expect(r.steps).toBe(3);
    expect(llm.calls[1]!.messages.at(-1)!.content).toMatch(/search .*first/i);
  });

  it('refuses to comment on an issue its search never found', async () => {
    const gh = fakeGitHub([{ number: 7, title: 'Session store', url: 'u', body: '' }]);
    const llm = new FakeLlm().reply(
      'ticket',
      { action: 'search_issues', query: 'session' },
      { action: 'comment_issue', number: 99, body: 'x' },
      { action: 'comment_issue', number: 7, body: 'Again.' },
    );
    const r = await createTicketAgent({ llm, github: gh.github }).file(item, context);
    expect(gh.comments.map((c) => c.number)).toEqual([7]);
    expect(r.number).toBe(7);
  });

  it('lets the model say an item is not work', async () => {
    const gh = fakeGitHub();
    const llm = new FakeLlm().reply('ticket', { action: 'search_issues', query: 'x' }, { action: 'skip', reason: 'Just a reminder to think, not a task.' });
    const r = await createTicketAgent({ llm, github: gh.github }).file(item, context);
    expect(r).toMatchObject({ action: 'skipped', reason: 'Just a reminder to think, not a task.' });
    expect(gh.created).toHaveLength(0);
  });

  it('files it anyway when the model runs out of steps, so a request is never silently dropped', async () => {
    const gh = fakeGitHub();
    const llm = new FakeLlm().reply(
      'ticket',
      ...Array.from({ length: 4 }, () => ({ action: 'search_issues', query: 'again' })),
    );
    const r = await createTicketAgent({ llm, github: gh.github, maxSteps: 4 }).file(item, context);
    expect(r).toMatchObject({ action: 'created', decidedBy: 'fallback' });
    expect(gh.created[0]!.title).toBe(item.text);
  });

  it('works with no model: a title search, then a plain issue', async () => {
    const gh = fakeGitHub();
    const r = await createTicketAgent({ llm: null, github: gh.github }).file(item, context);
    expect(r).toMatchObject({ action: 'created', decidedBy: 'fallback' });
    expect(gh.searches).toHaveLength(1);
    expect(gh.created[0]!.body).toContain("> **Dev:** I'll write the session store, done by friday");
  });

  it('comments on an issue this meeting already filed for the same work, without asking the model (CT-07)', async () => {
    // GitHub's search lags behind a create by minutes: the meeting's own list is the truth.
    const gh = fakeGitHub();
    const llm = new FakeLlm();
    const r = await createTicketAgent({ llm, github: gh.github }).file(
      { text: 'The Razorpay webhook returning a 502 on staging', owner: 'Kabir', segmentIds: ['s3'] },
      { ...context, filedInMeeting: [{ number: 51, text: 'Razorpay webhook returns 502 on staging' }] },
    );
    expect(r).toMatchObject({ action: 'commented', number: 51 });
    expect(gh.created).toHaveLength(0);
    expect(llm.calls).toHaveLength(0);
  });

  it('shows the model what this meeting already filed, and lets it comment on one of those', async () => {
    const gh = fakeGitHub();
    const llm = new FakeLlm().reply(
      'ticket',
      { action: 'search_issues', query: 'token' },
      { action: 'comment_issue', number: 51, body: 'Same work.' },
    );
    const r = await createTicketAgent({ llm, github: gh.github }).file(item, {
      ...context,
      filedInMeeting: [{ number: 51, text: 'Login bug: users logged out after five minutes' }],
    });
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('#51 Login bug');
    expect(r).toMatchObject({ action: 'commented', number: 51 });
  });

  it('without a model, an exact title match becomes a comment', async () => {
    const gh = fakeGitHub([{ number: 3, title: item.text, url: 'u', body: '' }]);
    const r = await createTicketAgent({ llm: null, github: gh.github }).file(item, context);
    expect(r).toMatchObject({ action: 'commented', number: 3 });
  });
});
