import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SuggestionBar } from '../src/components/SuggestionBar.js';

const SUGGESTION = { state: 'MITIGATING', rationale: 'rolling back' } as const;

describe('SuggestionBar', () => {
  it('shows a suggestion with the phrase that produced it', () => {
    render(<SuggestionBar suggestion={SUGGESTION} onAccept={() => undefined} />);

    expect(screen.getByTestId('state-suggestion')).toHaveTextContent('MITIGATING');
    expect(screen.getByTestId('state-suggestion')).toHaveTextContent('rolling back');
  });

  it('says out loud that it has not been applied', () => {
    // The one thing this must never be mistaken for is the incident's actual state.
    render(<SuggestionBar suggestion={SUGGESTION} onAccept={() => undefined} />);
    expect(screen.getByTestId('state-suggestion')).toHaveTextContent(/advice only/i);
  });

  it('applies a suggestion as an ordinary state change when it is accepted', async () => {
    const onAccept = vi.fn();
    render(<SuggestionBar suggestion={SUGGESTION} onAccept={onAccept} />);

    await userEvent.click(screen.getByRole('button', { name: /accept/i }));

    expect(onAccept).toHaveBeenCalledWith('MITIGATING');
  });

  it('dismisses locally, without reporting a state change', async () => {
    const onAccept = vi.fn();
    const onDismiss = vi.fn();
    render(<SuggestionBar suggestion={SUGGESTION} onAccept={onAccept} onDismiss={onDismiss} />);

    await userEvent.click(screen.getByRole('button', { name: /dismiss/i }));

    expect(onDismiss).toHaveBeenCalled();
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('renders nothing when there is no suggestion', () => {
    render(<SuggestionBar suggestion={null} />);
    expect(screen.queryByTestId('state-suggestion')).toBeNull();
  });

  it('offers no accept control when nothing can be done with the click', () => {
    render(<SuggestionBar suggestion={SUGGESTION} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
