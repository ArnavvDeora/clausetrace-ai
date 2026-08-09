import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { insertSegment, readSegmentsAfter } from '../../src/db/segments.js';

let pool: Pool;
let incidentId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  const orgId = await createOrg(pool, 'test-org');
  incidentId = await createIncident(pool, { orgId, title: 'Checkout failures', severity: 'SEV-1' });
});

afterAll(async () => {
  await pool.end();
});

const seg = (externalId: string, seq: string) => ({
  incidentId,
  externalId,
  speaker: 'Priya',
  text: 'payment-svc is throwing ERR_5011',
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
  seq,
});

describe('insertSegment', () => {
  it('inserts a segment once even when delivered twice', async () => {
    await insertSegment(pool, seg('dup-1', '1-0'));
    await insertSegment(pool, seg('dup-1', '1-0'));
    const rows = await readSegmentsAfter(pool, incidentId, null, 100);
    expect(rows.filter((r) => r.externalId === 'dup-1')).toHaveLength(1);
  });
});

describe('readSegmentsAfter', () => {
  it('returns only segments strictly after the given seq, in order', async () => {
    await insertSegment(pool, seg('a', '10-0'));
    await insertSegment(pool, seg('b', '11-0'));
    await insertSegment(pool, seg('c', '12-0'));
    const rows = await readSegmentsAfter(pool, incidentId, '10-0', 100);
    const ids = rows.map((r) => r.externalId);
    expect(ids).toContain('b');
    expect(ids).toContain('c');
    expect(ids).not.toContain('a');
    expect(ids.indexOf('b')).toBeLessThan(ids.indexOf('c'));
  });

  it('returns everything when afterSeq is null', async () => {
    const rows = await readSegmentsAfter(pool, incidentId, null, 100);
    expect(rows.length).toBeGreaterThanOrEqual(3);
  });
});
