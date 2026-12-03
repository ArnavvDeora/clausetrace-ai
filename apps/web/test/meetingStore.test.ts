import { describe, it, expect, beforeEach } from 'vitest';
import type { ServerEvent, TranscriptSegmentEvent } from '@clausetrace/shared';
import { applyEvent, emptyState, useMeetingStore } from '../src/store/meetingStore.js';

const ev = (
  segmentId: string,
  seq: string,
  text: string,
  isFinal = true,
): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId: '3f8a1c2e-0000-4000-8000-000000000010',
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

describe('useMeetingStore buffering', () => {
  beforeEach(() => {
    useMeetingStore.getState().reset();
  });

  it('does not change state until flush is called', () => {
    useMeetingStore.getState().enqueue(ev('a', '100-0', 'one'));
    useMeetingStore.getState().enqueue(ev('b', '101-0', 'two'));
    expect(useMeetingStore.getState().segments).toHaveLength(0);
  });

  it('applies every buffered event in one flush', () => {
    useMeetingStore.getState().enqueue(ev('a', '100-0', 'one'));
    useMeetingStore.getState().enqueue(ev('b', '101-0', 'two'));
    useMeetingStore.getState().flush();
    expect(useMeetingStore.getState().segments).toHaveLength(2);
    expect(useMeetingStore.getState().lastSeq).toBe('101-0');
  });

  it('flushing an empty buffer is a no-op', () => {
    useMeetingStore.getState().flush();
    expect(useMeetingStore.getState().segments).toHaveLength(0);
  });
});


const entity = (entityId: string, value: string, segmentId: string) => ({
  type: 'entity:extracted' as const,
  meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq: '1718040000200-0',
  entityId,
  entityType: 'ERROR_CODE' as const,
  value,
  confidence: 0.9,
  mentions: [{ segmentId, charStart: 0, charEnd: 8 }],
});

describe('applyEvent — entities', () => {
  it('adds an extracted entity', () => {
    const state = applyEvent(emptyState(), entity('e-1', 'ERR_5011', 's-1'));
    expect(state.entities).toHaveLength(1);
    expect(state.entities[0]?.value).toBe('ERR_5011');
  });

  it('upserts by entityId, so a replayed entity does not duplicate', () => {
    let state = applyEvent(emptyState(), entity('e-1', 'ERR_5011', 's-1'));
    state = applyEvent(state, entity('e-1', 'ERR_5011', 's-1'));
    expect(state.entities).toHaveLength(1);
  });

  it('indexes mentions by segment so the transcript can highlight without scanning', () => {
    const state = applyEvent(emptyState(), entity('e-1', 'ERR_5011', 's-1'));
    expect(state.mentionsBySegment['s-1']).toEqual([
      // The entity id travels with the mention so the transcript can tell whether it
      // is the one being followed without looking anything up.
      { segmentId: 's-1', charStart: 0, charEnd: 8, entityType: 'ERROR_CODE', entityId: 'e-1' },
    ]);
  });

  it('rebuilds the mention index on upsert rather than appending to it', () => {
    let state = applyEvent(emptyState(), entity('e-1', 'ERR_5011', 's-1'));
    state = applyEvent(state, entity('e-1', 'ERR_5011', 's-1'));
    expect(state.mentionsBySegment['s-1']).toHaveLength(1);
  });
});

const matchEvent = (queryId: string, docId: string) => ({
  type: 'match:historical' as const,
  meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq: '1718040000300-0',
  queryId,
  matches: [
    {
      docId,
      title: 'Pool exhaustion',
      similarity: 0.8,
      rootCause: 'halved pool',
      resolution: 'raised the ceiling',
      date: '2024-03-11T09:00:00.000Z',
      signals: ['semantic'],
      source: 'MINED_PUBLIC' as const,
    },
  ],
});

describe('applyEvent — matches', () => {
  it('replaces the match list rather than appending to it', () => {
    let state = applyEvent(emptyState(), matchEvent('q-1', 'd-1'));
    state = applyEvent(state, matchEvent('q-2', 'd-2'));
    expect(state.matches).toHaveLength(1);
    expect(state.matches[0]?.docId).toBe('d-2');
  });

  it('accepts an empty result set as a real answer', () => {
    let state = applyEvent(emptyState(), matchEvent('q-1', 'd-1'));
    state = applyEvent(state, { ...matchEvent('q-2', 'd-2'), matches: [] });
    expect(state.matches).toEqual([]);
  });
});

