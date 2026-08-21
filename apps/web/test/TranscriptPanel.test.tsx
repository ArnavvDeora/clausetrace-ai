import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { TranscriptPanel, MAX_RENDERED_SEGMENTS } from '../src/panels/TranscriptPanel.js';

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
    // Highlighting wraps text in its own span, so the interim marker lives on the
    // enclosing segment rather than on the text node itself.
    expect(screen.getByText('chec…').closest('[data-testid="segment-text"]')).toHaveAttribute(
      'data-interim',
      'true',
    );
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

describe('TranscriptPanel — highlighting and windowing', () => {
  it('highlights a mention the server reported', () => {
    useIncidentStore.getState().enqueue(ev('s-1', '1-0', 'saw ERR_5011 today', true));
    useIncidentStore.getState().flush();
    useIncidentStore.setState({
      mentionsBySegment: {
        's-1': [{ segmentId: 's-1', charStart: 4, charEnd: 12, entityType: 'ERROR_CODE' }],
      },
    });

    render(<TranscriptPanel />);

    expect(screen.getByTestId('entity-mention')).toHaveTextContent('ERR_5011');
  });

  it('renders a segment with no mentions as plain text', () => {
    useIncidentStore.getState().enqueue(ev('s-1', '1-0', 'nothing notable here', true));
    useIncidentStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.queryByTestId('entity-mention')).not.toBeInTheDocument();
    expect(screen.getByText('nothing notable here')).toBeInTheDocument();
  });

  it('renders at most the window size', () => {
    for (let i = 0; i < MAX_RENDERED_SEGMENTS + 25; i++) {
      useIncidentStore.getState().enqueue(ev(`s-${i}`, `${1000 + i}-0`, `line ${i}`, true));
    }
    useIncidentStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.getAllByTestId('segment-text')).toHaveLength(MAX_RENDERED_SEGMENTS);
  });

  it('keeps the most recent segments, not the oldest', () => {
    for (let i = 0; i < MAX_RENDERED_SEGMENTS + 5; i++) {
      useIncidentStore.getState().enqueue(ev(`s-${i}`, `${1000 + i}-0`, `line ${i}`, true));
    }
    useIncidentStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.getByText(`line ${MAX_RENDERED_SEGMENTS + 4}`)).toBeInTheDocument();
    expect(screen.queryByText('line 0')).not.toBeInTheDocument();
  });

  it('offers to load earlier lines only when some are hidden', () => {
    useIncidentStore.getState().enqueue(ev('s-1', '1-0', 'only line', true));
    useIncidentStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.queryByRole('button', { name: /load earlier/i })).not.toBeInTheDocument();
  });

  it('reveals the earlier lines when asked', async () => {
    for (let i = 0; i < MAX_RENDERED_SEGMENTS + 5; i++) {
      useIncidentStore.getState().enqueue(ev(`s-${i}`, `${1000 + i}-0`, `line ${i}`, true));
    }
    useIncidentStore.getState().flush();

    render(<TranscriptPanel />);
    await userEvent.click(screen.getByRole('button', { name: /load earlier/i }));

    expect(screen.getByText('line 0')).toBeInTheDocument();
  });
});
