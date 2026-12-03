import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { NotesSections } from '../src/panels/NotesSections.js';
import { useMeetingStore, emptyState } from '../src/store/meetingStore.js';

beforeEach(() => useMeetingStore.setState(emptyState()));

const sections = {
  discussion: [{ text: 'We compared Redis and Memcached', segmentIds: ['s9'] }],
  open_questions: [{ text: 'Who owns the runbook?', segmentIds: [] }],
  action_items: [
    { text: 'Write the migration', segmentIds: ['s2', 's3'], owner: null },
    {
      text: 'Bump the TTL',
      segmentIds: ['s4'],
      owner: 'Kabir',
      due: { phrase: 'by Friday', date: '2026-12-04' },
    },
  ],
  decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }],
} as never;

describe('NotesSections', () => {
  it('orders Decisions, Action items, Open questions, Discussion, with counts', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} />);
    const heads = screen.getAllByRole('button', { expanded: undefined }).filter((b) => b.hasAttribute('aria-controls'));
    expect(heads.map((h) => h.textContent)).toEqual([
      expect.stringMatching(/^Decisions1$/),
      expect.stringMatching(/^Action items2$/),
      expect.stringMatching(/^Open questions1$/),
      expect.stringMatching(/^Discussion1$/),
    ]);
  });

  it('keeps discussion collapsed by default and opens it on request', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} />);
    expect(screen.queryByText('We compared Redis and Memcached')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Discussion/ }));
    expect(screen.getByText('We compared Redis and Memcached')).toBeInTheDocument();
  });

  it('collapses a section', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} />);
    fireEvent.click(screen.getByRole('button', { name: /^Decisions/ }));
    expect(screen.queryByText('Use Postgres')).toBeNull();
  });

  it('shows Unassigned for a null owner and the due phrase when present', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} />);
    expect(screen.getByText('Unassigned')).toBeInTheDocument();
    expect(screen.getByText('Kabir')).toBeInTheDocument();
    expect(screen.getByText('by Friday · 2026-12-04')).toBeInTheDocument();
  });

  it('"N cited" opens the cited lines', () => {
    useMeetingStore.setState({
      segments: [
        { type: 'transcript:segment', segmentId: 's4', speaker: 'Kabir', text: 'I will bump the TTL by Friday' },
      ] as never,
    });
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} />);
    const li = screen.getByText('Bump the TTL').closest('li') as HTMLElement;
    fireEvent.click(within(li).getByRole('button', { name: '1 cited line' }));
    expect(screen.getByText('I will bump the TTL by Friday')).toBeInTheDocument();
  });

  it('shows each action item’s task, and edits that same task', async () => {
    const editTask = vi.fn(async () => {});
    const task = {
      id: '3f8a1c2e-0000-4000-8000-000000000041', title: 'Draft the checklist', assigneeUserId: 'u1', assigneeName: 'Mira Mate',
      ownerText: 'Mira', dueDate: null, duePhrase: null, status: 'open' as const, meetingId: null, meetingTitle: null,
      segmentIds: ['s1'], githubIssueNumber: null, githubIssueUrl: null, source: 'meeting' as const,
      notesText: 'Mira to draft the checklist', editedByUser: false, createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z',
    };
    render(
      <NotesSections
        playbook={PLAYBOOKS.planning}
        sections={{ action_items: [{ text: 'Mira to draft the checklist', segmentIds: ['s1'], owner: 'Mira' }] }}
        tasks={[task]}
        members={[{ userId: 'u1', name: 'Mira Mate' }]}
        editTask={editTask}
      />,
    );
    expect(screen.getByLabelText('Assignee of Draft the checklist')).toHaveValue('u1');
    fireEvent.change(screen.getByLabelText('Status of Draft the checklist'), { target: { value: 'done' } });
    await waitFor(() => expect(editTask).toHaveBeenCalledWith(task, { status: 'done' }));
  });

  it('keeps the plain owner chip for a bullet with no task yet', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={{ action_items: [{ text: 'Brand new', segmentIds: ['s2'], owner: 'Kabir' }] }} tasks={[]} />);
    expect(screen.getByText('Kabir')).toBeInTheDocument();
  });
});
