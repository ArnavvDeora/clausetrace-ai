import { describe, it, expect, vi } from 'vitest';
import type { ServerEvent } from '@clausetrace/shared';
import { asrHealthEvent } from '../../src/pipeline/asr-health.js';

const incidentId = '3f8a1c2e-0000-4000-8000-000000000040';

describe('asrHealthEvent', () => {
  it('turns a DOWN report into a health event for that room', () => {
    const event = asrHealthEvent({ incidentId, status: 'DOWN', reason: 'socket closed' }, '5-0');

    expect(event).toMatchObject({
      type: 'pipeline:health',
      incidentId,
      stage: 'asr',
      status: 'DOWN',
    });
  });

  it('reports level 4, which is what DOWN means on the ladder', () => {
    const event = asrHealthEvent({ incidentId, status: 'DOWN', reason: null }, '5-0');
    expect(event.degradeLevel).toBe(4);
  });

  it('turns a recovery into level 0', () => {
    // A pill that can go red and never green is a pill nobody trusts, and ASR coming
    // back is the case where that matters most.
    const event = asrHealthEvent({ incidentId, status: 'OK', reason: null }, '6-0');
    expect(event).toMatchObject({ status: 'OK', degradeLevel: 0 });
  });

  it('carries the stream id as the seq, so replay ordering holds', () => {
    expect(asrHealthEvent({ incidentId, status: 'DOWN', reason: null }, '7-0').seq).toBe('7-0');
  });

  it('produces an event the shared union accepts', async () => {
    const { ServerEventSchema } = await import('@clausetrace/shared');
    const event: ServerEvent = asrHealthEvent({ incidentId, status: 'DOWN', reason: null }, '8-0');
    expect(() => ServerEventSchema.parse(event)).not.toThrow();
  });
});
