import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PipelineHealthEvent } from '@clausetrace/shared';
import { StatusPill } from '../src/components/StatusPill.js';

const health = (
  stage: PipelineHealthEvent['stage'],
  status: PipelineHealthEvent['status'],
): PipelineHealthEvent => ({
  type: 'pipeline:health',
  meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq: '1-0',
  stage,
  status,
  degradeLevel: 1,
});

describe('StatusPill', () => {
  it('reads Live when connected and healthy', () => {
    render(<StatusPill connection="live" health={health('asr', 'OK')} />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Live');
  });

  it('reads Live when connected with no health reported yet', () => {
    render(<StatusPill connection="live" health={null} />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Live');
  });

  it('reads Offline when the socket is down, whatever the pipeline says', () => {
    // A healthy pipeline the browser cannot reach is not Live from here.
    render(<StatusPill connection="offline" health={health('asr', 'OK')} />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Offline');
  });

  it('reads Offline while still connecting', () => {
    render(<StatusPill connection="connecting" health={null} />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Offline');
  });

  it('reads Degraded when a stage is degraded', () => {
    render(<StatusPill connection="live" health={health('ner', 'DEGRADED')} />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Degraded');
  });

  it('reads Degraded when a stage is down but the socket is up', () => {
    render(<StatusPill connection="live" health={health('retrieval', 'DOWN')} />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Degraded');
  });

  it('names the failing stage in the tooltip', () => {
    render(<StatusPill connection="live" health={health('retrieval', 'DOWN')} />);
    expect(screen.getByTestId('status-pill')).toHaveAttribute(
      'title',
      'retrieval: DOWN (level 1)',
    );
  });
});

describe('StatusPill — the degrade level', () => {
  it('names the level in the tooltip, because 1 and 3 mean different things', () => {
    // Level 1 is a busy queue that will clear; level 3 is the fallback extractor for
    // the rest of the meeting. One pill, two situations worth telling apart.
    render(
      <StatusPill
        connection="live"
        health={{
          type: 'pipeline:health',
          meetingId: '3f8a1c2e-0000-4000-8000-000000000010',
          seq: '1-0',
          stage: 'ner',
          status: 'DEGRADED',
          degradeLevel: 3,
        }}
      />,
    );
    expect(screen.getByTestId('status-pill')).toHaveAttribute('title', 'ner: DEGRADED (level 3)');
  });
});

describe('StatusPill — announced', () => {
  it('is a status, so losing the connection is spoken without being asked', () => {
    render(<StatusPill connection="offline" health={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('Offline');
  });
});

describe('StatusPill ended', () => {
  it('says Ended when the meeting is closed, even if the socket is up', () => {
    render(<StatusPill connection="live" health={null} ended />);
    expect(screen.getByTestId('status-pill')).toHaveTextContent('Ended');
  });
});
