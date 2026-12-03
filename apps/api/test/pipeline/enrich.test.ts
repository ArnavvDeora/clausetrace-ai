import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { Pool } from 'pg';
import type { ServerEvent, StageLine, TranscriptSegmentEvent } from '@clausetrace/shared';
import { RegexEntityExtractor, compileSoundsLike } from '@clausetrace/nlp';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { createEnricher } from '../../src/pipeline/enrich.js';
import { EMPTY_GLOSSARY } from '../../src/glossary/cache.js';
import type { SearchRequest } from '../../src/retrieval/search.js';
import type { PlaybookId } from '@clausetrace/playbooks';

let pool: Pool;
let orgId: string;
let meetingId: string;
let emitted: ServerEvent[];
let stages: StageLine[];
let requests: SearchRequest[];

const TEXT = 'payment-svc is throwing ERR_5011';

const segment = (over: Partial<TranscriptSegmentEvent> = {}): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId,
  seq: '1-0',
  segmentId: 'seg-1',
  speaker: 'Priya',
  text: TEXT,
  isFinal: true,
  ts: new Date().toISOString(),
  ...over,
});

async function persistSegment(externalId = 'seg-1', seq = '1-0'): Promise<void> {
  await insertSegment(pool, {
    meetingId,
    externalId,
    speaker: 'Priya',
    text: TEXT,
    isFinal: true,
    ts: new Date().toISOString(),
    seq,
  });
}

function enricher(
  matches: Array<{ docId: string; source?: 'MEETING' | 'MINED_PUBLIC' | 'DOCUMENT' }> = [],
  scope?: () => Promise<{ orgId: string; meetingType: PlaybookId }>,
) {
  return createEnricher({
    pool,
    meetingId,
    extractor: new RegexEntityExtractor(),
    keyterms: ['payment-svc'],
    search: async (req) => {
      requests.push(req);
      return matches.map((m) => ({
        docId: m.docId,
        title: 'Pool exhaustion',
        resolution: 'raised the ceiling',
        rootCause: 'pool too small',
        context: 'checkout timed out',
        source: m.source ?? ('MINED_PUBLIC' as const),
        sourceUrl: null,
        meetingId: 'm-old',
        createdAt: '2026-10-03T09:00:00.000Z',
        score: 0.5,
        signals: { entity: 0.5, lexical: null, semantic: null },
      }));
    },
    emit: (event) => emitted.push(event),
    logStage: (line) => stages.push(line),
    ...(scope ? { scope } : {}),
  });
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'enrich-org');
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  meetingId = await createMeeting(pool, { orgId, title: 'Enrich', severity: 'SEV-1' });
  emitted = [];
  stages = [];
  requests = [];
});

describe('prepare', () => {
  it('redacts before anything else can see the text', () => {
    const prepared = enricher().prepare('the key is AKIA1234567890ABCDEF ok');
    expect(prepared.text).not.toContain('AKIA1234567890ABCDEF');
    expect(prepared.redactions).toEqual([{ kind: 'AWS_KEY', count: 1 }]);
  });

  it('repairs a mangled keyterm', () => {
    expect(enricher().prepare('payment svc is down').text).toContain('payment-svc');
  });

  it('leaves clean text alone', () => {
    expect(enricher().prepare('the pool is exhausted').text).toBe('the pool is exhausted');
  });
});

