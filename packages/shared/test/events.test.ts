import { describe, it, expect } from 'vitest';
import { TranscriptSegmentEventSchema, ServerEventSchema } from '../src/events.js';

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
