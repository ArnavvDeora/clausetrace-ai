import { describe, it, expect, beforeEach } from 'vitest';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { applyEvent, emptyState, useIncidentStore } from '../src/store/incidentStore.js';

const ev = (
  segmentId: string,
  seq: string,
  text: string,
  isFinal = true,
): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId: '3f8a1c2e-0000-4000-8000-000000000010',
  seq,
  segmentId,
  speaker: 'Priya',
  text,
  isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

describe('applyEvent', () => {
  it('appends a new segment and advances lastSeq', () => {
    const s = applyEvent(emptyState(), ev('a', '100-0', 'one'));
    expect(s.segments).toHaveLength(1);
    expect(s.lastSeq).toBe('100-0');
  });

  it('is idempotent — replaying the same event changes nothing', () => {
    const once = applyEvent(emptyState(), ev('a', '100-0', 'one'));
    const twice = applyEvent(once, ev('a', '100-0', 'one'));
    expect(twice.segments).toHaveLength(1);
  });

  it('upserts by segmentId so a final replaces its interim', () => {
    let s = applyEvent(emptyState(), ev('a', '100-0', 'chec…', false));
    s = applyEvent(s, ev('a', '101-0', 'checkout is down', true));
    expect(s.segments).toHaveLength(1);
    expect(s.segments[0]!.text).toBe('checkout is down');
    expect(s.segments[0]!.isFinal).toBe(true);
  });

  it('keeps segments ordered by seq even when they arrive out of order', () => {
    let s = applyEvent(emptyState(), ev('b', '102-0', 'two'));
    s = applyEvent(s, ev('a', '101-0', 'one'));
    expect(s.segments.map((x) => x.segmentId)).toEqual(['a', 'b']);
  });

  it('never lowers lastSeq when an older event arrives late', () => {
    let s = applyEvent(emptyState(), ev('b', '102-0', 'two'));
    s = applyEvent(s, ev('a', '101-0', 'one'));
    expect(s.lastSeq).toBe('102-0');
  });
});

describe('useIncidentStore buffering', () => {
  beforeEach(() => {
    useIncidentStore.getState().reset();
  });

  it('does not change state until flush is called', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'one'));
    useIncidentStore.getState().enqueue(ev('b', '101-0', 'two'));
    expect(useIncidentStore.getState().segments).toHaveLength(0);
  });

  it('applies every buffered event in one flush', () => {
    useIncidentStore.getState().enqueue(ev('a', '100-0', 'one'));
    useIncidentStore.getState().enqueue(ev('b', '101-0', 'two'));
    useIncidentStore.getState().flush();
    expect(useIncidentStore.getState().segments).toHaveLength(2);
    expect(useIncidentStore.getState().lastSeq).toBe('101-0');
  });

  it('flushing an empty buffer is a no-op', () => {
    useIncidentStore.getState().flush();
    expect(useIncidentStore.getState().segments).toHaveLength(0);
  });
});
