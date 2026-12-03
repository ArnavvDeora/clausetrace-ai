import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `glossary-terms-${randomUUID()}`);
  otherOrg = await createOrg(pool, `glossary-terms-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from glossary_terms where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('020_glossary', () => {
  it('keeps one row per team per term, whatever the case', async () => {
    await pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'Razorpay', 'manual')`, [orgId]);
    await expect(
      pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'razorpay', 'meeting')`, [orgId]),
    ).rejects.toMatchObject({ code: '23505' });
    // Another team may have the same word.
    await pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'razorpay', 'meeting')`, [otherOrg]);
  });

  it('defaults to a suggested term seen once, with no spellings', async () => {
    const { rows } = await pool.query(
      `insert into glossary_terms (org_id, term, source) values ($1, 'pgbouncer', 'document')
       returning status::text, uses, sounds_like, created_by`,
      [orgId],
    );
    expect(rows[0]).toEqual({ status: 'suggested', uses: 1, sounds_like: [], created_by: null });
  });

  it('refuses a status or source outside the enums', async () => {
    await expect(
      pool.query(`insert into glossary_terms (org_id, term, source, status) values ($1, 'x1', 'manual', 'maybe')`, [orgId]),
    ).rejects.toThrow();
    await expect(pool.query(`insert into glossary_terms (org_id, term, source) values ($1, 'x2', 'email')`, [orgId])).rejects.toThrow();
  });

  it('has row-level security on, like every team table', async () => {
    const { rows } = await pool.query(`select relrowsecurity from pg_class where relname = 'glossary_terms'`);
    expect(rows[0].relrowsecurity).toBe(true);
  });
});
