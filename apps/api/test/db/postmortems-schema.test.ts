import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';

let pool: Pool;
let orgId: string;
const created: string[] = [];

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'postmortem-schema-org');
});
afterAll(async () => {
  await pool.query('delete from incidents where id = any($1::uuid[])', [created]);
  await pool.end();
});

async function incident(): Promise<string> {
  const id = await createIncident(pool, { orgId, title: 'Schema', severity: 'SEV-3' });
  created.push(id);
  return id;
}

const insert = (incidentId: string, generatedBy = 'llm'): Promise<unknown> =>
  pool.query(
    `insert into postmortems
       (incident_id, summary, symptoms, root_cause, resolution, timeline,
        action_items, affected_services, generated_by)
     values ($1,'s','sym','rc','res','[]'::jsonb,'[]'::jsonb,'[]'::jsonb,$2)`,
    [incidentId, generatedBy],
  );

describe('postmortems', () => {
  it('stores a post-mortem', async () => {
    const id = await incident();
    await insert(id);
    const { rows } = await pool.query('select symptoms from postmortems where incident_id=$1', [id]);
    expect(rows[0].symptoms).toBe('sym');
  });

  it('holds symptoms separately from the summary, so retrieval can match on it', async () => {
    const { rows } = await pool.query(
      `select column_name from information_schema.columns where table_name='postmortems'`,
    );
    const columns = rows.map((r) => r.column_name);
    expect(columns).toEqual(
      expect.arrayContaining(['summary', 'symptoms', 'root_cause', 'resolution', 'generated_by']),
    );
  });

  it('permits exactly one post-mortem per incident, which is what makes redelivery safe', async () => {
    const id = await incident();
    await insert(id);
    await expect(insert(id)).rejects.toThrow();
  });

  it('records which path produced it', async () => {
    const id = await incident();
    await insert(id, 'template_fallback');
    const { rows } = await pool.query('select generated_by from postmortems where incident_id=$1', [
      id,
    ]);
    expect(rows[0].generated_by).toBe('template_fallback');
  });

  it('cascades when its incident is deleted', async () => {
    const id = await incident();
    await insert(id);
    await pool.query('delete from incidents where id=$1', [id]);
    const { rowCount } = await pool.query('select 1 from postmortems where incident_id=$1', [id]);
    expect(rowCount).toBe(0);
  });
});
