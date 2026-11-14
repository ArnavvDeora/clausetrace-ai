import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { HistoricalMatch } from '@clausetrace/shared';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { MatchesPanel, bandFor, whyLabel } from '../src/panels/MatchesPanel.js';

const match = (docId: string, title: string, similarity: number): HistoricalMatch => ({
  docId,
  title,
  similarity,
  rootCause: 'a deploy halved the connection pool',
  resolution: 'rolled the deploy back and raised the ceiling',
  date: '2024-03-11T09:00:00.000Z',
  // The arm names the server emits (enrich.ts), not 'entity:<value>'.
  signals: ['entity', 'semantic'],
  source: 'MINED_PUBLIC',
});

beforeEach(() => {
  useMeetingStore.getState().reset();
});

function seed(matches: HistoricalMatch[]): void {
  useMeetingStore.setState({ matches, connection: 'live' });
}

describe('MatchesPanel', () => {
  it('says nothing has matched yet when the list is empty', () => {
    render(<MatchesPanel />);
    expect(screen.getByText(/nothing from memory yet/i)).toBeInTheDocument();
  });

  it('renders a card per match', () => {
    seed([match('d-1', 'Checkout pool exhaustion', 0.82), match('d-2', 'Cert expiry', 0.44)]);
    render(<MatchesPanel />);
    expect(screen.getAllByTestId('match-card')).toHaveLength(2);
  });

  it('leads with the resolution, which is what the engineer needs back', () => {
    seed([match('d-1', 'Checkout pool exhaustion', 0.82)]);
    render(<MatchesPanel />);
    expect(screen.getByText(/rolled the deploy back and raised the ceiling/)).toBeInTheDocument();
  });

  it('labels a match from a team document as Doc', () => {
    seed([{ ...match('d-1', 'data-policy.md · Retention', 0.8), source: 'DOCUMENT' }]);
    render(<MatchesPanel />);
    expect(screen.getByTestId('match-provenance')).toHaveTextContent('Doc');
    expect(screen.getByText('Says')).toBeInTheDocument();
  });

  it('shows why it matched, so a match is explainable', () => {
    seed([match('d-1', 'Checkout pool exhaustion', 0.82)]);
    render(<MatchesPanel />);
    expect(screen.getByText('same identifiers')).toBeInTheDocument();
    expect(screen.getByText('similar meaning')).toBeInTheDocument();
  });

  it('marks a match that came from a previous meeting, not the public corpus', () => {
    seed([{ ...match('d-1', 'Our own outage', 0.9), source: 'MEETING' }]);
    render(<MatchesPanel />);
    expect(screen.getByTestId('match-provenance')).toHaveTextContent(/ours/i);
  });

  it('goes stale when the socket drops rather than implying the list is current', () => {
    seed([match('d-1', 'Checkout pool exhaustion', 0.82)]);
    useMeetingStore.setState({ connection: 'offline' });
    render(<MatchesPanel />);
    expect(screen.getByTestId('panel-stale')).toBeInTheDocument();
    expect(screen.getAllByTestId('match-card')).toHaveLength(1);
  });
});

describe('match evidence', () => {
  it('calls an exact identifier hit strong, and a neighbour in meaning possible', () => {
    expect(bandFor(match('d-1', 'x', 0.1))).toBe('Strong');
    expect(bandFor({ ...match('d-1', 'x', 0.1), signals: ['semantic'] })).toBe('Possible');
  });

  it('says why in words, not retriever names', () => {
    expect(whyLabel('entity')).toBe('same identifiers');
    expect(whyLabel('lexical')).toBe('same words');
    expect(whyLabel('semantic')).toBe('similar meaning');
  });

  it('shows a decision from a past meeting as a decision, with its date', () => {
    seed([
      {
        docId: 'd-9',
        title: 'Use Postgres for auth',
        similarity: 0.03,
        rootCause: '',
        resolution: 'Use Postgres for auth',
        date: '2026-10-03',
        signals: ['semantic'],
        source: 'DECISION',
      },
    ]);
    render(<MatchesPanel />);
    expect(screen.getByTestId('match-provenance')).toHaveTextContent('Decision');
    expect(screen.getByText('2026-10-03')).toBeInTheDocument();
    expect(screen.getByText('Decided')).toBeInTheDocument();
  });
});

describe('one card per memory', () => {
  const decision = { ...match('d-2', 'Use Redis for sessions', 0.1), source: 'DECISION' as const, meetingId: 'm-1' };
  const meeting = { ...match('d-1', 'Auth planning', 0.1), source: 'MEETING' as const, meetingId: 'm-1' };

  it('shows a past meeting once, by its decision, when both match', () => {
    seed([meeting, decision]);
    render(<MatchesPanel />);
    expect(screen.getAllByTestId('match-card')).toHaveLength(1);
    expect(screen.getByTestId('match-provenance')).toHaveTextContent('Decision');
  });

  it('keeps both when they come from different meetings', () => {
    seed([{ ...meeting, meetingId: 'm-9' }, decision]);
    render(<MatchesPanel />);
    expect(screen.getAllByTestId('match-card')).toHaveLength(2);
  });
});
