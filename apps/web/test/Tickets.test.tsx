import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { NotesSections } from '../src/panels/NotesSections.js';
import { TicketsFeed } from '../src/panels/TicketsFeed.js';

const M = '3f8a1c2e-0000-4000-8000-000000000001';
const sections = {
  action_items: [
    { text: 'Dev builds the session store', segmentIds: ['s1'], owner: 'Dev' },
    { text: 'Mei designs the banner', segmentIds: ['s2'], owner: 'Mei' },
  ],
  decisions: [{ text: 'Redis for sessions', segmentIds: ['s3'] }],
};

function filed(text: string, number: number, action: 'created' | 'commented' = 'created') {
  act(() => {
    const store = useMeetingStore.getState();
    store.enqueue({ type: 'ticket:filed', meetingId: M, seq: `${number}-0`, text, action, number, url: `https://github.com/o/r/issues/${number}`, reason: null });
    store.flush();
  });
}

beforeEach(() => useMeetingStore.getState().reset());

describe('action items as issues', () => {
  it('offers to file each action item, and nothing else', async () => {
    const fileTicket = vi.fn(async () => {});
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} fileTicket={fileTicket} />);
    const buttons = screen.getAllByRole('button', { name: /create issue/i });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(fileTicket).toHaveBeenCalledWith(sections.action_items[0]));
  });

  it('links an item once it is filed, instead of offering it again', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} fileTicket={async () => {}} />);
    filed('Dev builds the session store', 42);
    const link = screen.getByRole('link', { name: '#42' });
    expect(link).toHaveAttribute('href', 'https://github.com/o/r/issues/42');
    expect(screen.getAllByRole('button', { name: /create issue/i })).toHaveLength(1);
  });

  it('offers nothing when GitHub is not set up', () => {
    render(<NotesSections playbook={PLAYBOOKS.planning} sections={sections} />);
    expect(screen.queryByRole('button', { name: /create issue/i })).not.toBeInTheDocument();
  });
});

describe('TicketsFeed', () => {
  it('tells the room what was filed, and when an existing issue was updated instead', () => {
    render(<TicketsFeed />);
    filed('Dev builds the session store', 42);
    filed('Mei designs the banner', 7, 'commented');
    expect(screen.getByText(/filed/i, { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '#42' })).toBeInTheDocument();
    expect(screen.getByText(/added to existing/i)).toBeInTheDocument();
  });

  it('is invisible until something is filed', () => {
    const { container } = render(<TicketsFeed />);
    expect(container).toBeEmptyDOMElement();
  });
});
