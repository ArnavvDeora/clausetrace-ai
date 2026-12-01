import { describe, it, expect } from 'vitest';
import {
  TranscriptSegmentEventSchema,
  ServerEventSchema,
  EntityExtractedEventSchema,
  MatchHistoricalEventSchema,
  IncidentStateEventSchema,
  PipelineHealthEventSchema,
  PostmortemReadyEventSchema,
  StateSuggestedEventSchema,
  SetStateRequestSchema,
} from '../src/events.js';

const valid = {
  type: 'transcript:segment' as const,
  meetingId: '3f8a1c2e-0000-4000-8000-000000000001',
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
  meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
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
    expect(() => EntityExtractedEventSchema.parse({ ...entityEvent, entityType: 'PHONE_NUMBER' })).toThrow();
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
  meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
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
      type: 'meeting:state',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
      seq: '1718040000125-0',
      state: 'MITIGATING',
      since: '2026-08-21T14:40:00.000Z',
      actor: 'user-7',
    });
    expect(parsed.state).toBe('MITIGATING');
  });

  it('allows a null actor, for a system-recorded transition', () => {
    const parsed = IncidentStateEventSchema.parse({
      type: 'meeting:state',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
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
      meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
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
        meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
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
    meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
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

describe('StateSuggestedEventSchema', () => {
  const suggested = {
    type: 'state:suggested',
    meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
    seq: '1718040000950-0',
    suggestedState: 'MITIGATING',
    rationale: 'rolling back',
  };

  it('accepts a suggestion', () => {
    expect(StateSuggestedEventSchema.parse(suggested).suggestedState).toBe('MITIGATING');
  });

  it('is part of the server event union', () => {
    expect(ServerEventSchema.parse(suggested).type).toBe('state:suggested');
  });

  it('rejects one with no rationale', () => {
    // A suggestion the commander cannot judge is an oracle, and §5.3 makes this
    // advisory precisely so it can be judged.
    expect(() => StateSuggestedEventSchema.parse({ ...suggested, rationale: '' })).toThrow();
  });

  it('rejects a state that is not a meeting state', () => {
    expect(() =>
      StateSuggestedEventSchema.parse({ ...suggested, suggestedState: 'ON_FIRE' }),
    ).toThrow();
  });
});

describe('SetStateRequestSchema', () => {
  const request = {
    meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
    state: 'MITIGATING',
    actor: 'priya',
  };

  it('accepts a commander setting the state', () => {
    expect(SetStateRequestSchema.parse(request).state).toBe('MITIGATING');
  });

  it('accepts a null actor, because auth arrives in a later phase', () => {
    expect(SetStateRequestSchema.parse({ ...request, actor: null }).actor).toBeNull();
  });

  it('rejects an unknown state', () => {
    expect(() => SetStateRequestSchema.parse({ ...request, state: 'ON_FIRE' })).toThrow();
  });

  it('rejects a non-uuid meeting id', () => {
    expect(() => SetStateRequestSchema.parse({ ...request, meetingId: 'nope' })).toThrow();
  });
});

describe('notes and meeting type events', () => {
  const ID = '3f8a1c2e-0000-4000-8000-000000000401';

  it('accepts a notes update whose bullets cite the transcript', () => {
    expect(
      ServerEventSchema.safeParse({
        type: 'notes:update',
        meetingId: ID,
        seq: '1-0',
        version: 3,
        notes: { decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }] },
      }).success,
    ).toBe(true);
  });

  it('rejects a bullet with no citation', () => {
    expect(
      ServerEventSchema.safeParse({
        type: 'notes:update',
        meetingId: ID,
        seq: '1-0',
        version: 1,
        notes: { decisions: [{ text: 'Use Postgres', segmentIds: [] }] },
      }).success,
    ).toBe(false);
  });

  it('accepts a meeting type only from the playbooks', () => {
    const event = {
      type: 'meeting:type',
      meetingId: ID,
      seq: '1-0',
      source: 'ai',
      confidence: 0.8,
      reason: 'r',
    };
    expect(ServerEventSchema.safeParse({ ...event, meetingType: 'planning' }).success).toBe(true);
    expect(ServerEventSchema.safeParse({ ...event, meetingType: 'retro' }).success).toBe(false);
  });
});

describe('summary ready event', () => {
  it('accepts a summary:ready event', () => {
    expect(
      ServerEventSchema.safeParse({
        type: 'summary:ready',
        meetingId: '3f8a1c2e-0000-4000-8000-000000000402',
        seq: '1-0',
      }).success,
    ).toBe(true);
  });

  it('accepts a decision as a historical match source', () => {
    expect(
      ServerEventSchema.safeParse({
        type: 'match:historical',
        meetingId: '3f8a1c2e-0000-4000-8000-000000000402',
        seq: '1-0',
        queryId: 'q',
        matches: [
          {
            docId: 'd',
            title: 'Use Postgres',
            similarity: 0.1,
            rootCause: '',
            resolution: 'Use Postgres',
            date: '2026-10-03',
            signals: ['semantic'],
            source: 'DECISION',
          },
        ],
      }).success,
    ).toBe(true);
  });
});

describe('contradiction event', () => {
  const event = {
    type: 'memory:contradiction',
    meetingId: '3f8a1c2e-0000-4000-8000-000000000501',
    seq: '1-0',
    decision: 'Store sessions in Postgres',
    segmentIds: ['s1'],
    relation: 'contradicts',
    reason: 'Sessions were to live in Redis.',
    previous: { docId: 'd1', title: 'Sessions live in Redis', date: '2026-10-03', meetingId: null },
  };

  it('accepts a contradiction with the earlier decision it conflicts with', () => {
    expect(ServerEventSchema.safeParse(event).success).toBe(true);
  });

  it('never carries a consistent pair', () => {
    expect(ServerEventSchema.safeParse({ ...event, relation: 'consistent' }).success).toBe(false);
  });
});
