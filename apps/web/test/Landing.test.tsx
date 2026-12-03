import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const MEETINGS = [
  {
    id: 'm-1',
    title: 'Auth service planning',
    type: 'planning' as const,
    createdAt: '2026-10-16T09:00:00.000Z',
    closedAt: '2026-10-16T09:30:00.000Z',
    summary: 'Sessions live in Redis.',
    decisions: 2,
    actionItems: 1,
    conflicts: 1,
    speakers: ['Priya', 'Dev Kumar'],
  },
  {
    id: 'm-2',
    title: 'Wednesday standup',
    type: 'standup' as const,
    createdAt: '2026-10-17T09:00:00.000Z',
    closedAt: null,
    summary: null,
  },
];

vi.mock('../src/api.js', async (actual) => ({
  ...(await actual<typeof import('../src/api.js')>()),
  fetchOpenItems: vi.fn(async () => [
    {
      id: 'a-1',
      text: 'Move sessions to Redis',
      owner: 'Priya',
      meetingId: 'm-1',
      meetingTitle: 'Auth service planning',
      createdAt: '2026-10-16T09:20:00.000Z',
    },
  ]),
  fetchDocuments: vi.fn(async () => [
    {
      id: 'd-1',
      filename: 'data-policy.md',
      mime: 'text/markdown',
      bytes: 1800,
      pages: null,
      passages: 4,
      uploadedAt: '2026-10-15T09:00:00.000Z',
    },
  ]),
}));

const { Landing } = await import('../src/Landing.js');

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, '', '/');
});

describe('Landing', () => {
  it('says what ClauseTrace does and how to start, before anything else', () => {
    render(<Landing apiUrl="http://api.test" orgId={null} meetings={null} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      "Your team's memory, in the meeting.",
    );
    expect(screen.getByText(/\/clausetrace join/)).toBeInTheDocument();
  });

  it('lists the team’s recent meetings, each a link to its room', () => {
    render(<Landing apiUrl="http://api.test" orgId="o-1" meetings={MEETINGS} />);
    const link = screen.getByRole('link', { name: /auth service planning/i });
    expect(link).toHaveAttribute('href', '/?meeting=m-1');
    expect(link).toHaveTextContent('Planning');
    expect(link).toHaveTextContent('Sessions live in Redis.');
    expect(screen.getByRole('link', { name: /wednesday standup/i })).toHaveTextContent('live now');
  });

  it('says what each meeting amounted to, and flags its conflicts', () => {
    render(<Landing apiUrl="http://api.test" orgId="o-1" meetings={MEETINGS} />);
    const [counts] = screen.getAllByTestId('meeting-counts');
    expect(counts).toHaveTextContent('2 decisions');
    expect(counts).toHaveTextContent('1 action item');
    expect(counts).toHaveTextContent('1 conflict');
    // A meeting from an api without counts simply shows none.
    expect(screen.getAllByTestId('meeting-counts')).toHaveLength(1);
  });

  it('shows who spoke in each meeting as faces', () => {
    render(<Landing apiUrl="http://api.test" orgId="o-1" meetings={MEETINGS} />);
    const faces = screen.getByLabelText('Spoke: Priya, Dev Kumar');
    expect(faces).toHaveTextContent('PDK');
  });

  it('shows what earlier meetings left open, across the team', async () => {
    render(<Landing apiUrl="http://api.test" orgId="o-1" meetings={MEETINGS} />);
    expect(await screen.findByText('Move sessions to Redis')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /mark done: move sessions to redis/i })).toBeInTheDocument();
  });

  it('offers documents and the graph to a team', async () => {
    render(<Landing apiUrl="http://api.test" orgId="o-1" meetings={[]} />);
    // Listed under Documents, and offered as a pick in the join form.
    await waitFor(() => expect(screen.getAllByText('data-policy.md').length).toBe(2));
    expect(screen.getByRole('link', { name: /manage/i })).toHaveAttribute('href', '/?view=documents');
    expect(screen.getByRole('link', { name: /memory as a graph/i })).toHaveAttribute('href', '/?graph=1');
  });

  it('keeps the team in every link it hands out', () => {
    window.history.pushState({}, '', '/?org=o-1');
    render(<Landing apiUrl="http://api.test" orgId="o-1" meetings={MEETINGS} />);
    expect(screen.getByRole('link', { name: /auth service planning/i })).toHaveAttribute(
      'href',
      '/?org=o-1&meeting=m-1',
    );
  });
});
