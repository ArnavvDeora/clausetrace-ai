import { describe, it, expect, vi } from 'vitest';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { startEnrichmentQueue } from '../../src/pipeline/queue.js';

const segment = (segmentId: string): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId: '3f8a1c2e-0000-4000-8000-000000000010',
  seq: `1-${segmentId}`,
  segmentId,
  speaker: 'Priya',
  text: 'payment-svc is throwing ERR_5011',
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
});

/** Lets the worker pick up what has been enqueued so far. */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A promise the test resolves when it chooses, so nothing depends on a timer. */
function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe('startEnrichmentQueue', () => {
  it('returns from enqueue without waiting for enrichment', async () => {
    // This is the bug the queue exists to fix: enrichment awaited inline meant the
    // next segment's transcript waited on the previous segment's LLM call.
    const held = gate();
    const queue = startEnrichmentQueue({ enrich: () => held.promise });

    queue.enqueue(segment('a'));
    queue.enqueue(segment('b'));
    expect(queue.depth()).toBeGreaterThan(0);

    held.open();
    await queue.idle();
    await queue.stop();
  });

  it('enriches a single segment as a batch of one', async () => {
    const enrich = vi.fn(async () => undefined);
    const queue = startEnrichmentQueue({ enrich });

    queue.enqueue(segment('a'));
    await queue.idle();

    expect(enrich).toHaveBeenCalledTimes(1);
    expect(enrich.mock.calls[0]?.[0].map((s: TranscriptSegmentEvent) => s.segmentId)).toEqual([
      'a',
    ]);
    await queue.stop();
  });

  it('coalesces whatever is already waiting into one call', async () => {
    const held = gate();
    const batches: string[][] = [];
    let first = true;
    const queue = startEnrichmentQueue({
      enrich: async (events) => {
        batches.push(events.map((e) => e.segmentId));
        // Hold the first call open so the rest pile up behind it.
        if (first) {
          first = false;
          await held.promise;
        }
      },
    });

    queue.enqueue(segment('a'));
    // The worker has to reach 'a' before the rest arrive; enqueued in one tick they
    // would all be waiting already, which is coalescing working, not failing.
    await tick();
    for (const id of ['b', 'c', 'd']) queue.enqueue(segment(id));
    held.open();
    await queue.idle();

    expect(batches[0]).toEqual(['a']);
    expect(batches[1]).toEqual(['b', 'c', 'd']);
    await queue.stop();
  });

  it('caps a batch, so one call cannot grow without bound', async () => {
    const held = gate();
    const sizes: number[] = [];
    let first = true;
    const queue = startEnrichmentQueue({
      enrich: async (events) => {
        sizes.push(events.length);
        if (first) {
          first = false;
          await held.promise;
        }
      },
    });

    queue.enqueue(segment('first'));
    await tick();
    for (let i = 0; i < 25; i += 1) queue.enqueue(segment(`s${i}`));
    held.open();
    await queue.idle();

    expect(Math.max(...sizes)).toBeLessThanOrEqual(10);
    await queue.stop();
  });

  it('keeps draining after an enrichment throws', async () => {
    // Enrichment sits on top of a transcript that is already on screen. One failure
    // degrades context; a worker that died would end it for the rest of the call.
    const seen: string[] = [];
    const queue = startEnrichmentQueue({
      enrich: async (events) => {
        const id = events[0]!.segmentId;
        seen.push(id);
        if (id === 'a') throw new Error('extractor down');
      },
      onError: () => undefined,
    });

    queue.enqueue(segment('a'));
    await queue.idle();
    queue.enqueue(segment('b'));
    await queue.idle();

    expect(seen).toEqual(['a', 'b']);
    await queue.stop();
  });

  it('reports the failure rather than swallowing it', async () => {
    const errors: unknown[] = [];
    const queue = startEnrichmentQueue({
      enrich: async () => {
        throw new Error('extractor down');
      },
      onError: (err) => errors.push(err),
    });

    queue.enqueue(segment('a'));
    await queue.idle();

    expect(errors).toHaveLength(1);
    await queue.stop();
  });
});

describe('the ladder', () => {
  it('starts at level 0', () => {
    const queue = startEnrichmentQueue({ enrich: async () => undefined });
    expect(queue.level()).toBe(0);
    void queue.stop();
  });

  it('climbs when the queue backs up, and announces it once', async () => {
    const held = gate();
    const levels: number[] = [];
    const queue = startEnrichmentQueue({
      enrich: () => held.promise,
      onLevel: (level) => levels.push(level),
    });

    for (let i = 0; i < 15; i += 1) queue.enqueue(segment(`s${i}`));

    // Announced on change, not per item — fifteen segments must not mean fifteen
    // health events on every connected client.
    expect(levels).toEqual([1]);
    expect(queue.level()).toBe(1);

    held.open();
    await queue.idle();
    await queue.stop();
  });

  it('reaches level 2 when it backs up further', async () => {
    const held = gate();
    const queue = startEnrichmentQueue({ enrich: () => held.promise });

    for (let i = 0; i < 40; i += 1) queue.enqueue(segment(`s${i}`));
    expect(queue.level()).toBe(2);

    held.open();
    await queue.idle();
    await queue.stop();
  });

  it('comes back down, because a pill that can only go red is a pill nobody trusts', async () => {
    const held = gate();
    const levels: number[] = [];
    const queue = startEnrichmentQueue({
      enrich: () => held.promise,
      onLevel: (level) => levels.push(level),
    });

    for (let i = 0; i < 15; i += 1) queue.enqueue(segment(`s${i}`));
    held.open();
    await queue.idle();

    expect(levels).toEqual([1, 0]);
    await queue.stop();
  });

  it('suspends retrieval at level 2 and not before', async () => {
    const held = gate();
    const policies: boolean[] = [];
    let first = true;
    const queue = startEnrichmentQueue({
      enrich: async (_events, policy) => {
        policies.push(policy.retrieval);
        if (first) {
          first = false;
          await held.promise;
        }
      },
    });

    queue.enqueue(segment('a'));
    await tick();
    for (let i = 0; i < 40; i += 1) queue.enqueue(segment(`s${i}`));
    held.open();
    await queue.idle();

    expect(policies[0]).toBe(true);
    expect(policies[1]).toBe(false);
    await queue.stop();
  });
});
