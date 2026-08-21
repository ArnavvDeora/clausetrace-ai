import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

/**
 * Resolved relative to this module, not `process.cwd()` — the API runs from
 * different working directories under Vitest, `node dist/index.js`, and Docker.
 * Both `src/db/` and `dist/db/` sit four levels below the repo root.
 * `MIGRATIONS_DIR` overrides it for unusual layouts.
 */
const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR =
  process.env.MIGRATIONS_DIR ?? join(here, '..', '..', '..', '..', 'db', 'migrations');

/** Any constant; it only has to be the same in every process that migrates. */
const MIGRATION_LOCK = 4711;

const LEDGER = `
  create table if not exists schema_migrations (
    filename text primary key,
    applied_at timestamptz not null default now()
  )
`;

/**
 * Migrations run under an advisory lock, so concurrent callers queue instead of
 * colliding. Every api process and every Vitest worker migrates on startup, and
 * `create ... if not exists` only makes that look safe: a migration that rebuilds a
 * type — as 004 does — will fail or corrupt a peer that is reading it at the time.
 * The lock is released with the connection, which is why it is taken on a dedicated
 * client rather than on a pooled query.
 *
 * The ledger is what keeps that lock cheap. Re-running the DDL every time still takes
 * an ACCESS EXCLUSIVE lock on tables other workers are already querying, which
 * deadlocked the suite even with the advisory lock held; a migrator that has nothing
 * to apply now touches no table but this one.
 */
export async function runMigrations(pool: Pool, dir: string = MIGRATIONS_DIR): Promise<void> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const client = await pool.connect();

  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK]);
    await client.query(LEDGER);

    const { rows } = await client.query<{ filename: string }>('select filename from schema_migrations');
    const applied = new Set(rows.map((r) => r.filename));

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(join(dir, file), 'utf8');
      await client.query(sql);
      await client.query('insert into schema_migrations (filename) values ($1)', [file]);
    }
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => undefined);
    client.release();
  }
}
