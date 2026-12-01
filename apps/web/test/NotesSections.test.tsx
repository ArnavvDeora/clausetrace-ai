import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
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
});
