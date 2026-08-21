import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';

let pool: Pool;
let dir: string;

/** Deliberately not `if not exists`: a second execution must fail loudly. */
const ONCE = 'create table migrate_probe_one (id int primary key);';

beforeAll(async () => {
  pool = createPool();
  dir = await mkdtemp(join(tmpdir(), 'clausetrace-migrate-'));
  await writeFile(join(dir, '001_probe.sql'), ONCE, 'utf8');
});

afterAll(async () => {
  await pool.query('drop table if exists migrate_probe_one');
  await pool.query('drop table if exists migrate_probe_two');
  await pool.query("delete from schema_migrations where filename like '%_probe%'");
  await pool.end();
  await rm(dir, { recursive: true, force: true });
});

describe('runMigrations', () => {
  it('applies a migration once and does not re-run it', async () => {
    // Every api process and every test worker migrates on startup. Re-running the
    // DDL each time takes an ACCESS EXCLUSIVE lock on tables other workers are
    // already querying, which is how the suite deadlocked.
    await runMigrations(pool, dir);
    await expect(runMigrations(pool, dir)).resolves.toBeUndefined();
  });

  it('records each applied file exactly once', async () => {
    await runMigrations(pool, dir);
    const { rows } = await pool.query<{ count: string }>(
      'select count(*)::text as count from schema_migrations where filename = $1',
      ['001_probe.sql'],
    );
    expect(rows[0]?.count).toBe('1');
  });

  it('applies a file that appears after the first run', async () => {
    await writeFile(
      join(dir, '002_probe.sql'),
      'create table migrate_probe_two (id int primary key);',
      'utf8',
    );
    await runMigrations(pool, dir);

    const { rows } = await pool.query<{ exists: boolean }>(
      "select to_regclass('public.migrate_probe_two') is not null as exists",
    );
    expect(rows[0]?.exists).toBe(true);
  });
});
