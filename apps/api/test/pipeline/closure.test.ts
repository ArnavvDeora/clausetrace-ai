import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { ServerEvent } from '@clausetrace/shared';
import { TemplateGenerator } from '@clausetrace/nlp';
import { loadEmbedder } from '@clausetrace/embed';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident, closeIncident } from '../../src/db/incidents.js';
import { insertSegment } from '../../src/db/segments.js';
import { runClosure } from '../../src/pipeline/closure.js';
import { search } from '../../src/retrieval/search.js';

let pool: Pool;
let orgId: string;
let incidentId: string;
let emitted: ServerEvent[];
let embedder: Awaited<ReturnType<typeof loadEmbedder>>;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'closure-pipeline-org');
  embedder = await loadEmbedder();
}, 120000);
afterAll(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'incident://%'");
  await pool.end();
});
beforeEach(async () => {
  emitted = [];
  incidentId = await createIncident(pool, {
    orgId,
    title: 'Checkout failures — payment-svc',
    severity: 'SEV-1',
  });
  await insertSegment(pool, {
    incidentId,
    externalId: 'c-1',
    speaker: 'Priya',
    text: 'checkout is down, payment-svc is throwing ERR_5011 and the pool is exhausted',
    isFinal: true,
    ts: new Date().toISOString(),
    seq: '1-0',
  });
  await closeIncident(pool, incidentId);
});

const deps = () => ({
  pool,
  embedder,
  generator: new TemplateGenerator(),
  search: async () => [],
  emit: (event: ServerEvent) => emitted.push(event),
});

describe('runClosure', () => {
  it('writes a post-mortem even with no model available', async () => {
    await runClosure(deps(), incidentId);
    const { rows } = await pool.query('select generated_by from postmortems where incident_id=$1', [
      incidentId,
    ]);
    expect(rows[0].generated_by).toBe('template_fallback');
  }, 60000);

  it('announces that the post-mortem is ready', async () => {
    await runClosure(deps(), incidentId);
    const ready = emitted.find((e) => e.type === 'postmortem:ready');
    expect(ready).toBeDefined();
  }, 60000);

  it('makes the closed incident retrievable by a later search', async () => {
    // Acceptance criterion 6, and the reason the corpus compounds. If the write-back
    // ever breaks, this is the test that says so.
    await runClosure(deps(), incidentId);

    const matches = await search(
      { pool, embedder },
      {
        situationText: 'checkout is down and payment-svc connections are exhausted',
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
        limit: 20,
      },
    );

    expect(matches.some((m) => m.sourceUrl === `incident://${incidentId}`)).toBe(true);
  }, 60000);

  it('is safe to run twice, because the job stream is at-least-once', async () => {
    await runClosure(deps(), incidentId);
    await runClosure(deps(), incidentId);
    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where incident_id=$1',
      [incidentId],
    );
    expect(rows[0].n).toBe(1);
  }, 60000);

  it('does nothing for an incident that does not exist', async () => {
    await expect(runClosure(deps(), '3f8a1c2e-0000-4000-8000-0000000000ff')).resolves.toBeUndefined();
  }, 30000);
});
