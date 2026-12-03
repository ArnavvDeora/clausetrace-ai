// apps/web/test/GlossaryPanel.test.tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GlossaryPanel } from '../src/components/GlossaryPanel.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';
const t = (over: Record<string, unknown>) => ({ id: 'x', term: 'X', soundsLike: [], status: 'suggested', source: 'document', uses: 1, updatedAt: '2026-12-03T10:00:00Z', ...over });
const glossary = (over: Record<string, unknown> = {}) => ({
  suggested: [t({ id: 's1', term: 'Razor Pay', uses: 3 })],
  accepted: [t({ id: 'a1', term: 'Nginx', status: 'accepted', soundsLike: ['engine x'], sent: true })],
  cap: { terms: 50, tokens: 300 },
  ...over,
});

function mockFetch(body: unknown = glossary(), opts: { writes?: number; reads?: number } = {}) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (init?.method === 'PATCH' || init?.method === 'POST') {
      return new Response(JSON.stringify(opts.writes === 200 || opts.writes === undefined ? { term: t({}) } : { error: 'duplicate', message: 'That term is already in the glossary.' }), { status: opts.writes ?? 200 });
    }
    if (opts.reads !== undefined && opts.reads !== 200) return new Response('{}', { status: opts.reads });
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  return calls;
}
const sent = (calls: Array<{ url: string; init?: RequestInit }>, method: string) =>
  calls.filter((c) => c.init?.method === method).map((c) => ({ url: c.url, body: JSON.parse(String(c.init!.body)) }));

beforeEach(() => vi.unstubAllGlobals());

describe('GlossaryPanel', () => {
  it('lists suggested and accepted terms with their spellings', async () => {
    mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByText('Razor Pay')).toBeInTheDocument();
    expect(screen.getByText('Nginx')).toBeInTheDocument();
    expect(screen.getByText(/engine x/)).toBeInTheDocument();
  });

  it('accepts a suggestion as it is, or edited', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    const row = (await screen.findByText('Razor Pay')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: /^accept$/i }));
    await userEvent.click(within(row).getByRole('button', { name: /edit/i }));
    const input = within(row).getByLabelText(/term/i);
    await userEvent.clear(input);
    await userEvent.type(input, 'Razorpay');
    await userEvent.click(within(row).getByRole('button', { name: /accept edited/i }));
    expect(sent(calls, 'PATCH')).toEqual([
      { url: `http://api/api/glossary/s1?orgId=${ORG}`, body: { status: 'accepted' } },
      { url: `http://api/api/glossary/s1?orgId=${ORG}`, body: { term: 'Razorpay', status: 'accepted' } },
    ]);
  });

  it('dismisses a suggestion and removes an accepted term', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.click(await screen.findByRole('button', { name: /dismiss razor pay/i }));
    await userEvent.click(screen.getByRole('button', { name: /remove nginx/i }));
    expect(sent(calls, 'PATCH').map((c) => c.body)).toEqual([{ status: 'dismissed' }, { status: 'dismissed' }]);
  });

  it('edits an accepted term’s sounds-like spellings', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    const row = (await screen.findByText('Nginx')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: /edit/i }));
    const spellings = within(row).getByLabelText(/sounds like/i);
    await userEvent.clear(spellings);
    await userEvent.type(spellings, 'engine x, n jinx');
    await userEvent.click(within(row).getByRole('button', { name: /save/i }));
    expect(sent(calls, 'PATCH')[0]!.body).toEqual({ term: 'Nginx', soundsLike: ['engine x', 'n jinx'] });
  });

  it('adds a term by hand', async () => {
    const calls = mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.type(await screen.findByLabelText(/^new term$/i), 'Sentry');
    await userEvent.type(screen.getByLabelText(/new term sounds like/i), 'century');
    await userEvent.click(screen.getByRole('button', { name: /add term/i }));
    expect(sent(calls, 'POST')).toEqual([{ url: `http://api/api/glossary?orgId=${ORG}`, body: { term: 'Sentry', soundsLike: ['century'] } }]);
  });

  it('says which terms are not sent over the cap', async () => {
    mockFetch(glossary({ accepted: [t({ id: 'a9', term: 'Rarely Said', status: 'accepted', sent: false })] }));
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByRole('note')).toHaveTextContent('Not sent to live transcription: Rarely Said');
    expect(screen.getByRole('note')).toHaveTextContent('50 most-used terms');
    expect(screen.getByRole('note')).toHaveTextContent('still repaired in your transcripts');
    expect(screen.getByRole('note')).not.toHaveTextContent(/spelled in the notes/);
  });

  it('always states the cap, even below it, without a not-sent list', async () => {
    mockFetch();
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    const note = await screen.findByRole('note');
    expect(note).toHaveTextContent('Live transcription takes the 50 most-used terms');
    expect(note).not.toHaveTextContent('Not sent');
  });

  it('shows an error, not an empty glossary, when the glossary cannot be read', async () => {
    mockFetch(glossary(), { reads: 500 });
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the glossary');
    expect(screen.queryByText('No accepted terms yet.')).not.toBeInTheDocument();
    expect(screen.queryByText(/No suggestions/)).not.toBeInTheDocument();
  });

  it('keeps what was typed in the add form when the write fails', async () => {
    mockFetch(glossary(), { writes: 409 });
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    await userEvent.type(await screen.findByLabelText(/^new term$/i), 'Sentry');
    await userEvent.type(screen.getByLabelText(/new term sounds like/i), 'century');
    await userEvent.click(screen.getByRole('button', { name: /add term/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already in the glossary');
    expect(screen.getByLabelText(/^new term$/i)).toHaveValue('Sentry');
    expect(screen.getByLabelText(/new term sounds like/i)).toHaveValue('century');
  });

  it('stays in edit mode when a save fails, and will not save an empty term', async () => {
    const calls = mockFetch(glossary(), { writes: 409 });
    render(<GlossaryPanel apiUrl="http://api" orgId={ORG} />);
    const row = (await screen.findByText('Nginx')).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: /edit/i }));
    await userEvent.click(within(row).getByRole('button', { name: /save/i }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(within(row).getByLabelText(/sounds like/i)).toBeInTheDocument();
    const term = within(row).getByLabelText(/^term$/i);
    await userEvent.clear(term);
    await userEvent.click(within(row).getByRole('button', { name: /save/i }));
    expect(sent(calls, 'PATCH')).toHaveLength(1);
    expect(within(row).getByLabelText(/^term$/i)).toBeInTheDocument();
  });
});
