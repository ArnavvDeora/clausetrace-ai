import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StateStepper, STATE_ORDER } from '../src/components/StateStepper.js';

describe('StateStepper', () => {
  it('renders the five lifecycle states in order', () => {
    render(<StateStepper current="DETECTED" />);
    const steps = screen.getAllByTestId('state-step').map((el) => el.textContent);
    expect(steps).toEqual([...STATE_ORDER]);
  });

  it('marks the current state', () => {
    render(<StateStepper current="MITIGATING" />);
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('MITIGATING');
  });

  it('marks exactly one state as current', () => {
    render(<StateStepper current="MONITORING" />);
    expect(screen.getAllByRole('listitem', { current: 'step' })).toHaveLength(1);
  });

  it('renders no buttons, because transitions are not wired until Phase 5', () => {
    // A control that silently does nothing is worse than one that does not invite
    // the click; this test is what stops it being added before its endpoint exists.
    render(<StateStepper current="DETECTED" />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
