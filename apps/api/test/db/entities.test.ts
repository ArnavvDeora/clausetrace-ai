import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { LiveEntity } from '@clausetrace/nlp';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { insertSegment } from '../../src/db/segments.js';
import { upsertEntities, activeEntities, logRedactions } from '../../src/db/entities.js';

let pool: Pool;
let orgId: string;
let incidentId: string;

const entity = (over: Partial<LiveEntity> = {}): LiveEntity => ({
  type: 'ERROR_CODE',
  canonicalValue: 'ERR_5011',
  rawValue: 'ERR_5011',
  confidence: 0.9,
  mentions: [{ segmentId: 'seg-ext-1', charStart: 4, charEnd: 12 }],
  ...over,
});

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'entities-org');
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  incidentId = await createIncident(pool, { orgId, title: 'Entities', severity: 'SEV-2' });
  await insertSegment(pool, {
    incidentId,
    externalId: 'seg-ext-1',
    speaker: 'Priya',
    text: 'saw ERR_5011 today',
    isFinal: true,
    ts: new Date().toISOString(),
    seq: '1-0',
  });
});

describe('upsertEntities', () => {
  it('stores an entity and reports it as new', async () => {
    const changed = await upsertEntities(pool, incidentId, [entity()]);
    expect(changed).toHaveLength(1);
    const { rows } = await pool.query('select canonical_value from entities where incident_id=$1', [
      incidentId,
    ]);
    expect(rows[0].canonical_value).toBe('ERR_5011');
  });

  it('stores the mention against the segment it was seen in', async () => {
    await upsertEntities(pool, incidentId, [entity()]);
    const { rows } = await pool.query(
      `select m.char_start, m.char_end, s.external_id
         from entity_mentions m
         join transcript_segments s on s.id = m.segment_id
         join entities e on e.id = m.entity_id
        where e.incident_id = $1`,
      [incidentId],
    );
    expect(rows[0]).toMatchObject({ char_start: 4, char_end: 12, external_id: 'seg-ext-1' });
  });

  it('does not report an unchanged entity as new', async () => {
    await upsertEntities(pool, incidentId, [entity()]);
    const second = await upsertEntities(pool, incidentId, [entity()]);
    expect(second).toEqual([]);
  });

  it('reports an entity again when a new mention arrives', async () => {
    await upsertEntities(pool, incidentId, [entity()]);
    await insertSegment(pool, {
      incidentId,
      externalId: 'seg-ext-2',
      speaker: 'Sam',
      text: 'ERR_5011 once more',
      isFinal: true,
      ts: new Date().toISOString(),
      seq: '2-0',
    });
    const changed = await upsertEntities(pool, incidentId, [
      entity({ mentions: [{ segmentId: 'seg-ext-2', charStart: 0, charEnd: 8 }] }),
    ]);
    expect(changed).toHaveLength(1);
  });

  it('ignores a mention whose segment is unknown rather than failing the batch', async () => {
    // Interim segments are never persisted, so a mention can arrive for a segment
    // that has no row. Losing one highlight beats losing the entity.
    const changed = await upsertEntities(pool, incidentId, [
      entity({ mentions: [{ segmentId: 'never-persisted', charStart: 0, charEnd: 3 }] }),
    ]);
    expect(changed).toHaveLength(1);
  });

  it('keeps entities of two incidents apart', async () => {
    const other = await createIncident(pool, { orgId, title: 'Other', severity: 'SEV-3' });
    await upsertEntities(pool, incidentId, [entity()]);
    expect(await activeEntities(pool, other)).toEqual([]);
  });
});

describe('activeEntities', () => {
  it('returns what has been seen so far, with mentions', async () => {
    await upsertEntities(pool, incidentId, [entity()]);
    const active = await activeEntities(pool, incidentId);
    expect(active).toHaveLength(1);
    expect(active[0]?.canonicalValue).toBe('ERR_5011');
    expect(active[0]?.mentions).toEqual([{ segmentId: 'seg-ext-1', charStart: 4, charEnd: 12 }]);
  });

  it('returns an empty list for an incident with nothing extracted', async () => {
    expect(await activeEntities(pool, incidentId)).toEqual([]);
  });
});

describe('logRedactions', () => {
  it('records the kind and the count', async () => {
    await logRedactions(pool, incidentId, [{ kind: 'AWS_KEY', count: 2 }]);
    const { rows } = await pool.query('select kind, count from redaction_log where incident_id=$1', [
      incidentId,
    ]);
    expect(rows[0]).toMatchObject({ kind: 'AWS_KEY', count: 2 });
  });

  it('has nowhere to put a value, by construction', async () => {
    const { rows } = await pool.query(
      `select column_name from information_schema.columns where table_name='redaction_log'`,
    );
    const columns = rows.map((r) => r.column_name);
    expect(columns).toEqual(expect.arrayContaining(['incident_id', 'kind', 'count']));
    expect(columns).not.toContain('value');
    expect(columns).not.toContain('text');
  });

  it('writes nothing when there were no redactions', async () => {
    await logRedactions(pool, incidentId, []);
    const { rows } = await pool.query(
      'select count(*)::int as n from redaction_log where incident_id=$1',
      [incidentId],
    );
    expect(rows[0].n).toBe(0);
  });
});
