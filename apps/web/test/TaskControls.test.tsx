import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { Task } from '@clausetrace/shared';
import { TaskControls, taskPermission } from '../src/components/TaskControls.js';
import { useSession } from '../src/session.js';

const task: Task = {
  id: '3f8a1c2e-0000-4000-8000-000000000031', title: 'Ship it', assigneeUserId: 'u-viewer', assigneeName: 'Vee',
  ownerText: 'Vee', dueDate: '2026-12-05', duePhrase: 'by Friday', status: 'open', meetingId: null, meetingTitle: null,
  segmentIds: [], githubIssueNumber: null, githubIssueUrl: null, source: 'meeting', notesText: 'Ship it',
  editedByUser: false, createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
};
const members = [
  { userId: 'u-viewer', name: 'Vee' },
  { userId: 'u-member', name: 'Mo' },
];
const signedIn = (role: 'viewer' | 'member', userId: string) =>
  useSession.setState({ status: 'user', role, user: { id: userId, email: 'x@y.z', name: 'X' } as never });

beforeEach(() => useSession.setState({ status: 'open', role: null, user: null }));

describe('taskPermission', () => {
  it('lets a Viewer change only the status of their own task', () => {
    const own = taskPermission(task, { status: 'user', role: 'viewer', userId: 'u-viewer' });
    expect(own.status.allowed).toBe(true);
    expect(own.edit).toEqual({ allowed: false, reason: 'Viewers can change the status of their own tasks only.' });
    const other = taskPermission(task, { status: 'user', role: 'viewer', userId: 'someone' });
    expect(other.status.allowed).toBe(false);
  });
  it('lets a Member and a legacy link edit everything', () => {
    expect(taskPermission(task, { status: 'user', role: 'member', userId: 'u-member' }).edit.allowed).toBe(true);
    expect(taskPermission(task, { status: 'link', role: null, userId: null }).edit.allowed).toBe(true);
  });
});

describe('TaskControls', () => {
  it('edits status, assignee and due date inline', async () => {
    signedIn('member', 'u-member');
    const onChange = vi.fn(async () => {});
    render(<TaskControls task={task} members={members} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Status of Ship it'), { target: { value: 'in_progress' } });
    fireEvent.change(screen.getByLabelText('Assignee of Ship it'), { target: { value: 'u-member' } });
    fireEvent.change(screen.getByLabelText('Due date of Ship it'), { target: { value: '' } });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
    expect(onChange.mock.calls).toEqual([[{ status: 'in_progress' }], [{ assigneeUserId: 'u-member' }], [{ dueDate: null }]]);
  });

  it('shows a Viewer the status of their own task as editable and the rest disabled with a reason', () => {
    signedIn('viewer', 'u-viewer');
    render(<TaskControls task={task} members={members} onChange={async () => {}} />);
    expect(screen.getByLabelText('Status of Ship it')).toBeEnabled();
    const assignee = screen.getByLabelText('Assignee of Ship it');
    expect(assignee).toBeDisabled();
    expect(assignee).toHaveAttribute('title', 'Viewers can change the status of their own tasks only.');
    expect(screen.getByLabelText('Due date of Ship it')).toBeDisabled();
  });

  it('shows the said owner when nobody in the team matched', () => {
    signedIn('member', 'u-member');
    render(<TaskControls task={{ ...task, assigneeUserId: null, assigneeName: null, ownerText: 'Kabir' }} members={members} onChange={async () => {}} />);
    expect(screen.getByRole('option', { name: 'Unassigned (said: Kabir)' })).toBeInTheDocument();
  });

  it('does not say "said: X" on a task that is assigned', () => {
    signedIn('member', 'u-member');
    render(<TaskControls task={task} members={members} onChange={async () => {}} />);
    expect(screen.queryByRole('option', { name: /said:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Unassigned' })).toBeInTheDocument();
  });

  it('shows the api’s reason when an edit is refused', async () => {
    signedIn('member', 'u-member');
    const onChange = vi.fn(async () => Promise.reject(new Error('That person is not in this team.')));
    render(<TaskControls task={task} members={members} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Status of Ship it'), { target: { value: 'done' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('That person is not in this team.');
  });
});
