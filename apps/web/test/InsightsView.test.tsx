import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InsightsView } from '../src/views/InsightsView.js';
import { WeeklyBars } from '../src/analytics/charts.js';
import type { TeamAnalytics } from '../src/analytics/api.js';

const ORG = '3f8a1c2e-0000-4000-8000-0000000000aa';

const data: TeamAnalytics = {
  days: 30,
  from: '2026-10-23',
  to: '2026-11-22',
  totals: { meetings: 2, minutes: 90, decisions: 4, conflicts: 1, actionItems: { total: 8, open: 3, done: 5, overdue: 2 } },
  completionRate: 5 / 8,
  byWeek: [
    { weekStart: '2026-11-02', meetings: 0, decisions: 0, conflicts: 0 },
    { weekStart: '2026-11-09', meetings: 1, decisions: 1, conflicts: 0 },
    { weekStart: '2026-11-16', meetings: 3, decisions: 7, conflicts: 1 },
  ],
  byType: [
    { type: 'incident', meetings: 1 },
    { type: 'standup', meetings: 1 },
  ],
  speakers: [
    { speaker: 'Priya', words: 600, share: 0.6, meetings: 2 },
    { speaker: 'Sam', words: 400, share: 0.4, meetings: 1 },
  ],
  topics: [{ type: 'SERVICE_NAME', value: 'payments-api', meetings: 2 }],
  meetings: [
    { id: 'm1', title: 'Retention planning', type: 'planning', startedAt: '2026-11-16T10:00:00.000Z', minutes: 45, speakers: 2, decisions: 2, actionItems: 3, conflicts: 1, topSpeakerShare: 0.6 },
    { id: 'm2', title: 'Daily sync', type: 'standup', startedAt: '2026-11-17T09:00:00.000Z', minutes: 45, speakers: 1, decisions: 2, actionItems: 5, conflicts: 0, topSpeakerShare: null },
  ],
};

const respond = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubGlobal('fetch', vi.fn(respond(data)));
});

describe('InsightsView', () => {
  it('renders the six tiles with their values', async () => {
    render(<InsightsView apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByRole('heading', { name: 'Team insights' })).toBeInTheDocument();
    const tile = (label: string): HTMLElement => screen.getAllByText(label)[0]!.parentElement as HTMLElement;
    expect(tile('Meetings')).toHaveTextContent('2');
    expect(tile('Hours met')).toHaveTextContent('1.5');
    expect(tile('Decisions')).toHaveTextContent('4');
    expect(tile('Action items done')).toHaveTextContent('5 of 8');
    expect(tile('Action items done')).toHaveTextContent('63% completed');
    expect(tile('Overdue')).toHaveTextContent('2');
    expect(tile('Conflicts caught')).toHaveTextContent('1');
    expect(tile('Conflicts caught')).toHaveTextContent('with earlier decisions or documents');
  });

  it('exposes the weekly chart and the speaker shares', async () => {
    render(<InsightsView apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByLabelText('Week of 16 Nov: 3 meetings, 7 decisions, 1 conflict')).toBeInTheDocument();
    expect(screen.getByLabelText('Week of 9 Nov: 1 meeting, 1 decision, 0 conflicts')).toBeInTheDocument();
    expect(screen.getByText('Priya: 60%')).toBeInTheDocument();
    expect(screen.getByText('Share of the words spoken in the transcript, not time.')).toBeInTheDocument();
    expect(screen.getByText('payments-api')).toBeInTheDocument();
    expect(screen.getByText('service')).toBeInTheDocument();
    expect(screen.getByText('Incident: 1')).toBeInTheDocument();
  });

  it('links each meeting in the table to its room', async () => {
    render(<InsightsView apiUrl="http://api" orgId={ORG} />);
    const link = await screen.findByRole('link', { name: 'Retention planning' });
    expect(link.getAttribute('href')).toContain('meeting=m1');
    const row = link.closest('tr') as HTMLElement;
    expect(within(row).getByText('16 Nov')).toBeInTheDocument();
    expect(within(row).getByText('60%')).toBeInTheDocument();
    expect(within(screen.getByRole('link', { name: 'Daily sync' }).closest('tr') as HTMLElement).getByText('—')).toBeInTheDocument();
  });

  it('refetches for another window and marks it pressed', async () => {
    render(<InsightsView apiUrl="http://api" orgId={ORG} />);
    const group = await screen.findByRole('group', { name: 'Time window' });
    expect(within(group).getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(group).getByRole('button', { name: '7 days' }));
    expect(within(group).getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
    const urls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('days=7') && u.includes(`orgId=${ORG}`))).toBe(true);
  });

  it('says so when there are no meetings', async () => {
    vi.stubGlobal('fetch', vi.fn(respond({ ...data, totals: { ...data.totals, meetings: 0 }, meetings: [] })));
    render(<InsightsView apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByText('No meetings in the last 30 days.')).toBeInTheDocument();
    expect(screen.queryByText('Hours met')).not.toBeInTheDocument();
  });

  it('shows an error and retries', async () => {
    const f = vi.fn(respond({}, 500));
    vi.stubGlobal('fetch', f);
    render(<InsightsView apiUrl="http://api" orgId={ORG} />);
    expect(await screen.findByText('Could not load insights.')).toBeInTheDocument();
    f.mockImplementation(respond(data));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Meetings per week' })).toBeInTheDocument();
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe('WeeklyBars', () => {
  const week = (weekStart: string, meetings: number) => ({ weekStart, meetings, decisions: 0, conflicts: 0 });

  it('labels every other week when there are more than eight', () => {
    // Ten distinct dates in January: 1, 3, 5 … 19 Jan.
    const weeks = Array.from({ length: 10 }, (_, i) => week(`2026-01-${String(1 + i * 2).padStart(2, '0')}`, i));
    render(<WeeklyBars weeks={weeks} />);
    // Every other label is left out; the sr-only table still names every week.
    expect(screen.getAllByText('3 Jan')).toHaveLength(1);
    expect(screen.getAllByText('1 Jan')).toHaveLength(2);
  });

  it('keeps a focusable stub for an empty week', () => {
    render(<WeeklyBars weeks={[week('2026-11-16', 0)]} />);
    expect(screen.getByLabelText('Week of 16 Nov: 0 meetings, 0 decisions, 0 conflicts')).toHaveStyle({ height: '2px' });
  });
});