describe('enrich', () => {
  it('emits an entity for what the segment contained', async () => {
    await persistSegment();
    await enricher().enrich([segment()]);

    const entities = emitted.filter((e) => e.type === 'entity:extracted');
    expect(entities.length).toBeGreaterThan(0);
    expect(entities.some((e) => e.type === 'entity:extracted' && e.value === 'ERR_5011')).toBe(true);
  });

  it('carries the ASR segment id in the mention, not the database id', async () => {
    // The browser stores segments under the ASR id; a database uuid here would
    // highlight nothing, silently.
    await persistSegment();
    await enricher().enrich([segment()]);

    const first = emitted.find((e) => e.type === 'entity:extracted');
    expect(first?.type === 'entity:extracted' && first.mentions[0]?.segmentId).toBe('seg-1');
  });

  it('tags each mention with its part of speech in the line it was said in', async () => {
    await persistSegment();
    await enricher().enrich([segment()]);

    const err = emitted.find((e) => e.type === 'entity:extracted' && e.value === 'ERR_5011');
    expect(err?.type === 'entity:extracted' && err.mentions[0]?.pos).toBe('NNP');
  });

  it('ignores an interim segment, which is display-only', async () => {
    await enricher().enrich([segment({ isFinal: false })]);
    expect(emitted).toEqual([]);
  });

  it('emits no health of its own — the queue owns the degrade level', async () => {
    // Two emitters meant two meanings for degradeLevel: "regex is configured" and
    // "the queue is backed up". The queue reports both, as a floor and a depth.
    await persistSegment();
    const e = enricher();
    await e.enrich([segment()]);
    await e.enrich([segment({ seq: '2-0' })]);

    expect(emitted.filter((x) => x.type === 'pipeline:health')).toHaveLength(0);
  });

  it('queries retrieval on a material change and emits the matches', async () => {
    await persistSegment();
    await enricher([{ docId: 'd-1' }]).enrich([segment()]);

    const matches = emitted.filter((e) => e.type === 'match:historical');
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ type: 'match:historical' });
  });

  it('does not query again for a segment that adds nothing new', async () => {
    await persistSegment();
    const e = enricher([{ docId: 'd-1' }]);
    await e.enrich([segment()], undefined, 1_000);
    await e.enrich([segment({ seq: '2-0' })], undefined, 3_500);

    expect(emitted.filter((x) => x.type === 'match:historical')).toHaveLength(1);
  });

  it('times the stages the latency budget names', async () => {
    // The stage lines are the only evidence that the budget holds; without them
    // the report has nothing to aggregate.
    await persistSegment();
    await enricher([{ docId: 'd-1' }]).enrich([segment()]);

    expect(stages.map((s) => s.stage)).toEqual(['ner', 'retrieval']);
    expect(stages.every((s) => s.meetingId === meetingId)).toBe(true);
  });

  it('marks the ner stage degraded when the fallback extractor is in use', async () => {
    await persistSegment();
    await enricher().enrich([segment()]);

    expect(stages.find((s) => s.stage === 'ner')?.degradeLevel).toBe(1);
  });

  it('suggests a state when the room says what it is doing', async () => {
    await persistSegment();
    await enricher().enrich([segment({ text: "we're rolling back the deploy" })]);

    const suggested = emitted.filter((e) => e.type === 'state:suggested');
    expect(suggested).toHaveLength(1);
    expect(suggested[0]).toMatchObject({
      meetingId,
      suggestedState: 'MITIGATING',
      rationale: 'rolling back',
    });
  });

  it('suggests nothing for ordinary chatter', async () => {
    // Advisory means advisory: a suggestion on every segment is noise, and noise
    // beside the one control the commander has is worse than silence.
    await persistSegment();
    await enricher().enrich([segment({ text: 'can everyone hear me okay' })]);

    expect(emitted.some((e) => e.type === 'state:suggested')).toBe(false);
  });

  it('never changes the state itself', async () => {
    await persistSegment();
    await enricher().enrich([segment({ text: 'okay, calling it resolved' })]);

    // Appendix A: human-set, LLM-suggested. An enricher that emitted meeting:state
    // would be auto-inference, which was rejected because it fails visibly.
    expect(emitted.some((e) => e.type === 'meeting:state')).toBe(false);
  });

  it('extracts from a coalesced batch, keeping each mention on its own segment', async () => {
    // Under load the worker hands several segments to one extraction call. A batch
    // that lost track of which segment a mention came from would highlight the
    // wrong line, silently.
    await persistSegment('seg-1', '1-0');
    await persistSegment('seg-2', '2-0');

    await enricher().enrich([
      segment(),
      segment({ segmentId: 'seg-2', seq: '2-0', text: 'pg-primary is at max connections' }),
    ]);

    const entities = emitted.filter((e) => e.type === 'entity:extracted');
    const segmentIds = entities.flatMap((e) =>
      e.type === 'entity:extracted' ? e.mentions.map((m) => m.segmentId) : [],
    );
    expect(new Set(segmentIds)).toEqual(new Set(['seg-1', 'seg-2']));
  });

  it('extracts but does not search when retrieval is suspended', async () => {
    // Level 2. Entities are what the transcript highlights; retrieval is a round
    // trip whose results replace wholesale, so its staleness costs one panel.
    await persistSegment();
    await enricher([{ docId: 'd-1' }]).enrich([segment()], { retrieval: false });

    expect(emitted.some((e) => e.type === 'entity:extracted')).toBe(true);
    expect(emitted.some((e) => e.type === 'match:historical')).toBe(false);
  });

  it('carries a match provenance through to the browser', async () => {
    // The rail labels a match "Ours" or "Public". This was hardcoded to public, so
    // the system's own memory came back looking like somebody else's blog post —
    // which is the one thing the whole loop exists to demonstrate.
    await persistSegment();
    await enricher([{ docId: 'd-1', source: 'MEETING' }]).enrich([segment()]);

    const match = emitted.find((e) => e.type === 'match:historical');
    expect(match?.type === 'match:historical' && match.matches[0]?.source).toBe('MEETING');
  });

  it('survives a retrieval failure without losing the entities', async () => {
    await persistSegment();
    const e = createEnricher({
      pool,
      meetingId,
      extractor: new RegexEntityExtractor(),
      keyterms: [],
      search: async () => {
        throw new Error('retrieval is down');
      },
      emit: (event) => emitted.push(event),
      onError: () => undefined,
    });

    await e.enrich([segment()]);

    expect(emitted.some((x) => x.type === 'entity:extracted')).toBe(true);
    expect(emitted.some((x) => x.type === 'match:historical')).toBe(false);
  });
});

