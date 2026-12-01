import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MeetingColumns, safeStorage, type Column } from '../src/components/MeetingColumns.js';

const columns: Column[] = [
  { id: 'transcript', label: 'Transcript', content: <p>transcript body</p> },
  { id: 'notes', label: 'Notes', badge: 3, content: <p>notes body</p> },
  { id: 'copilot', label: 'Copilot', badge: 2, content: <p>copilot body</p> },
];

function setWidth(w: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: w });
}

afterEach(() => {
  setWidth(1400);
  vi.restoreAllMocks();
});

describe('MeetingColumns', () => {
  it('below 1100 px shows one pane behind tabs with counts', async () => {
    setWidth(900);
    render(<MeetingColumns columns={columns} />);
    expect(screen.getByRole('tab', { name: /Notes/ })).toHaveTextContent('3');
    expect(screen.getByText('transcript body')).toBeInTheDocument();
    expect(screen.queryByText('notes body')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: /Notes/ }));
    expect(screen.getByText('notes body')).toBeInTheDocument();
    expect(screen.queryByText('transcript body')).toBeNull();
  });

  it('wide screens show all three columns with keyboard-focusable resize handles', () => {
    setWidth(1400);
    render(<MeetingColumns columns={columns} />);
    expect(screen.getByText('transcript body')).toBeInTheDocument();
    expect(screen.getByText('notes body')).toBeInTheDocument();
    expect(screen.getByText('copilot body')).toBeInTheDocument();
    const handles = screen.getAllByRole('separator');
    expect(handles).toHaveLength(2);
    for (const h of handles) expect(h).toHaveAttribute('tabindex', '0');
  });

  it('maximises one column and restores', async () => {
    setWidth(1400);
    render(<MeetingColumns columns={columns} />);
    // fireEvent: the library's document-level pointer handling hit-tests by geometry, which jsdom lacks.
    fireEvent.click(screen.getByRole('button', { name: 'Maximise Notes' }));
    expect(screen.getByText('notes body')).toBeInTheDocument();
    expect(screen.queryByText('transcript body')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Restore Notes' }));
    expect(screen.getByText('transcript body')).toBeInTheDocument();
  });

  it('layout storage tolerates a blocked localStorage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(safeStorage.getItem('k')).toBeNull();
    expect(() => safeStorage.setItem('k', 'v')).not.toThrow();
  });
});