describe('applyEvent — state and health', () => {
  const meta = {
    id: '3f8a1c2e-0000-4000-8000-000000000011',
    orgId: '3f8a1c2e-0000-4000-8000-0000000000a1',
    title: 'Checkout failures',
    severity: 'SEV-1',
    state: 'DETECTED' as const,
    createdAt: '2026-08-21T14:30:00.000Z',
  };

  it('records an authoritative state change', () => {
    const state = applyEvent(
      { ...emptyState(), meeting: meta },
      {
        type: 'meeting:state',
        meetingId: meta.id,
        seq: '1718040000400-0',
        state: 'MITIGATING',
        since: '2026-08-21T14:40:00.000Z',
        actor: 'user-7',
      },
    );
    expect(state.meeting?.state).toBe('MITIGATING');
  });

  it('ignores a state event that arrives before the meeting is loaded', () => {
    const state = applyEvent(emptyState(), {
      type: 'meeting:state',
      meetingId: meta.id,
      seq: '1718040000400-0',
      state: 'MITIGATING',
      since: '2026-08-21T14:40:00.000Z',
      actor: null,
    });
    expect(state.meeting).toBeNull();
  });

  it('records pipeline health', () => {
    const state = applyEvent(emptyState(), {
      type: 'pipeline:health',
      meetingId: meta.id,
      seq: '1718040000500-0',
      stage: 'ner',
      status: 'DEGRADED',
      degradeLevel: 1,
    });
    expect(state.health?.stage).toBe('ner');
  });

  it('lets a socket state event win over a later metadata fetch', () => {
    // The fetch may have been in flight while the event arrived; the event is fresher.
    useMeetingStore.getState().reset();
    useMeetingStore.getState().enqueue({
      type: 'meeting:state',
      meetingId: meta.id,
      seq: '1718040000600-0',
      state: 'MITIGATING',
      since: '2026-08-09T14:30:00.000Z',
      actor: 'priya',
    });
    useMeetingStore.getState().flush();
    useMeetingStore.getState().setMeeting(meta);
    expect(useMeetingStore.getState().meeting?.state).toBe('MITIGATING');
  });
});

describe('applyEvent — postmortem', () => {
  it('records the post-mortem id when closure finishes', () => {
    const state = applyEvent(emptyState(), {
      type: 'postmortem:ready',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
      seq: '1718040000900-0',
      postmortemId: 'pm-1',
    });
    expect(state.postmortemId).toBe('pm-1');
  });

  it('has no post-mortem until one is announced', () => {
    expect(emptyState().postmortemId).toBeNull();
  });
});

