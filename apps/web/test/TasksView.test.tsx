import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { Task } from '@clausetrace/shared';
import { TasksView, sortMine, today } from '../src/views/TasksView.js';
import { useSession } from '../src/session.js';
import { stubApi, json } from './stubApi.js';

vi.mock('../src/socket/tasks.js', () => ({ connectTaskSocket: () => () => undefined }));

const ORG = '11111111-1111-4111-8111-111111111111';
const base: Task = {
  id: '', title: '', assigneeUserId: 'me', assigneeName: 'Me', ownerText: null, dueDate: null, duePhrase: null,
  status: 'open', meetingId: null, meetingTitle: null, segmentIds: [], githubIssueNumber: null, githubIssueUrl: null,
  source: 'manual', notesText: null, editedByUser: false, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};
const t = (id: string, over: Partial<Task>): Task => ({ ...base, id: `3f8a1c2e-0000-4000-8000-0000000000${id}`, title: id, ...over });

beforeEach(() => {
  useSession.setState({ apiUrl: 'http://api', status: 'user', role: 'member', user: { id: 'me', email: 'me@x.y', name: 'Me' } as never, members: [] });
});

describe('sortMine', () => {
  it('puts overdue first, then by due date, undated after, done last', () => {
    const list = [
      t('10', { title: 'undated' }),
      t('11', { title: 'later', dueDate: '2026-12-20' }),
      t('12', { title: 'overdue', dueDate: '2026-11-01' }),
      t('13', { title: 'done', dueDate: '2026-10-01', status: 'done' }),
    ];
    expect(sortMine(list, '2026-12-03').map((x) => x.title)).toEqual(['overdue', 'later', 'undated', 'done']);
  });
});

describe('TasksView', () => {
  it('shows My tasks, marks overdue, and links a task to its meeting line', async () => {
    stubApi({
      'GET /api/tasks': () =>
        json([t('20', { title: 'Fix the 502', dueDate: '2020-01-01', meetingId: '3f8a1c2e-0000-4000-8000-000000000099', meetingTitle: 'Planning', segmentIds: ['s7'] })]),
      'GET /api/members': () => json([]),
    });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    const row = await screen.findByRole('listitem', { name: 'Fix the 502' });
    expect(within(row).getByText('Overdue')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Planning' })).toHaveAttribute('href', expect.stringContaining('meeting=3f8a1c2e-0000-4000-8000-000000000099'));
    expect(within(row).getByRole('link', { name: 'Planning' })).toHaveAttribute('href', expect.stringContaining('#line=s7'));
  });

  it('asks the api for my, unassigned and filtered team tasks', async () => {
    const spy = stubApi({ 'GET /api/tasks': () => json([]), 'GET /api/members': () => json([{ userId: 'u2', name: 'Mo', email: 'm@x.y', role: 'member', aliases: [] }]) });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('assignee=me'))).toBe(true));
    fireEvent.click(screen.getByRole('tab', { name: 'Unassigned' }));
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('assignee=none'))).toBe(true));
    fireEvent.click(screen.getByRole('tab', { name: 'Team tasks' }));
    fireEvent.change(await screen.findByLabelText('Filter by status'), { target: { value: 'done' } });
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('status=done'))).toBe(true));
    await screen.findByRole('option', { name: 'Mo' }); // members load asynchronously
    fireEvent.change(screen.getByLabelText('Filter by person'), { target: { value: 'u2' } });
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).includes('assignee=u2'))).toBe(true));
  });

  it('lets a Member add a manual task and disables it for a Viewer with a reason', async () => {
    const spy = stubApi({ 'GET /api/tasks': () => json([]), 'GET /api/members': () => json([]), 'POST /api/tasks': () => json(t('30', { title: 'Book the venue' }), 201) });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    fireEvent.change(screen.getByLabelText('New task'), { target: { value: 'Book the venue' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add task' }));
    await waitFor(() => expect(spy.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));

    useSession.setState({ role: 'viewer' });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    const add = screen.getAllByRole('button', { name: 'Add task' }).at(-1)!;
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', "Your role (Viewer) can't do this. Ask an Admin.");
  });
});

describe('Team tasks meeting filter', () => {
  it('keeps every meeting on offer after one is picked', async () => {
    const A = '3f8a1c2e-0000-4000-8000-0000000000a1';
    const B = '3f8a1c2e-0000-4000-8000-0000000000b2';
    const all = [t('40', { meetingId: A, meetingTitle: 'Alpha sync' }), t('41', { meetingId: B, meetingTitle: 'Beta review' })];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      if (u.pathname === '/api/tasks') return json(u.searchParams.get('meeting') === A ? [all[0]!] : all);
      return json([]);
    });
    render(<TasksView apiUrl="http://api" orgId={ORG} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Team tasks' }));
    await screen.findByRole('option', { name: 'Beta review' });
    fireEvent.change(screen.getByLabelText('Filter by meeting'), { target: { value: A } });
    await waitFor(() => expect(screen.queryByRole('listitem', { name: '41' })).not.toBeInTheDocument());
    expect(screen.getByRole('option', { name: 'Beta review' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Alpha sync' })).toBeInTheDocument();
  });
});

describe('today', () => {
  it('is the local calendar date, not the UTC one', () => {
    const was = process.env.TZ;
    process.env.TZ = 'Asia/Kolkata';
    try {
      // 00:30 on 3 Dec in India is still 2 Dec in UTC.
      expect(today(new Date('2026-12-02T19:00:00.000Z'))).toBe('2026-12-03');
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
});
