import { describe, it, expect } from 'vitest';
import { assembleInput, type LiveEntity } from '../src/index.js';

const incident = {
  title: 'Checkout failures',
  severity: 'SEV-1',
  createdAt: '2026-08-21T14:30:00.000Z',
  closedAt: '2026-08-21T15:02:00.000Z',
  mttrSeconds: 1920,
};

const entity: LiveEntity = {
  type: 'ERROR_CODE',
  canonicalValue: 'ERR_5011',
  rawValue: 'ERR_5011',
  confidence: 1,
  mentions: [],
};

describe('assembleInput', () => {
  it('carries the incident identity through', () => {
    const input = assembleInput(incident, [], [], []);
    expect(input.title).toBe('Checkout failures');
    expect(input.severity).toBe('SEV-1');
    expect(input.mttrSeconds).toBe(1920);
  });

  it('keeps only finalised segments', () => {
    // Interim text is half-heard and often wrong; it is display-only everywhere else
    // in the pipeline and must not end up quoted in a permanent document.
    const input = assembleInput(
      incident,
      [
        { speaker: 'Priya', text: 'checkout is d', isFinal: false },
        { speaker: 'Priya', text: 'checkout is down', isFinal: true },
      ],
      [],
      [],
    );
    expect(input.transcript).toEqual([{ speaker: 'Priya', text: 'checkout is down' }]);
  });

  it('preserves transcript order', () => {
    const input = assembleInput(
      incident,
      [
        { speaker: 'A', text: 'first', isFinal: true },
        { speaker: 'B', text: 'second', isFinal: true },
      ],
      [],
      [],
    );
    expect(input.transcript.map((t) => t.text)).toEqual(['first', 'second']);
  });

  it('carries entities and matches', () => {
    const input = assembleInput(
      incident,
      [],
      [entity],
      [{ title: 'Pool exhaustion', resolution: 'raised the ceiling' }],
    );
    expect(input.entities).toHaveLength(1);
    expect(input.matches[0]?.title).toBe('Pool exhaustion');
  });

  it('handles an incident with no transcript at all', () => {
    const input = assembleInput(incident, [], [], []);
    expect(input.transcript).toEqual([]);
  });
});