describe('meeting lifecycle state', () => {
  const meetingId = '3f8a1c2e-0000-4000-8000-000000000010';
  const stateEvent = (state: 'MITIGATING' | 'RESOLVED', seq = '400-0') =>
    ({
      type: 'meeting:state' as const,
      meetingId,
      seq,
      state,
      since: '2026-08-09T14:30:00.000Z',
      actor: 'priya',
    }) as const;

  it('records the state even before the meeting metadata has loaded', () => {
    // On resync the state arrives over the socket while the HTTP fetch may still be
    // in flight. Dropping it there is precisely the silent context loss that
    // acceptance criterion 8 is about.
    const s = applyEvent(emptyState(), stateEvent('MITIGATING'));
    expect(s.lifecycleState).toBe('MITIGATING');
  });

  it('applies to the metadata too, once it exists', () => {
    const withMeta = {
      ...emptyState(),
      meeting: {
        id: meetingId,
        orgId: '3f8a1c2e-0000-4000-8000-0000000000a1',
        title: 'Checkout down',
        severity: 'SEV-1',
        state: 'DETECTED' as const,
        createdAt: '2026-08-09T14:00:00.000Z',
      },
    };
    expect(applyEvent(withMeta, stateEvent('MITIGATING')).meeting?.state).toBe('MITIGATING');
  });

  it('clears a pending click when the authoritative event arrives', () => {
    const pending = { ...emptyState(), pendingState: 'MITIGATING' as const };
    expect(applyEvent(pending, stateEvent('MITIGATING')).pendingState).toBeNull();
  });

  it('is idempotent on a replayed duplicate', () => {
    const once = applyEvent(emptyState(), stateEvent('MITIGATING'));
    expect(applyEvent(once, stateEvent('MITIGATING'))).toEqual(once);
  });

  it('records a suggestion without changing the state', () => {
    // Appendix A: human-set, LLM-suggested. A suggestion that moved the state would
    // be auto-inference under another name.
    const s = applyEvent(emptyState(), {
      type: 'state:suggested',
      meetingId,
      seq: '401-0',
      suggestedState: 'RESOLVED',
      rationale: 'calling it resolved',
    });

    expect(s.suggestion).toMatchObject({ state: 'RESOLVED', rationale: 'calling it resolved' });
    expect(s.lifecycleState).toBeNull();
  });

  it('drops a suggestion once the state it suggested has been set', () => {
    const suggested = applyEvent(emptyState(), {
      type: 'state:suggested',
      meetingId,
      seq: '401-0',
      suggestedState: 'MITIGATING',
      rationale: 'rolling back',
    });
    expect(applyEvent(suggested, stateEvent('MITIGATING')).suggestion).toBeNull();
  });

  it('keeps a suggestion that points somewhere else', () => {
    const suggested = applyEvent(emptyState(), {
      type: 'state:suggested',
      meetingId,
      seq: '401-0',
      suggestedState: 'RESOLVED',
      rationale: 'calling it resolved',
    });
    expect(applyEvent(suggested, stateEvent('MITIGATING')).suggestion?.state).toBe('RESOLVED');
  });

  it('marks a state pending through the store, so the click is visible', () => {
    useMeetingStore.getState().reset();
    useMeetingStore.getState().markPending('MONITORING');
    expect(useMeetingStore.getState().pendingState).toBe('MONITORING');
  });
});

describe('entity focus', () => {
  beforeEach(() => useMeetingStore.getState().reset());

  it('starts with nothing focused', () => {
    expect(useMeetingStore.getState().focusedEntityId).toBeNull();
  });

  it('focuses an entity', () => {
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    expect(useMeetingStore.getState().focusedEntityId).toBe('ERROR_CODE:ERR_5011');
  });

  it('clears when the same entity is chosen twice', () => {
    // The chip is the toggle. A focus you can enter and not leave is a trap.
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    expect(useMeetingStore.getState().focusedEntityId).toBeNull();
  });

  it('replaces the focus when a different entity is chosen', () => {
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    useMeetingStore.getState().focusEntity('SERVICE_NAME:payment-svc');
    expect(useMeetingStore.getState().focusedEntityId).toBe('SERVICE_NAME:payment-svc');
  });

  it('clears explicitly on null', () => {
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    useMeetingStore.getState().focusEntity(null);
    expect(useMeetingStore.getState().focusedEntityId).toBeNull();
  });

  it('is cleared by a reset, so a new meeting starts unfocused', () => {
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    useMeetingStore.getState().reset();
    expect(useMeetingStore.getState().focusedEntityId).toBeNull();
  });
});

describe('notes and meeting type', () => {
  const ID = '3f8a1c2e-0000-4000-8000-000000000010';

  it('keeps the newest notes and ignores an older version arriving late', () => {
    const update = (version: number, text: string): ServerEvent => ({
      type: 'notes:update',
      meetingId: ID,
      seq: `${version}-0`,
      version,
      notes: { decisions: [{ text, segmentIds: ['s1'] }] },
    });
    const state = [update(2, 'newer'), update(1, 'older')].reduce(applyEvent, emptyState());
    expect(state.notes?.sections.decisions?.[0]?.text).toBe('newer');
  });

  it('records the meeting type with its source and confidence', () => {
    const state = applyEvent(emptyState(), {
      type: 'meeting:type',
      meetingId: ID,
      seq: '1-0',
      meetingType: 'standup',
      source: 'ai',
      confidence: 0.9,
      reason: 'round of updates',
    });
    expect(state.meetingType).toEqual({
      type: 'standup',
      source: 'ai',
      confidence: 0.9,
      reason: 'round of updates',
    });
  });
});

