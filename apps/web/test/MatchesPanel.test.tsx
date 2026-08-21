import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { HistoricalMatch } from '@clausetrace/shared';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { MatchesPanel } from '../src/panels/MatchesPanel.js';

const match = (docId: string, title: string, similarity: number): HistoricalMatch => ({
  docId,
  title,
  similarity,
  rootCause: 'a deploy halved the connection pool',
  resolution: 'rolled the deploy back and raised the ceiling',
  date: '2024-03-11T09:00:00.000Z',
  signals: ['entity:ERR_5011', 'semantic'],
  source: 'MINED_PUBLIC',
});

beforeEach(() => {
  useIncidentStore.getState().reset();
});

function seed(matches: HistoricalMatch[]): void {
  useIncidentStore.setState({ matches, connection: 'live' });
}

describe('MatchesPanel', () => {
  it('says nothing has matched yet when the list is empty', () => {
    render(<MatchesPanel />);
    expect(screen.getByText(/no similar incidents/i)).toBeInTheDocument();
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

  it('shows why it matched, so a match is explainable', () => {
    seed([match('d-1', 'Checkout pool exhaustion', 0.82)]);
    render(<MatchesPanel />);
    expect(screen.getByText('entity:ERR_5011')).toBeInTheDocument();
    expect(screen.getByText('semantic')).toBeInTheDocument();
  });

  it('marks a match that came from a previous incident, not the public corpus', () => {
    seed([{ ...match('d-1', 'Our own outage', 0.9), source: 'INCIDENT' }]);
    render(<MatchesPanel />);
    expect(screen.getByTestId('match-provenance')).toHaveTextContent(/ours/i);
  });

  it('goes stale when the socket drops rather than implying the list is current', () => {
    seed([match('d-1', 'Checkout pool exhaustion', 0.82)]);
    useIncidentStore.setState({ connection: 'offline' });
    render(<MatchesPanel />);
    expect(screen.getByTestId('panel-stale')).toBeInTheDocument();
    expect(screen.getAllByTestId('match-card')).toHaveLength(1);
  });
});
