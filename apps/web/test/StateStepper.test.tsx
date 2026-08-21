import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

  it('renders no buttons when nothing can be done with a click', () => {
    // A control that silently does nothing is worse than one that does not invite
    // the click, so the read-only rendering stays available.
    render(<StateStepper current="DETECTED" />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});

describe('StateStepper — as a control', () => {
  it('offers every state as a button when a handler is given', () => {
    render(<StateStepper current="DETECTED" onSelect={() => undefined} />);
    expect(screen.getAllByRole('button')).toHaveLength(STATE_ORDER.length);
  });

  it('reports the state that was clicked', async () => {
    const onSelect = vi.fn();
    render(<StateStepper current="DETECTED" onSelect={onSelect} />);

    await userEvent.click(screen.getByRole('button', { name: 'MITIGATING' }));

    expect(onSelect).toHaveBeenCalledWith('MITIGATING');
  });

  it('lets the commander move backwards, because incidents do', async () => {
    const onSelect = vi.fn();
    render(<StateStepper current="MONITORING" onSelect={onSelect} />);

    await userEvent.click(screen.getByRole('button', { name: 'INVESTIGATING' }));

    expect(onSelect).toHaveBeenCalledWith('INVESTIGATING');
  });

  it('marks a pending state, so the click does not read as inert', () => {
    render(<StateStepper current="DETECTED" pending="MITIGATING" onSelect={() => undefined} />);
    expect(screen.getByRole('button', { name: /MITIGATING/ })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('keeps the current state current while another is pending', () => {
    // The step does not move until the server says so: the authoritative event is
    // the only thing that changes state on a client.
    render(<StateStepper current="DETECTED" pending="MITIGATING" onSelect={() => undefined} />);
    expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('DETECTED');
  });

  it('shows a suggestion with the phrase that produced it', () => {
    render(
      <StateStepper
        current="DETECTED"
        suggestion={{ state: 'MITIGATING', rationale: 'rolling back' }}
        onSelect={() => undefined}
      />,
    );
    expect(screen.getByTestId('state-suggestion')).toHaveTextContent('MITIGATING');
    expect(screen.getByTestId('state-suggestion')).toHaveTextContent('rolling back');
  });

  it('applies a suggestion as an ordinary state change when it is accepted', async () => {
    const onSelect = vi.fn();
    render(
      <StateStepper
        current="DETECTED"
        suggestion={{ state: 'MITIGATING', rationale: 'rolling back' }}
        onSelect={onSelect}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: /accept/i }));

    expect(onSelect).toHaveBeenCalledWith('MITIGATING');
  });

  it('shows no suggestion when there is none', () => {
    render(<StateStepper current="DETECTED" onSelect={() => undefined} />);
    expect(screen.queryByTestId('state-suggestion')).toBeNull();
  });
});
