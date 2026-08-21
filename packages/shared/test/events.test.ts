import { describe, it, expect } from 'vitest';
import {
  TranscriptSegmentEventSchema,
  ServerEventSchema,
  EntityExtractedEventSchema,
  MatchHistoricalEventSchema,
  IncidentStateEventSchema,
  PipelineHealthEventSchema,
  PostmortemReadyEventSchema,
} from '../src/events.js';

const valid = {
  type: 'transcript:segment' as const,
  incidentId: '3f8a1c2e-0000-4000-8000-000000000001',
  seq: '1718040000123-0',
  segmentId: 'stub-0',
  speaker: 'Priya',
  text: 'payment-svc is throwing ERR_5011',
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
};

describe('TranscriptSegmentEventSchema', () => {
  it('accepts a well-formed final segment', () => {
    expect(TranscriptSegmentEventSchema.parse(valid).isFinal).toBe(true);
  });

  it('accepts a null speaker', () => {
    expect(TranscriptSegmentEventSchema.parse({ ...valid, speaker: null }).speaker).toBeNull();
  });

  it('rejects a non-ISO timestamp', () => {
    expect(() => TranscriptSegmentEventSchema.parse({ ...valid, ts: 'yesterday' })).toThrow();
  });

  it('rejects an empty seq', () => {
    expect(() => TranscriptSegmentEventSchema.parse({ ...valid, seq: '' })).toThrow();
  });
});

describe('ServerEventSchema', () => {
  it('discriminates on type', () => {
    const parsed = ServerEventSchema.parse(valid);
    expect(parsed.type).toBe('transcript:segment');
  });

  it('rejects an unknown event type', () => {
    expect(() => ServerEventSchema.parse({ ...valid, type: 'nope:nope' })).toThrow();
  });
});

const entityEvent = {
  type: 'entity:extracted' as const,
  incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq: '1718040000123-0',
  entityId: 'e-1',
  entityType: 'ERROR_CODE' as const,
  value: 'ERR_5011',
  confidence: 0.94,
  mentions: [{ segmentId: 's-1', charStart: 6, charEnd: 14 }],
};

describe('EntityExtractedEventSchema', () => {
  it('accepts a well-formed entity', () => {
    expect(EntityExtractedEventSchema.parse(entityEvent).value).toBe('ERR_5011');
  });

  it('rejects an entity type outside the vocabulary', () => {
    expect(() => EntityExtractedEventSchema.parse({ ...entityEvent, entityType: 'VERSION' })).toThrow();
  });

  it('rejects a mention with a negative offset', () => {
    expect(() =>
      EntityExtractedEventSchema.parse({
        ...entityEvent,
        mentions: [{ segmentId: 's-1', charStart: -1, charEnd: 4 }],
      }),
    ).toThrow();
  });

  it('accepts an entity with no mentions yet', () => {
    expect(EntityExtractedEventSchema.parse({ ...entityEvent, mentions: [] }).mentions).toEqual([]);
  });
});

const matchEvent = {
  type: 'match:historical' as const,
  incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq: '1718040000124-0',
  queryId: 'q-1',
  matches: [
    {
      docId: 'd-1',
      title: 'Checkout pool exhaustion',
      similarity: 0.81,
      rootCause: 'a deploy halved the pool',
      resolution: 'rolled back and raised the ceiling',
      date: '2024-03-11T09:00:00.000Z',
      signals: ['entity:ERR_5011', 'semantic'],
      source: 'MINED_PUBLIC' as const,
    },
  ],
};

describe('MatchHistoricalEventSchema', () => {
  it('accepts a match list', () => {
    expect(MatchHistoricalEventSchema.parse(matchEvent).matches[0].docId).toBe('d-1');
  });

  it('accepts an empty match list, which is how "nothing found" is expressed', () => {
    expect(MatchHistoricalEventSchema.parse({ ...matchEvent, matches: [] }).matches).toEqual([]);
  });

  it('rejects an unknown provenance', () => {
    expect(() =>
      MatchHistoricalEventSchema.parse({
        ...matchEvent,
        matches: [{ ...matchEvent.matches[0], source: 'RUMOUR' }],
      }),
    ).toThrow();
  });
});

describe('IncidentStateEventSchema', () => {
  it('accepts an authoritative state change', () => {
    const parsed = IncidentStateEventSchema.parse({
      type: 'incident:state',
      incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
      seq: '1718040000125-0',
      state: 'MITIGATING',
      since: '2026-08-21T14:40:00.000Z',
      actor: 'user-7',
    });
    expect(parsed.state).toBe('MITIGATING');
  });

  it('allows a null actor, for a system-recorded transition', () => {
    const parsed = IncidentStateEventSchema.parse({
      type: 'incident:state',
      incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
      seq: '1718040000125-0',
      state: 'DETECTED',
      since: '2026-08-21T14:40:00.000Z',
      actor: null,
    });
    expect(parsed.actor).toBeNull();
  });
});

describe('PipelineHealthEventSchema', () => {
  it('accepts a degraded stage', () => {
    const parsed = PipelineHealthEventSchema.parse({
      type: 'pipeline:health',
      incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
      seq: '1718040000126-0',
      stage: 'ner',
      status: 'DEGRADED',
      degradeLevel: 1,
    });
    expect(parsed.stage).toBe('ner');
  });

  it('rejects an unknown stage', () => {
    expect(() =>
      PipelineHealthEventSchema.parse({
        type: 'pipeline:health',
        incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
        seq: '1718040000126-0',
        stage: 'telepathy',
        status: 'OK',
        degradeLevel: 0,
      }),
    ).toThrow();
  });
});

describe('ServerEventSchema — the full union', () => {
  it('discriminates on the envelope type', () => {
    expect(ServerEventSchema.parse(entityEvent).type).toBe('entity:extracted');
  });

  it('rejects an event whose type is not in the union', () => {
    expect(() => ServerEventSchema.parse({ ...entityEvent, type: 'nope' })).toThrow();
  });
});

describe('PostmortemReadyEventSchema', () => {
  const ready = {
    type: 'postmortem:ready',
    incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
    seq: '1718040000900-0',
    postmortemId: '9f8a1c2e-0000-4000-8000-0000000000aa',
  };

  it('accepts a ready notice', () => {
    expect(PostmortemReadyEventSchema.parse(ready).postmortemId).toBe(ready.postmortemId);
  });

  it('is part of the server event union', () => {
    expect(ServerEventSchema.parse(ready).type).toBe('postmortem:ready');
  });

  it('rejects one with no post-mortem id', () => {
    expect(() => PostmortemReadyEventSchema.parse({ ...ready, postmortemId: '' })).toThrow();
  });
});
