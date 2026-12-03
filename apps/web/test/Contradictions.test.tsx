import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Contradictions } from '../src/panels/Contradictions.js';
import { useMeetingStore, emptyState } from '../src/store/meetingStore.js';

const event = (relation: 'contradicts' | 'updates') => ({
  type: 'memory:contradiction' as const,
  meetingId: '3f8a1c2e-0000-4000-8000-000000000501',
  seq: '1-0',
  decision: 'Store sessions in Postgres',
  segmentIds: ['s1'],
  relation,
  reason: 'Sessions were to live in Redis.',
  previous: { docId: 'd1', title: 'Sessions live in Redis', date: '2026-10-03', meetingId: 'm-old', kind: 'decision' as const, locator: null, excerpt: null },
});

beforeEach(() => useMeetingStore.setState(emptyState()));

describe('Contradictions', () => {
  it('warns that a decision contradicts an earlier one, saying which and why', () => {
    useMeetingStore.setState({ contradictions: [event('contradicts')] });
    render(<Contradictions />);
    expect(screen.getByRole('alert')).toHaveTextContent('Contradicts a decision from 2026-10-03');
    expect(screen.getByText('Store sessions in Postgres')).toBeInTheDocument();
    expect(screen.getByText('Sessions live in Redis')).toBeInTheDocument();
    expect(screen.getByText('Sessions were to live in Redis.')).toBeInTheDocument();
  });

  it('calls a revision an update, not a contradiction', () => {
    useMeetingStore.setState({ contradictions: [event('updates')] });
    render(<Contradictions />);
    expect(screen.getByRole('alert')).toHaveTextContent('Updates a decision from 2026-10-03');
  });

  it('names a document it contradicts and quotes the passage', () => {
    useMeetingStore.setState({
      contradictions: [
        {
          ...event('contradicts'),
          previous: {
            docId: 'p1',
            title: 'data-policy.md · Retention',
            date: '2026-11-01',
            meetingId: null,
            kind: 'document' as const,
            locator: 'Retention',
            excerpt: 'Logs are retained for 90 days.',
          },
        },
      ],
    });
    render(<Contradictions />);
    expect(screen.getByRole('alert')).toHaveTextContent('Contradicts your document data-policy.md · Retention');
    expect(screen.getByText(/Logs are retained for 90 days\./)).toBeInTheDocument();
  });

  it('renders nothing when there is nothing to flag', () => {
    const { container } = render(<Contradictions />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names the document\u2019s kind and section', () => {
    useMeetingStore.setState({
      contradictions: [
        {
          ...event('contradicts'),
          previous: {
            docId: 'p1',
            title: 'auth.md \u00b7 Tokens',
            date: '2026-11-01',
            meetingId: null,
            kind: 'document' as const,
            locator: 'Tokens',
            excerpt: 'Access tokens last 15 minutes.',
            docKind: 'design' as const,
          },
        },
      ],
    });
    render(<Contradictions />);
    expect(screen.getByText('design doc \u00b7 Tokens')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Contradicts your design doc auth.md');
  });
});
