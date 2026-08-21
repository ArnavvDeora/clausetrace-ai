import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { ServerEvent, StageLine, TranscriptSegmentEvent } from '@clausetrace/shared';
import { RegexEntityExtractor } from '@clausetrace/nlp';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { insertSegment } from '../../src/db/segments.js';
import { createEnricher } from '../../src/pipeline/enrich.js';

let pool: Pool;
let orgId: string;
let incidentId: string;
let emitted: ServerEvent[];
let stages: StageLine[];

const TEXT = 'payment-svc is throwing ERR_5011';

const segment = (over: Partial<TranscriptSegmentEvent> = {}): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  incidentId,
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
    incidentId,
    externalId,
    speaker: 'Priya',
    text: TEXT,
    isFinal: true,
    ts: new Date().toISOString(),
    seq,
  });
}

function enricher(matches: Array<{ docId: string; source?: 'INCIDENT' | 'MINED_PUBLIC' }> = []) {
  return createEnricher({
    pool,
    incidentId,
    extractor: new RegexEntityExtractor(),
    keyterms: ['payment-svc'],
    search: async () =>
      matches.map((m) => ({
        docId: m.docId,
        title: 'Pool exhaustion',
        resolution: 'raised the ceiling',
        source: m.source ?? ('MINED_PUBLIC' as const),
        sourceUrl: null,
        score: 0.5,
        signals: { entity: 0.5, lexical: null, semantic: null },
      })),
    emit: (event) => emitted.push(event),
    logStage: (line) => stages.push(line),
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
  incidentId = await createIncident(pool, { orgId, title: 'Enrich', severity: 'SEV-1' });
  emitted = [];
  stages = [];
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
    expect(stages.every((s) => s.incidentId === incidentId)).toBe(true);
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
      incidentId,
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

    // Appendix A: human-set, LLM-suggested. An enricher that emitted incident:state
    // would be auto-inference, which was rejected because it fails visibly.
    expect(emitted.some((e) => e.type === 'incident:state')).toBe(false);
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
    await enricher([{ docId: 'd-1', source: 'INCIDENT' }]).enrich([segment()]);

    const match = emitted.find((e) => e.type === 'match:historical');
    expect(match?.type === 'match:historical' && match.matches[0]?.source).toBe('INCIDENT');
  });

  it('survives a retrieval failure without losing the entities', async () => {
    await persistSegment();
    const e = createEnricher({
      pool,
      incidentId,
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
