import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { EntityTypeSchema } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';

let pool: Pool;

async function enumLabels(p: Pool): Promise<string[]> {
  const { rows } = await p.query(
    `select e.enumlabel from pg_enum e
       join pg_type t on t.oid = e.enumtypid
      where t.typname = 'entity_type'
      order by e.enumlabel`,
  );
  return rows.map((r) => r.enumlabel as string);
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('the entity_type enum', () => {
  it('matches the vocabulary the shared schema defines', async () => {
    expect(await enumLabels(pool)).toEqual([...EntityTypeSchema.options].sort());
  });

  it('accepts a stack trace', async () => {
    const { rows } = await pool.query(`select 'STACK_TRACE'::entity_type as t`);
    expect(rows[0].t).toBe('STACK_TRACE');
  });

  it('accepts every Call 1 type, VERSION included (re-added by migration 017)', async () => {
    for (const t of ['TECH', 'IDENTIFIER', 'METRIC', 'QUANTITY', 'VERSION', 'INSTANCE', 'HTTP_STATUS']) {
      const { rows } = await pool.query(`select $1::entity_type as t`, [t]);
      expect(rows[0].t).toBe(t);
    }
  });

  it('still rejects a type that is not in the vocabulary', async () => {
    await expect(pool.query(`select 'NOT_A_TYPE'::entity_type`)).rejects.toThrow();
  });

  it('is stable when the migrations run again', async () => {
    // runMigrations executes every file on every boot, so a migration that rebuilds
    // a type has to be a no-op the second time rather than churning the table.
    await runMigrations(pool);
    await runMigrations(pool);
    expect(await enumLabels(pool)).toEqual([...EntityTypeSchema.options].sort());
  });
});