describe('memory scope', () => {
  it('carries the root cause and the date of each match', async () => {
    await persistSegment();
    await enricher([{ docId: 'd-1' }]).enrich([segment()]);
    const match = emitted.find((e) => e.type === 'match:historical');
    expect(match?.type === 'match:historical' && match.matches[0]).toMatchObject({
      rootCause: 'pool too small',
      date: '2026-10-03',
    });
  });

  it('searches only the team’s memory the playbook allows, never the meeting itself', async () => {
    await persistSegment();
    await enricher([], async () => ({ orgId, meetingType: 'planning' })).enrich([segment()]);
    expect(requests[0]!.scope).toEqual({
      orgId,
      excludeMeetingId: meetingId,
      sources: ['MEETING', 'DECISION', 'DOCUMENT'],
    });
  });

  it('lets incidents draw on the public corpus as well', async () => {
    await persistSegment();
    await enricher([], async () => ({ orgId, meetingType: 'incident' })).enrich([segment()]);
    expect(requests[0]!.scope!.sources).toEqual([
      'MINED_PUBLIC',
      'SYNTHETIC',
      'AUTHORED',
      'MEETING',
      'DECISION',
      'DOCUMENT',
    ]);
  });

  it('suggests lifecycle states only in incidents', async () => {
    await persistSegment();
    await enricher([], async () => ({ orgId, meetingType: 'planning' })).enrich([
      segment({ text: 'okay we are rolling back now' }),
    ]);
    expect(emitted.some((e) => e.type === 'state:suggested')).toBe(false);
  });

  it('still suggests them in an incident', async () => {
    await persistSegment();
    await enricher([], async () => ({ orgId, meetingType: 'incident' })).enrich([
      segment({ text: 'okay we are rolling back now' }),
    ]);
    expect(emitted.some((e) => e.type === 'state:suggested')).toBe(true);
  });
});

describe('match provenance', () => {
  it('sends a document’s passage as the match resolution', async () => {
    await persistSegment();
    await enricher([{ docId: 'd-1', source: 'DOCUMENT' }]).enrich([segment()]);
    const match = emitted.find((e) => e.type === 'match:historical');
    expect(match?.type === 'match:historical' && match.matches[0]?.resolution).toBe('checkout timed out');
    expect(match?.type === 'match:historical' && match.matches[0]?.rootCause).toBe('');
  });

  it('says which meeting a match came from', async () => {
    await persistSegment();
    await enricher([{ docId: 'd-1' }]).enrich([segment()]);
    const match = emitted.find((e) => e.type === 'match:historical');
    expect(match?.type === 'match:historical' && match.matches[0]?.meetingId).toBe('m-old');
  });
});

describe('team sounds-like in prepare()', () => {
  it('repairs with this meeting’s team glossary, and only that one', () => {
    const base = { pool, meetingId, extractor: new RegexEntityExtractor(), keyterms: [], search: async () => [], emit: () => undefined };
    const ours = createEnricher({
      ...base,
      teamGlossary: () => ({ terms: ['cart'], rules: compileSoundsLike([{ term: 'cart', soundsLike: ['card'] }]) }),
    });
    const theirs = createEnricher({ ...base, teamGlossary: () => EMPTY_GLOSSARY });
    const none = createEnricher(base);
    expect(ours.prepare('the card total is wrong').text).toBe('the cart total is wrong');
    expect(theirs.prepare('the card total is wrong').text).toBe('the card total is wrong');
    expect(none.prepare('the card total is wrong').text).toBe('the card total is wrong');
  });
  it('falls back to the built-in repair, and logs once, when the team glossary throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const e = createEnricher({
        pool, meetingId, extractor: new RegexEntityExtractor(), keyterms: ['payment-svc'], search: async () => [], emit: () => undefined,
        teamGlossary: () => { throw new Error('bad rule'); },
      });
      expect(e.prepare('the payment svc and engine x').text).toBe('the payment-svc and Nginx');
      e.prepare('again');
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
