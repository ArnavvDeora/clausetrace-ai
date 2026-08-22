import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { withOrgClaim } from '../../src/db/tenancy.js';

let pool: Pool;

const ORG_A = '3f8a1c2e-0000-4000-8000-0000000000a1';
const ORG_B = '3f8a1c2e-0000-4000-8000-0000000000b2';

/**
 * A scratch table carrying the same policy expression the real ones do, with FORCE
 * on so the owner is subject to it too. The production tables enable RLS but do not
 * force it — the api connects as their owner and an owner bypasses a policy unless
 * forced — so this is what actually demonstrates the expression isolates rows,
 * without turning enforcement on for every other suite at the same time.
 */
const ROLE = 'rls_probe_role';

beforeAll(async () => {
  pool = createPool();
  await pool.query(`
    create table if not exists rls_probe (
      id     uuid primary key default gen_random_uuid(),
      org_id uuid not null,
      note   text not null
    )`);
  await pool.query('alter table rls_probe enable row level security');
  await pool.query('alter table rls_probe force row level security');
  await pool.query('drop policy if exists rls_probe_org on rls_probe');
  await pool.query(`
    create policy rls_probe_org on rls_probe
      using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid)`);

  // A superuser bypasses row-level security outright, force or no force, so the
  // policy only demonstrates anything when the query runs as an ordinary role.
  await pool.query(`
    do $$ begin
      create role ${ROLE} nologin;
    exception when duplicate_object then null; end $$`);
  await pool.query(`grant select, insert, update, delete on rls_probe to ${ROLE}`);

  // Written with the claim set, because the policy applies to inserts too.
  await pool.query('insert into rls_probe (org_id, note) values ($1, $2)', [ORG_A, 'a-note']);
  await pool.query('insert into rls_probe (org_id, note) values ($1, $2)', [ORG_B, 'b-note']);
});

afterAll(async () => {
  await pool.query(`revoke all on rls_probe from ${ROLE}`).catch(() => undefined);
  await pool.query('drop table if exists rls_probe');
  await pool.query(`drop role if exists ${ROLE}`).catch(() => undefined);
  await pool.end();
});

describe('withOrgClaim', () => {
  it('sees its own org’s rows', async () => {
    const notes = await withOrgClaim(
      pool,
      ORG_A,
      async (client) =>
        (await client.query<{ note: string }>('select note from rls_probe')).rows.map(
          (r) => r.note,
        ),
      { role: ROLE },
    );
    expect(notes).toEqual(['a-note']);
  });

  it('cannot see another org’s rows at all', async () => {
    // Not "filtered by the application" — invisible at the database, which is what
    // makes a query written wrong in some future endpoint safe by default.
    const notes = await withOrgClaim(
      pool,
      ORG_B,
      async (client) =>
        (await client.query<{ note: string }>('select note from rls_probe')).rows.map(
          (r) => r.note,
        ),
      { role: ROLE },
    );
    expect(notes).toEqual(['b-note']);
  });

  it('sees nothing when no claim is set', async () => {
    const rows = await withOrgClaim(
      pool,
      // An empty claim: the policy compares against null and matches nothing.
      '00000000-0000-4000-8000-000000000000',
      async (client) => (await client.query('select note from rls_probe')).rows,
      { role: ROLE },
    );
    expect(rows).toEqual([]);
  });

  it('cannot update another org’s row', async () => {
    const result = await withOrgClaim(
      pool,
      ORG_B,
      (client) => client.query('update rls_probe set note = $1 where note = $2', ['stolen', 'a-note']),
      { role: ROLE },
    );
    expect(result.rowCount).toBe(0);
  });

  it('returns what the callback returned', async () => {
    expect(await withOrgClaim(pool, ORG_A, async () => 'passed through')).toBe('passed through');
  });

  it('releases the connection when the callback throws', async () => {
    await expect(
      withOrgClaim(pool, ORG_A, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    // A leaked connection would exhaust the pool and the next call would hang.
    expect(await withOrgClaim(pool, ORG_A, async () => 'still works')).toBe('still works');
  });
});
