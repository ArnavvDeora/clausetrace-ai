import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TypeChip } from '../src/components/TypeChip.js';

describe('TypeChip', () => {
  it('shows the guess, who made it and how sure', () => {
    render(
      <TypeChip
        value={{ type: 'standup', source: 'ai', confidence: 0.87, reason: 'Round of updates.' }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('combobox', { name: /meeting type/i })).toHaveValue('standup');
    expect(screen.getByText('AI · 87%')).toBeInTheDocument();
    expect(screen.getByTitle('Round of updates.')).toBeInTheDocument();
  });

  it('says "set by you" after a person chose', () => {
    render(
      <TypeChip
        value={{ type: 'planning', source: 'user', confidence: null, reason: null }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByText('set by you')).toBeInTheDocument();
  });

  it('reports a change', () => {
    const onChange = vi.fn();
    render(
      <TypeChip
        value={{ type: 'brainstorm', source: 'ai', confidence: 0.5, reason: null }}
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: /meeting type/i }), {
      target: { value: 'incident' },
    });
    expect(onChange).toHaveBeenCalledWith('incident');
  });
});