describe('summary ready', () => {
  it('marks the summary as ready', () => {
    const state = applyEvent(emptyState(), {
      type: 'summary:ready',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000010',
      seq: '1-0',
    });
    expect(state.summaryReady).toBe(true);
  });
});

describe('contradictions', () => {
  const contradiction = (docId: string): ServerEvent => ({
    type: 'memory:contradiction',
    meetingId: '3f8a1c2e-0000-4000-8000-000000000010',
    seq: '1-0',
    decision: 'Store sessions in Postgres',
    segmentIds: ['s1'],
    relation: 'contradicts',
    reason: 'r',
    previous: { docId, title: 't', date: '2026-10-03', meetingId: null, kind: 'decision', locator: null, excerpt: null },
  });

  it('keeps one card per pair, however often it is re-sent', () => {
    const state = [contradiction('d1'), contradiction('d1'), contradiction('d2')].reduce(
      applyEvent,
      emptyState(),
    );
    expect(state.contradictions.map((c) => c.previous.docId)).toEqual(['d1', 'd2']);
  });
});

describe('citation highlight', () => {
  it('lights up the cited lines, and the same bullet again turns them off', () => {
    useMeetingStore.getState().reset();
    useMeetingStore.getState().highlightSegments(['s1', 's2']);
    expect(useMeetingStore.getState().highlightedSegmentIds).toEqual(['s1', 's2']);
    useMeetingStore.getState().highlightSegments(['s1', 's2']);
    expect(useMeetingStore.getState().highlightedSegmentIds).toEqual([]);
  });
});

describe('brief and agenda', () => {
  const M = '3f8a1c2e-0000-4000-8000-000000000001';
  it('keeps the brief and replaces the agenda wholesale', () => {
    let s = emptyState();
    s = applyEvent(s, {
      type: 'brief:ready',
      meetingId: M,
      seq: '0-5',
      brief: {
        topic: 't',
        headline: 'h',
        points: [],
        openQuestions: [],
        notCovered: [],
        suggestedAgenda: [],
        sources: [],
        generatedBy: 'empty',
      },
    });
    s = applyEvent(s, {
      type: 'agenda:update',
      meetingId: M,
      seq: '1-0',
      items: [{ text: 'a', status: 'pending', segmentIds: [] }],
    });
    s = applyEvent(s, {
      type: 'agenda:update',
      meetingId: M,
      seq: '2-0',
      items: [{ text: 'a', status: 'decided', segmentIds: ['s1'] }],
    });
    expect(s.brief?.headline).toBe('h');
    expect(s.agenda).toEqual([{ text: 'a', status: 'decided', segmentIds: ['s1'] }]);
  });
});

describe('meeting:closed and meeting:title in the reducer (snapshot replay)', () => {
  const closed = (closedAt: string, seq: string): ServerEvent =>
    ({ type: 'meeting:closed', meetingId: 'm1', seq, closedAt, reason: 'user' }) as ServerEvent;

  it('sets closedAt, and a later replay never moves it', () => {
    let s = applyEvent(emptyState(), closed('2026-12-01T08:07:03.000Z', '200-0'));
    expect(s.closedAt).toBe('2026-12-01T08:07:03.000Z');
    s = applyEvent(s, closed('2026-12-01T09:00:00.000Z', '201-0'));
    expect(s.closedAt).toBe('2026-12-01T08:07:03.000Z');
  });

  it('takes the server title', () => {
    const s = applyEvent(emptyState(), { type: 'meeting:title', meetingId: 'm1', seq: '202-0', title: 'Auth tokens and checkout latency' } as ServerEvent);
    expect(s.liveTitle).toBe('Auth tokens and checkout latency');
  });
});

describe('setHighlightedSegments', () => {
  it('sets the highlight and keeps it when applied again, unlike the bullet toggle', () => {
    useMeetingStore.getState().setHighlightedSegments(['s7']);
    useMeetingStore.getState().setHighlightedSegments(['s7']);
    expect(useMeetingStore.getState().highlightedSegmentIds).toEqual(['s7']);
    useMeetingStore.getState().highlightSegments(['s7']);
    expect(useMeetingStore.getState().highlightedSegmentIds).toEqual([]);
  });
});
