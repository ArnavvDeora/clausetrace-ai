import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../src/api.js', async (actual) => ({
  ...(await actual<typeof import('../src/api.js')>()),
  fetchMeetings: vi.fn(async () => [
    {
      id: 'm-1',
      title: 'Auth service planning',
      type: 'planning',
      createdAt: '2026-10-16T09:00:00.000Z',
      closedAt: '2026-10-16T09:30:00.000Z',
      summary: 'Sessions live in Redis.',
    },
    {
      id: 'm-2',
      title: 'Wednesday standup',
      type: 'standup',
      createdAt: '2026-10-17T09:00:00.000Z',
      closedAt: null,
      summary: null,
    },
  ]),
}));

const { Landing } = await import('../src/Landing.js');

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Landing', () => {
  it('says what ClauseTrace does and how to start, before anything else', () => {
    render(<Landing apiUrl="http://api.test" orgId={null} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      "Your team's memory, in the meeting.",
    );
    expect(screen.getByText(/\/clausetrace join/)).toBeInTheDocument();
  });

  it('lists the team’s recent meetings, each a link to its room', async () => {
    render(<Landing apiUrl="http://api.test" orgId="o-1" />);
    const link = await screen.findByRole('link', { name: /auth service planning/i });
    expect(link).toHaveAttribute('href', '/?meeting=m-1');
    expect(link).toHaveTextContent('Planning');
    expect(link).toHaveTextContent('Sessions live in Redis.');
    expect(screen.getByRole('link', { name: /wednesday standup/i })).toHaveTextContent('live now');
  });

  it('offers documents and the graph to a team', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    render(<Landing apiUrl="http://api.test" orgId="o-1" />);
    expect(await screen.findByLabelText(/upload a document/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /memory as a graph/i })).toHaveAttribute('href', '/?graph=1');
    vi.unstubAllGlobals();
  });
});
