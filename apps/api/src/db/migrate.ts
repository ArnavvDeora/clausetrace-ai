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
const MIGRATIONS_DIR = process.env.MIGRATIONS_DIR ?? join(here, '..', '..', '..', '..', 'db', 'migrations');

export async function runMigrations(pool: Pool): Promise<void> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    await pool.query(sql);
  }
}
