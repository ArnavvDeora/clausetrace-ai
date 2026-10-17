import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { AgendaItem } from '@clausetrace/shared';
import { AgendaPanel } from '../src/panels/AgendaPanel.js';

const items: AgendaItem[] = [
  { text: 'Session store', status: 'decided', segmentIds: ['s1', 's2'] },
  { text: 'Refresh tokens', status: 'discussed', segmentIds: ['s3'] },
  { text: 'Rollout', status: 'pending', segmentIds: [] },
];

describe('AgendaPanel', () => {
  it('shows how far each item has got', () => {
    render(<AgendaPanel items={items} onChange={async () => {}} onHighlight={() => {}} />);
    expect(screen.getByRole('heading', { name: /agenda · 1 of 3 decided/i })).toBeInTheDocument();
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).getByText('Decided')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Discussed')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('Not yet')).toBeInTheDocument();
  });

  it('lights up the lines that covered an item', () => {
    const onHighlight = vi.fn();
    render(<AgendaPanel items={items} onChange={async () => {}} onHighlight={onHighlight} />);
    fireEvent.click(screen.getByRole('button', { name: 'Session store' }));
    expect(onHighlight).toHaveBeenCalledWith(['s1', 's2']);
  });

  it('adds an item at the end', () => {
    const onChange = vi.fn(async () => {});
    render(<AgendaPanel items={items} onChange={onChange} onHighlight={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText(/add an item/i), { target: { value: 'Docs' } });
    fireEvent.submit(screen.getByPlaceholderText(/add an item/i));
    expect(onChange).toHaveBeenCalledWith(['Session store', 'Refresh tokens', 'Rollout', 'Docs']);
  });

  it('removes an item', () => {
    const onChange = vi.fn(async () => {});
    render(<AgendaPanel items={items} onChange={onChange} onHighlight={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Rollout' }));
    expect(onChange).toHaveBeenCalledWith(['Session store', 'Refresh tokens']);
  });

  it('invites an agenda when there is none', () => {
    render(<AgendaPanel items={[]} onChange={async () => {}} onHighlight={() => {}} />);
    expect(screen.getByText(/no agenda yet/i)).toBeInTheDocument();
  });
});
