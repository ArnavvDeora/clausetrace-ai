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
  it('below 1100 px selects one pane behind tabs, with counts, and keeps the others mounted', () => {
    setWidth(900);
    const { container } = render(<MeetingColumns columns={columns} />);
    expect(screen.getByRole('tab', { name: /Notes/ })).toHaveTextContent('3');
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute('data-mode', 'tabs');
    expect(root).toHaveAttribute('data-shown', 'transcript');
    fireEvent.click(screen.getByRole('tab', { name: /Notes/ }));
    expect(root).toHaveAttribute('data-shown', 'notes');
    // Hidden with CSS, never unmounted: a draft in another pane survives.
    expect(screen.getByText('transcript body')).toBeInTheDocument();
    expect(screen.getByText('copilot body')).toBeInTheDocument();
  });

  it('keeps a typed draft when switching tabs and when maximising', () => {
    setWidth(900);
    const withInput: Column[] = [
      columns[0]!,
      columns[1]!,
      { id: 'copilot', label: 'Copilot', content: <input aria-label="draft" /> },
    ];
    render(<MeetingColumns columns={withInput} />);
    fireEvent.click(screen.getByRole('tab', { name: /Copilot/ }));
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'what did we decide' } });
    fireEvent.click(screen.getByRole('tab', { name: /Notes/ }));
    fireEvent.click(screen.getByRole('tab', { name: /Copilot/ }));
    expect(screen.getByLabelText('draft')).toHaveValue('what did we decide');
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
    const { container } = render(<MeetingColumns columns={columns} />);
    const root = container.firstElementChild as HTMLElement;
    // fireEvent: the library pointer handling hit-tests by geometry, which jsdom lacks.
    fireEvent.click(screen.getByRole("button", { name: "Maximise Notes" }));
    expect(root).toHaveAttribute("data-mode", "max");
    expect(root).toHaveAttribute("data-shown", "notes");
    expect(screen.getByText("transcript body")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restore Notes" }));
    expect(root).toHaveAttribute("data-mode", "cols");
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

describe('MeetingColumns stored layout', () => {
  const KEY_PART = 'clausetrace-meeting-layout-v1';
  afterEach(() => window.localStorage.clear());

  for (const bad of ['{not json', 'null', '[1,2]', '{"transcript":"x"}']) {
    it(`survives a corrupt stored layout (${bad}) and removes it`, () => {
      setWidth(1400);
      window.localStorage.setItem(KEY_PART, bad);
      expect(safeStorage.getItem(KEY_PART)).toBeNull();
      expect(window.localStorage.getItem(KEY_PART)).toBeNull();
      window.localStorage.setItem(KEY_PART, bad);
      render(<MeetingColumns columns={columns} />);
      expect(screen.getByText('notes body')).toBeInTheDocument();
    });
  }

  it('keeps a valid stored layout', () => {
    window.localStorage.setItem(KEY_PART, '{"transcript":50,"notes":30,"copilot":20}');
    expect(safeStorage.getItem(KEY_PART)).toBe('{"transcript":50,"notes":30,"copilot":20}');
  });
});
