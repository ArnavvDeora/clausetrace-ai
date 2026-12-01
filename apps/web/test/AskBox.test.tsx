import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AskBox } from '../src/components/AskBox.js';

describe('AskBox', () => {
  it('asks, then shows the answer with its sources', async () => {
    const ask = vi.fn(async () => ({
      answer: 'Sessions are kept in Redis for an hour [1].',
      citations: [
        {
          n: 1,
          docId: 'd1',
          title: 'Sessions live in Redis',
          source: 'DECISION' as const,
          date: '2026-10-03',
          meetingId: 'm1',
        },
      ],
      answeredBy: 'llm' as const,
    }));
    render(<AskBox ask={ask} />);
    fireEvent.change(screen.getByRole('textbox', { name: /ask your team's memory/i }), {
      target: { value: 'where do sessions live?' },
    });
    fireEvent.submit(screen.getByRole('search'));
    expect(
      await screen.findByText('Sessions are kept in Redis for an hour [1].'),
    ).toBeInTheDocument();
    expect(screen.getByText('[1] Sessions live in Redis · 2026-10-03')).toBeInTheDocument();
    expect(ask).toHaveBeenCalledWith('where do sessions live?');
  });

  it('does not ask an empty question', () => {
    const ask = vi.fn();
    render(<AskBox ask={ask} />);
    fireEvent.submit(screen.getByRole('search'));
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('AskBox placeholder', () => {
  it('is short', () => {
    render(<AskBox ask={async () => ({ answer: '', citations: [], answeredBy: 'retrieval' })} />);
    expect(screen.getByPlaceholderText('Ask team memory…')).toBeInTheDocument();
  });
});
