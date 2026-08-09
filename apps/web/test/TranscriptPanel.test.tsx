import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { TranscriptPanel } from '../src/panels/TranscriptPanel.js';

const ev = (
  segmentId: string,
  seq: string,
  text: string,
  isFinal: boolean,
): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq,
  segmentId,
  speaker: 'Priya',
  text,
  isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeEach(() => {
  useIncidentStore.getState().reset();
});

describe('TranscriptPanel', () => {
  it('shows the empty state when no segments have arrived', () => {
    render(<TranscriptPanel />);
    expect(screen.getByText(/no transcript yet/i)).toBeInTheDocument();
  });

  it('renders segment text and speaker after a flush', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'checkout is down', true));
    useIncidentStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByText('checkout is down')).toBeInTheDocument();
    expect(screen.getByText('Priya')).toBeInTheDocument();
  });

  it('marks interim segments so they are visually distinguishable', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'chec…', false));
    useIncidentStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByText('chec…')).toHaveAttribute('data-interim', 'true');
  });

  it('renders segments in seq order', () => {
    useIncidentStore.getState().enqueue(ev('b', '102-0', 'second', true));
    useIncidentStore.getState().enqueue(ev('a', '101-0', 'first', true));
    useIncidentStore.getState().flush();
    render(<TranscriptPanel />);
    const rendered = screen.getAllByTestId('segment-text').map((n) => n.textContent);
    expect(rendered).toEqual(['first', 'second']);
  });
});
